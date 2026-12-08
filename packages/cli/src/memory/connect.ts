import { hostname } from "node:os"
import { MEMORY_API, ThreaApiClient, ThreaApiError } from "../api-client"
import { assertSafeBaseUrl } from "../config"
import { stringFlag, UsageError } from "../output"
import type { MemoryCommand } from "./commands"
import { memoryEnvOverrides, readSavedMemoryConfig, writeMemoryConfig, type MemoryConfig } from "./config"

/** The outside world `memory connect` touches, injectable so tests run against a fake service with no real time. */
export interface MemoryIo {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  sleep: (ms: number) => Promise<void>
  now: () => number
  /** Instructions go here as they happen; stdout carries only the result. */
  stderr: (text: string) => void
  env: NodeJS.ProcessEnv
}

export function defaultMemoryIo(): MemoryIo {
  return {
    fetch: (input, init) => fetch(input, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    stderr: (text) => {
      process.stderr.write(text)
    },
    env: process.env,
  }
}

export interface ConnectResult {
  baseUrl: string
  workspaceId: string
  userId: string
  configPath: string
}

const CLIENT_ID = "memory-cli"
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
const REQUEST_TIMEOUT_MS = 30_000
/** RFC 8628 §3.5: `slow_down` adds five seconds to the polling interval; a transient failure backs off the same way. */
const BACK_OFF_MS = 5_000
/** RFC 8628 §3.2: with no usable `interval`, poll every five seconds. */
const DEFAULT_INTERVAL_MS = 5_000
const HOST_MAX_LENGTH = 100

interface DeviceAuthorization {
  device_code: string
  user_code: string
  verification_uri_complete: string
  expires_in: unknown
  interval: unknown
}

function isPositiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
}

type TokenResponse =
  | { error: string }
  | { access_token: string; token_type: string; base_url: string; workspace_id: string; user_id: string }

/** A dropped connection, a timeout, a 429 or a 5xx: worth polling again after a back-off. */
class Transient extends Error {}

const AGAIN = "Run `memory connect` again."

const TOKEN_ERRORS: Record<string, string> = {
  access_denied:
    "The sign-in was refused: that user cannot hold a memory key, or the sign-in finished in a different browser than the one that confirmed the code. Run `memory connect` again and finish it in one browser.",
  expired_token: `The code expired before the sign-in finished. ${AGAIN}`,
  invalid_grant: `The sign-in is no longer valid. ${AGAIN}`,
}

function parseOrigin(raw: string | undefined): string {
  if (!raw)
    throw new UsageError("memory connect requires --url <memory service URL>, such as https://memory.example.com")
  try {
    assertSafeBaseUrl(raw, "[memory] --url")
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  const url = new URL(raw)
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new UsageError(`[memory] --url must be the service's origin with no path, such as ${url.origin}`)
  }
  return url.origin
}

async function postForm<T>(io: MemoryIo, url: string, fields: Record<string, string>): Promise<T> {
  let response: Response
  try {
    response = await io.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Transient(error instanceof Error ? error.message : String(error))
  }
  if (response.status === 429 || response.status >= 500) {
    throw new Transient(`the memory service answered ${response.status}`)
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(`The memory service answered ${response.status} without a JSON body`)
  }
  const errorBody = body as { error?: unknown; code?: unknown }
  // RFC 8628 token errors are 400s with an `error` code the caller reads; anything else not ok is a failure.
  if (!response.ok && !(response.status === 400 && typeof errorBody.error === "string")) {
    const detail = typeof errorBody.error === "string" ? `: ${errorBody.error}` : ""
    const code = typeof errorBody.code === "string" ? ` (${errorBody.code})` : ""
    throw new Error(`The memory service answered ${response.status}${detail}${code}`)
  }
  return body as T
}

function isTokenGrant(result: TokenResponse): result is Exclude<TokenResponse, { error: string }> {
  const grant = result as Record<string, unknown>
  return ["access_token", "base_url", "workspace_id", "user_id"].every((key) => typeof grant[key] === "string")
}

/** Best effort: the key the file held before is revoked at its own service, and a failure only warns. */
async function revokePreviousKey(io: MemoryIo, previous: MemoryConfig): Promise<void> {
  try {
    assertSafeBaseUrl(previous.baseUrl, "[memory] the previous baseUrl")
    await new ThreaApiClient({ ...previous, product: MEMORY_API, sleep: io.sleep }).delete("/keys/current")
  } catch (error) {
    // 401: the key is already revoked or refused, so nothing is left to revoke.
    if (error instanceof ThreaApiError && error.status === 401) return
    const reason = error instanceof Error ? error.message : String(error)
    io.stderr(`Could not revoke the previous key at ${previous.baseUrl} (${reason}); it stays valid until revoked.\n`)
  }
}

function warnOfEnvOverrides(io: MemoryIo, configPath: string): void {
  const names = memoryEnvOverrides(io.env)
  if (names.length === 0) return
  const [verb, pronoun] = names.length === 1 ? ["is", "it"] : ["are", "them"]
  io.stderr(
    `Warning: ${names.join(" and ")} ${verb} set in the environment and override ${configPath}; unset ${pronoun} to use the key just saved.\n`
  )
}

/**
 * The device half of RFC 8628: ask for a code pair, show the user where to confirm it, poll until the browser has
 * signed in, then save the key. Polling stops when the code expires.
 */
export async function connectMemory(rawUrl: string | undefined, io: MemoryIo): Promise<ConnectResult> {
  const origin = parseOrigin(rawUrl)
  const host = hostname().slice(0, HOST_MAX_LENGTH)
  let auth: DeviceAuthorization
  try {
    auth = await postForm<DeviceAuthorization>(io, `${origin}/api/oauth/device_authorization`, {
      client_id: CLIENT_ID,
      ...(host ? { host } : {}),
    })
  } catch (error) {
    if (error instanceof Transient) throw new Error(`Could not start the sign-in: ${error.message}`)
    throw error
  }
  io.stderr(
    `Open ${auth.verification_uri_complete}\n` +
      `and continue if the page shows the code ${auth.user_code}, then sign in.\n` +
      "Waiting for the sign-in to finish...\n"
  )

  if (!isPositiveNumber(auth.expires_in)) {
    throw new Error("The memory service answered the sign-in request without a valid expires_in")
  }
  const deadline = io.now() + auth.expires_in * 1000
  let intervalMs = isPositiveNumber(auth.interval) ? auth.interval * 1000 : DEFAULT_INTERVAL_MS
  while (io.now() < deadline) {
    await io.sleep(intervalMs)
    let result: TokenResponse
    try {
      result = await postForm<TokenResponse>(io, `${origin}/api/oauth/token`, {
        grant_type: DEVICE_CODE_GRANT,
        device_code: auth.device_code,
        client_id: CLIENT_ID,
      })
    } catch (error) {
      if (!(error instanceof Transient)) throw error
      io.stderr(`Polling failed (${error.message}); retrying.\n`)
      intervalMs += BACK_OFF_MS
      continue
    }
    if ("error" in result) {
      if (result.error === "authorization_pending") continue
      if (result.error === "slow_down") {
        intervalMs += BACK_OFF_MS
        continue
      }
      throw new Error(TOKEN_ERRORS[result.error] ?? `The sign-in failed (${result.error}). ${AGAIN}`)
    }
    if (!isTokenGrant(result)) throw new Error("The memory service answered the sign-in without a key")
    // The key must only ever be sent to the service the user named: a response cannot repoint it.
    if (new URL(result.base_url).origin !== origin) {
      throw new Error(
        `The memory service named ${result.base_url} as its address, not ${origin}; the key was not saved`
      )
    }
    const previous = readSavedMemoryConfig(io.env)
    const configPath = writeMemoryConfig(
      { baseUrl: origin, apiKey: result.access_token, workspaceId: result.workspace_id },
      io.env
    )
    if (previous && previous.apiKey !== result.access_token) await revokePreviousKey(io, previous)
    warnOfEnvOverrides(io, configPath)
    return { baseUrl: origin, workspaceId: result.workspace_id, userId: result.user_id, configPath }
  }
  throw new Error(TOKEN_ERRORS.expired_token)
}

export const connectCommand: MemoryCommand = {
  name: "connect",
  summary: "Sign in through the browser and save a key for this machine",
  usage: "memory connect --url <memory service URL>",
  help:
    "memory connect --url <memory service URL>\n\n" +
    "Sign in to a memory service from this machine. Prints a link and a code; open the link, check the code " +
    "matches, and sign in. The key is saved to ~/.threa/memory.json (or the file in MEMORY_CONFIG) with mode " +
    "0600, replacing what was there, and the key it held is revoked. Instructions go to stderr, so --json " +
    "output stays clean.\n\n" +
    "Flags:\n" +
    "  --url u   the memory service's origin, such as https://memory.example.com\n" +
    "  --json    force JSON output\n" +
    "  --help    show this help",
  options: { url: { type: "string" } },
  noConfig: true,
  run: (ctx, positionals, values) => {
    if (positionals.length > 0) throw new UsageError("memory connect takes no arguments; pass the service as --url")
    return connectMemory(stringFlag(values, "url"), ctx.io)
  },
  render: (payload) => {
    const result = payload as ConnectResult
    return `Signed in as ${result.userId} in ${result.workspaceId}. Key saved to ${result.configPath}.`
  },
}
