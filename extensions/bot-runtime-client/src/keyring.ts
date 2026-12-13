import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import { dirname, join } from "node:path"
import { mintE2eKeyRecord } from "./sealed"

export const E2E_KEY_SCOPES = ["host", "identity", "instance", "stream"] as const
export type E2eKeyScope = (typeof E2E_KEY_SCOPES)[number]

export const E2E_KEY_STORE_KINDS = ["keychain", "file"] as const
export type E2eKeyStoreKind = (typeof E2E_KEY_STORE_KINDS)[number]

/** A key as it is persisted and as it rides presence: public half plus the private key, base64. */
export interface E2eKeyRecord {
  keyId: string
  publicKey: string
  privateKey: string
}

/** A held key, the account it came from, and the stream it is pinned to, if any. */
export interface HeldE2eKey extends E2eKeyRecord {
  account: string
  streamId?: string
}

/** `createExclusive` never overwrites: when another process wrote the account first, its record is returned instead. */
export interface E2eKeyStore {
  readonly kind: E2eKeyStoreKind
  /** Where the keys live, for the boot log — a path or the keychain service. */
  readonly describe: string
  read(account: string): E2eKeyRecord | undefined
  createExclusive(account: string, record: E2eKeyRecord): E2eKeyRecord
  /** Overwrites the account, for a person's own key; runtimes converging on a shared key use `createExclusive`. */
  write(account: string, record: E2eKeyRecord): void
  /** Forget the account. Silent when nothing is filed there. */
  remove(account: string): void
}

function hash16(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16)
}

/**
 * `null` under `stream`, which has no default key (see {@link e2eStreamKeyAccount}). `host` hashes the hostname, so a
 * home directory shared across machines does not share one identity.
 */
export function e2eKeyAccount(params: {
  scope: E2eKeyScope
  hostname: string
  instanceId: string
  /** Secret that identifies the bot (its API key); hashed, never stored. */
  identitySeed: string
}): string | null {
  switch (params.scope) {
    case "identity":
      return `identity-${hash16(params.identitySeed)}`
    case "instance":
      return `instance-${params.instanceId.replace(/[^A-Za-z0-9_-]+/g, "-")}`.slice(0, 96)
    case "host":
      return `host-${hash16(params.hostname)}`
    case "stream":
      return null
  }
}

export function e2eStreamKeyAccount(streamId: string): string {
  return `stream-${hash16(streamId)}`
}

/** A person's own identity key once unlocked on this machine; holding it reads their streams as them, not as a runtime. */
export function e2eUserKeyAccount(workspaceId: string, userId: string): string {
  return `user-${hash16(`${workspaceId}:${userId}`)}`
}

function decodeRecord(raw: string): E2eKeyRecord | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<E2eKeyRecord>
    if (
      typeof parsed.keyId === "string" &&
      typeof parsed.publicKey === "string" &&
      typeof parsed.privateKey === "string"
    ) {
      return { keyId: parsed.keyId, publicKey: parsed.publicKey, privateKey: parsed.privateKey }
    }
  } catch {}
  return undefined
}

export class FileKeyStore implements E2eKeyStore {
  readonly kind = "file" as const
  readonly describe: string
  private readonly dir: string

  constructor(opts: { dir: string }) {
    this.dir = opts.dir
    this.describe = opts.dir
  }

  private path(account: string): string {
    return join(this.dir, `${account}.json`)
  }

  read(account: string): E2eKeyRecord | undefined {
    const path = this.path(account)
    if (!existsSync(path)) return undefined
    return decodeRecord(readFileSync(path, "utf8"))
  }

  /** For store selection under the per-stream policy, which has no single account to probe. */
  hasAny(): boolean {
    if (!existsSync(this.dir)) return false
    return readdirSync(this.dir).some((entry) => entry.endsWith(".json"))
  }

  createExclusive(account: string, record: E2eKeyRecord): E2eKeyRecord {
    const path = this.path(account)
    mkdirSync(dirname(path), { recursive: true })
    try {
      writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: "wx" })
      return record
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error
      const winner = this.read(account)
      if (!winner) throw new Error(`${path} exists but could not be read`)
      return winner
    }
  }

  write(account: string, record: E2eKeyRecord): void {
    const path = this.path(account)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  }

  remove(account: string): void {
    rmSync(this.path(account), { force: true })
  }
}

interface CommandResult {
  status: number
  stdout: string
  stderr: string
  unavailable: boolean
}

export const KEYCHAIN_COMMAND_TIMEOUT_MS = 5_000

export function runKeychainCommand(
  command: string,
  args: string[],
  input?: string,
  timeoutMs: number = KEYCHAIN_COMMAND_TIMEOUT_MS
): CommandResult {
  const result = spawnSync(command, args, { encoding: "utf8", input, timeout: timeoutMs })
  if ((result.error as { code?: string } | undefined)?.code === "ETIMEDOUT") {
    return {
      status: -1,
      stdout: "",
      stderr: `${command} gave no answer within ${timeoutMs}ms; the keyring is probably locked and waiting on a password prompt`,
      unavailable: true,
    }
  }
  if (result.error) {
    return { status: -1, stdout: "", stderr: String(result.error), unavailable: true }
  }
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", unavailable: false }
}

export type CommandRunner = (command: string, args: string[], input?: string) => CommandResult

function encodeSecret(record: E2eKeyRecord): string {
  return Buffer.from(JSON.stringify(record), "utf8").toString("base64")
}

function decodeSecret(raw: string): E2eKeyRecord | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  return decodeRecord(Buffer.from(trimmed, "base64").toString("utf8"))
}

const KEYCHAIN_SERVICE = "threa-e2e"

const sameRecord = (a: E2eKeyRecord, b: E2eKeyRecord): boolean =>
  a.keyId === b.keyId && a.publicKey === b.publicKey && a.privateKey === b.privateKey

export class MacKeychainStore implements E2eKeyStore {
  readonly kind = "keychain" as const
  readonly describe = `macOS keychain (service ${KEYCHAIN_SERVICE})`
  private readonly exec: CommandRunner

  constructor(opts: { exec?: CommandRunner } = {}) {
    this.exec = opts.exec ?? runKeychainCommand
  }

  read(account: string): E2eKeyRecord | undefined {
    const result = this.exec("/usr/bin/security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      account,
      "-w",
    ])
    if (result.unavailable) throw new Error(`macOS keychain unavailable: ${result.stderr}`)
    if (result.status !== 0) return undefined
    return decodeSecret(result.stdout)
  }

  createExclusive(account: string, record: E2eKeyRecord): E2eKeyRecord {
    const result = this.exec(
      "/usr/bin/security",
      ["-i"],
      `add-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w ${encodeSecret(record)}\n`
    )
    if (result.unavailable) throw new Error(`macOS keychain unavailable: ${result.stderr}`)
    const stored = this.read(account)
    if (!stored) throw new Error(`macOS keychain accepted no key for ${account}: ${result.stderr || result.stdout}`)
    return stored
  }

  write(account: string, record: E2eKeyRecord): void {
    const result = this.exec(
      "/usr/bin/security",
      ["-i"],
      `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${encodeSecret(record)}\n`
    )
    if (result.unavailable) throw new Error(`macOS keychain unavailable: ${result.stderr}`)
    if (result.status !== 0) {
      throw new Error(`macOS keychain rejected the key for ${account}: ${result.stderr || result.stdout}`)
    }
    const stored = this.read(account)
    if (!stored || !sameRecord(stored, record)) {
      throw new Error(`macOS keychain did not store the key for ${account}: ${result.stderr || result.stdout}`)
    }
  }

  remove(account: string): void {
    const result = this.exec("/usr/bin/security", ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account])
    if (result.unavailable) throw new Error(`macOS keychain unavailable: ${result.stderr}`)
    if (this.read(account)) throw new Error(`macOS keychain kept the key for ${account}: ${result.stderr}`)
  }
}

/** freedesktop Secret Service via `secret-tool`; `createExclusive` reads back after writing and the value read wins. */
export class SecretServiceStore implements E2eKeyStore {
  readonly kind = "keychain" as const
  readonly describe = `Secret Service keyring (service ${KEYCHAIN_SERVICE})`
  private readonly exec: CommandRunner

  constructor(opts: { exec?: CommandRunner } = {}) {
    this.exec = opts.exec ?? runKeychainCommand
  }

  read(account: string): E2eKeyRecord | undefined {
    const result = this.exec("secret-tool", ["lookup", "service", KEYCHAIN_SERVICE, "account", account])
    if (result.unavailable) throw new Error(`Secret Service unavailable: ${result.stderr}`)
    if (result.status !== 0) return undefined
    return decodeSecret(result.stdout)
  }

  createExclusive(account: string, record: E2eKeyRecord): E2eKeyRecord {
    const existing = this.read(account)
    if (existing) return existing
    const result = this.exec(
      "secret-tool",
      ["store", "--label", `Threa E2E key ${account}`, "service", KEYCHAIN_SERVICE, "account", account],
      encodeSecret(record)
    )
    if (result.unavailable) throw new Error(`Secret Service unavailable: ${result.stderr}`)
    const stored = this.read(account)
    if (!stored) throw new Error(`Secret Service stored no key for ${account}: ${result.stderr || result.stdout}`)
    return stored
  }

  write(account: string, record: E2eKeyRecord): void {
    const result = this.exec(
      "secret-tool",
      ["store", "--label", `Threa E2E key ${account}`, "service", KEYCHAIN_SERVICE, "account", account],
      encodeSecret(record)
    )
    if (result.unavailable) throw new Error(`Secret Service unavailable: ${result.stderr}`)
    if (result.status !== 0) {
      throw new Error(`Secret Service rejected the key for ${account}: ${result.stderr || result.stdout}`)
    }
    const stored = this.read(account)
    if (!stored || !sameRecord(stored, record)) {
      throw new Error(`Secret Service did not store the key for ${account}: ${result.stderr || result.stdout}`)
    }
  }

  remove(account: string): void {
    const result = this.exec("secret-tool", ["clear", "service", KEYCHAIN_SERVICE, "account", account])
    if (result.unavailable) throw new Error(`Secret Service unavailable: ${result.stderr}`)
    if (this.read(account)) throw new Error(`Secret Service kept the key for ${account}: ${result.stderr}`)
  }
}

export interface ResolveKeyStoreInput {
  /** The operator's explicit choice. Unset lets an available keychain win. */
  requested?: E2eKeyStoreKind
  platform: NodeJS.Platform
  /** Where a file store keeps its keys. */
  dir: string
  /** Already-persisted key material, when found: an existing file store keeps serving it. */
  hasExistingFileKey: boolean
  exec?: CommandRunner
}

/** @throws when the keychain cannot run, unless `file` is requested or a file key already exists. */
export function resolveKeyStore(input: ResolveKeyStoreInput): E2eKeyStore {
  const keychain = (): E2eKeyStore =>
    input.platform === "darwin"
      ? new MacKeychainStore({ exec: input.exec })
      : new SecretServiceStore({ exec: input.exec })

  if (input.requested === "file") return new FileKeyStore({ dir: input.dir })
  if (input.requested === "keychain") {
    const store = keychain()
    store.read("threa-probe")
    return store
  }

  if (input.hasExistingFileKey) return new FileKeyStore({ dir: input.dir })
  const store = keychain()
  try {
    store.read("threa-probe")
    return store
  } catch (error) {
    throw new Error(
      `No OS keychain available for Threa's end-to-end keys (${String(error)}). ` +
        `Set keyStore to "keychain" once one is installed and unlocked, or "file" to keep them in ${input.dir} at mode 0600.`
    )
  }
}

export interface E2eKeyringOptions {
  store: E2eKeyStore
  /** From {@link e2eKeyAccount}; `null` selects the per-stream policy. */
  account: string | null
  /** Mints a fresh record when the account is empty. */
  mint: () => Promise<E2eKeyRecord>
  /** A pre-keyring single-key file, adopted when the account is empty so existing wraps stay addressed to it. */
  legacy?: () => E2eKeyRecord | undefined
  log?: (message: string) => void
}

/**
 * `ensure()` loads or mints the default key once; `ensureForStream()` adds a stream-pinned key under the per-stream
 * policy. The server reads the held keys as the instance's complete set.
 */
export class E2eKeyring {
  private readonly opts: E2eKeyringOptions
  private readonly log: (message: string) => void
  private held: HeldE2eKey[] = []
  private inFlight = new Map<string, Promise<HeldE2eKey[]>>()
  private loaded = false

  constructor(opts: E2eKeyringOptions) {
    this.opts = opts
    this.log = opts.log ?? ((message) => console.error(message))
  }

  /** The loaded keys; empty until `ensure()` resolves. */
  get current(): HeldE2eKey[] {
    return this.held
  }

  async ensure(): Promise<HeldE2eKey[]> {
    if (this.loaded) return this.held
    const account = this.opts.account
    if (account === null) {
      this.loaded = true
      return this.held
    }
    await this.loadAccount(account, undefined)
    this.loaded = this.held.length > 0
    return this.held
  }

  /** No-op under the default policy; under the per-stream policy mints one key for this stream. */
  async ensureForStream(streamId: string): Promise<HeldE2eKey[]> {
    if (this.opts.account !== null) return this.ensure()
    return this.loadAccount(e2eStreamKeyAccount(streamId), streamId)
  }

  /** Removes only a key pinned to this stream, from the held set and the store; the default key is never dropped. */
  dropStream(streamId: string): E2eKeyRecord[] {
    const held = this.held.find((key) => key.streamId === streamId)
    if (!held) return this.held
    this.held = this.held.filter((key) => key !== held)
    this.opts.store.remove(held.account)
    this.log(`Threa sealed: dropped ${held.keyId}, the key for revoked stream ${streamId}`)
    return this.held
  }

  /** The key a wrap for `streamId` must be addressed to, once `ensureForStream` has resolved. */
  forStream(streamId: string): HeldE2eKey | undefined {
    if (this.opts.account !== null) return this.held.find((key) => !key.streamId)
    return this.held.find((key) => key.streamId === streamId)
  }

  /** `publicKey`/`publicKeyId` also name the default key for older servers, and are omitted under the per-stream policy. */
  presenceFields():
    | { e2eKeys: { keyId: string; publicKey: string; streamId?: string }[]; publicKey?: string; publicKeyId?: string }
    | Record<string, never> {
    if (this.held.length === 0) return {}
    const e2eKeys = this.held.map((key) => ({
      keyId: key.keyId,
      publicKey: key.publicKey,
      ...(key.streamId ? { streamId: key.streamId } : {}),
    }))
    const unscoped = this.held.find((key) => !key.streamId)
    return unscoped ? { e2eKeys, publicKey: unscoped.publicKey, publicKeyId: unscoped.keyId } : { e2eKeys }
  }

  /** Concurrent callers for the same account share one attempt, so they never race to mint. */
  private async loadAccount(account: string, streamId: string | undefined): Promise<HeldE2eKey[]> {
    const existing = this.held.find((key) => key.account === account)
    if (existing) return this.held
    let attempt = this.inFlight.get(account)
    if (!attempt) {
      attempt = this.mintAccount(account, streamId).finally(() => this.inFlight.delete(account))
      this.inFlight.set(account, attempt)
    }
    return attempt
  }

  private async mintAccount(account: string, streamId: string | undefined): Promise<HeldE2eKey[]> {
    const record = this.opts.store.read(account) ?? (await this.createRecord(account))
    if (!this.held.some((key) => key.account === account)) {
      this.held = [...this.held, { ...record, account, ...(streamId ? { streamId } : {}) }]
    }
    return this.held
  }

  private async createRecord(account: string): Promise<E2eKeyRecord> {
    const legacy = account === this.opts.account ? this.opts.legacy?.() : undefined
    if (legacy) {
      const adopted = this.opts.store.createExclusive(account, legacy)
      this.log(
        `Threa sealed: adopted this install's existing key ${adopted.keyId} into ${this.opts.store.describe} as ${account}`
      )
      return adopted
    }
    const minted = this.opts.store.createExclusive(account, await this.opts.mint())
    this.log(`Threa sealed: end-to-end key ${minted.keyId} is in ${this.opts.store.describe} as ${account}`)
    return minted
  }
}

/** Everything that decides which key a runtime holds: two processes on one machine with equal settings load the same key. */
export interface RuntimeKeySettings {
  scope: E2eKeyScope
  /** Unset lets a working keychain win, as {@link resolveKeyStore} decides. */
  store?: E2eKeyStoreKind
  /** Where the file store keeps its keys. */
  dir: string
  /** The pre-keyring single-key file this runtime adopts while its account is empty. */
  legacyPath: string
  instanceId: string
  /** The bot's API key; hashed, never stored. */
  identitySeed: string
}

/** @throws when no store can be resolved (see {@link resolveKeyStore}). */
export function runtimeKeyring(settings: RuntimeKeySettings, log?: (message: string) => void): E2eKeyring {
  const account = e2eKeyAccount({
    scope: settings.scope,
    hostname: hostname(),
    instanceId: settings.instanceId,
    identitySeed: settings.identitySeed,
  })
  const files = new FileKeyStore({ dir: settings.dir })
  return new E2eKeyring({
    store: resolveKeyStore({
      requested: settings.store,
      platform: process.platform,
      dir: settings.dir,
      hasExistingFileKey: account === null ? files.hasAny() : files.read(account) !== undefined,
    }),
    account,
    mint: mintE2eKeyRecord,
    legacy: () => readLegacyBikFile(settings.legacyPath),
    log,
  })
}

/** The pre-keyring BIK file, to adopt rather than replace: its `publicKeyId` addresses every existing wrap. */
export function readLegacyBikFile(path: string): E2eKeyRecord | undefined {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    if (
      typeof parsed.publicKeyId === "string" &&
      typeof parsed.publicKey === "string" &&
      typeof parsed.privateKey === "string"
    ) {
      return { keyId: parsed.publicKeyId, publicKey: parsed.publicKey, privateKey: parsed.privateKey }
    }
  } catch {}
  return undefined
}
