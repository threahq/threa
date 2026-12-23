import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import { runtimeKeyring, type E2eKeyScope, type RuntimeKeySettings } from "@threahq/bot-runtime-client"
import { SESSION_STARTER_CAPABILITY, SUPERVISOR_HELD_CAPABILITY } from "./session-presence"

/** A session Threa linked for this starter whose process has not posted presence yet. */
export interface StartableSession {
  rootStreamId: string
  instanceId: string
  runtimeSessionId: string
  runtimeKind: string
  displayName: string | null
  model?: string | null
}

export interface SessionStarterClient {
  updatePresence(body: Record<string, unknown>): Promise<void>
  listStartableSessions(starterInstanceId: string): Promise<StartableSession[]>
  /** Rejects with an error carrying the HTTP `status`: 409 once the session posted presence, 404 once its link is gone. */
  reportSessionStartFailed(body: { instanceId: string; runtimeSessionId: string; message: string }): Promise<void>
}

export interface StarterClock {
  now(): number
  /** Runs `run` every `ms` until the returned cancel is called. */
  every(ms: number, run: () => void): () => void
}

const realStarterClock: StarterClock = {
  now: () => Date.now(),
  every: (ms, run) => {
    const timer = setInterval(run, ms)
    return () => clearInterval(timer)
  },
}

export interface SessionStarterOptions {
  client: SessionStarterClient
  /** The starter's own presence identity, distinct from any session's. */
  instanceId: string
  runtimeKind: string
  /** When this machine last tried to start the session, from the supervisor's own durable record; undefined if never. */
  startedAt(session: StartableSession): number | undefined
  /** Records `startedAt` durably, then starts the session's process. Throws when the start is refused. */
  start(session: StartableSession, startedAt: number): void | Promise<void>
  startFailed?(session: StartableSession): boolean
  /** The last lines the session's process logged as errors, for the failure notice. */
  lastErrorLines(session: StartableSession): string | undefined
  /** Stops whatever `start` began and removes its record. */
  giveUp(session: StartableSession): void
  /**
   * More presence capabilities, such as `modelSuggestions`, read at each heartbeat. It answers from what the caller
   * already holds; when it throws, the heartbeat goes out without them.
   */
  capabilities?: () => Record<string, unknown>
  /** Read at each heartbeat: while false the starter posts no presence, so Threa links no new sessions to it. */
  canStart?: () => boolean
  /**
   * The settings a started session loads its E2E key with. Under the `host` and `identity` scopes every session
   * started here holds that one key, so the starter loads it once (minting it when the machine has none) and posts it
   * as `e2eKeys` with each available heartbeat; under `instance` and `stream` it posts none.
   */
  sessionKeys?: RuntimeKeySettings
  log: (message: string) => void
  clock?: StarterClock
}

const SHARED_KEY_SCOPES: ReadonlySet<E2eKeyScope> = new Set(["host", "identity"])

/**
 * The session commands a brand-new session accepts as its first delivery: `/model` always, `/thinking` only when the
 * model it starts on offers `thinkingLevels`.
 */
export function starterCommandCapabilities(thinkingLevels: readonly string[]): {
  sessionControlCommands: string[]
  thinkingLevels?: string[]
} {
  return thinkingLevels.length > 0
    ? { sessionControlCommands: ["model", "thinking"], thinkingLevels: [...thinkingLevels] }
    : { sessionControlCommands: ["model"] }
}

export const STARTER_TICK_MS = 60_000
export const SESSION_START_TIMEOUT_MS = 2 * 60_000
const MAX_FAILURE_MESSAGE_CHARS = 2000

export interface SessionStarter {
  /** Posts starter presence and checks now, then again every tick. */
  start(): Promise<void>
  /** Asks Threa what to start; concurrent calls share one pass, plus one more if any arrived during it. */
  check(): Promise<void>
  /** Stops ticking and posts the starter offline. */
  stop(): Promise<void>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The last `count` lines of a session's log, for `lastErrorLines`; undefined when the log is missing or empty. */
export function lastLogLines(path: string, count: number): string | undefined {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
  return text.trimEnd().split("\n").slice(-count).join("\n") || undefined
}

function statusOf(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined
}

/**
 * Advertises a supervisor as a session starter, starts each session Threa links for it once, and reports a session
 * that is still not up after the timeout. The supervisor owns how a session runs and where its record lives.
 */
export function createSessionStarter(options: SessionStarterOptions): SessionStarter {
  const { client, log } = options
  const clock = options.clock ?? realStarterClock
  let cancel: (() => void) | undefined
  let running: Promise<void> | undefined
  let again = false
  let capabilitiesFailing = false
  let e2eKeys: Array<{ keyId: string; publicKey: string }> = []
  let keysLoaded: Promise<void> | undefined

  const presence = (status: "available" | "offline", extra: Record<string, unknown> = {}) => ({
    runtimeKind: options.runtimeKind,
    instanceId: options.instanceId,
    status,
    acceptingInvocations: false,
    capabilities: { ...extra, [SUPERVISOR_HELD_CAPABILITY]: true, [SESSION_STARTER_CAPABILITY]: true },
  })

  const extraCapabilities = (): Record<string, unknown> => {
    if (!options.capabilities) return {}
    try {
      const extra = options.capabilities()
      capabilitiesFailing = false
      return extra
    } catch (error) {
      if (!capabilitiesFailing) log(`reading starter capabilities failed: ${messageOf(error)}; posting without them`)
      capabilitiesFailing = true
      return {}
    }
  }

  const advertise = async () => {
    if (options.canStart && !options.canStart()) return
    try {
      await client.updatePresence({
        ...presence("available", extraCapabilities()),
        ...(e2eKeys.length > 0 ? { e2eKeys } : {}),
      })
    } catch (error) {
      log(`posting starter presence failed: ${messageOf(error)}`)
    }
  }

  const loadSessionKeys = async () => {
    const settings = options.sessionKeys
    if (!settings) return
    if (!SHARED_KEY_SCOPES.has(settings.scope)) {
      log(`sessions started here each hold their own key (keyScope ${settings.scope}); publishing none`)
      return
    }
    if (!isAbsolute(settings.dir) || !isAbsolute(settings.legacyPath)) {
      log("a relative E2E key path resolves against each session's own working directory; publishing no key")
      return
    }
    try {
      const held = await runtimeKeyring(settings, log).ensure()
      e2eKeys = held.map(({ keyId, publicKey }) => ({ keyId, publicKey }))
    } catch (error) {
      log(`loading the E2E key started sessions will hold failed: ${messageOf(error)}; publishing none`)
    }
  }

  const fail = async (session: StartableSession, reason: string) => {
    const lines = options.lastErrorLines(session)?.trim()
    const room = MAX_FAILURE_MESSAGE_CHARS - reason.length - 10
    const message =
      lines && room > 0
        ? `${reason}\n\n\`\`\`\n${lines.slice(-room)}\n\`\`\``
        : reason.slice(0, MAX_FAILURE_MESSAGE_CHARS)
    try {
      await client.reportSessionStartFailed({
        instanceId: session.instanceId,
        runtimeSessionId: session.runtimeSessionId,
        message,
      })
    } catch (error) {
      if (statusOf(error) === 409) {
        log(`session ${session.runtimeSessionId} came up as it was reported failed; keeping it`)
        return
      }
      if (statusOf(error) !== 404) {
        log(`reporting session ${session.runtimeSessionId} failed: ${messageOf(error)}; retrying on the next check`)
        return
      }
    }
    log(`session ${session.runtimeSessionId} did not start: ${reason}`)
    options.giveUp(session)
  }

  const handle = async (session: StartableSession) => {
    const startedAt = options.startedAt(session)
    if (startedAt === undefined) {
      log(`starting session ${session.runtimeSessionId} for scratchpad ${session.rootStreamId}`)
      try {
        await options.start(session, clock.now())
      } catch (error) {
        await fail(session, `Starting the session failed: ${messageOf(error)}`)
      }
      return
    }
    if (options.startFailed?.(session)) return fail(session, "The session failed to start.")
    if (clock.now() - startedAt < SESSION_START_TIMEOUT_MS) return
    await fail(session, `The session did not come up within ${SESSION_START_TIMEOUT_MS / 60_000} minutes.`)
  }

  const checkOnce = async () => {
    let sessions: StartableSession[]
    try {
      sessions = await client.listStartableSessions(options.instanceId)
    } catch (error) {
      log(`listing sessions to start failed: ${messageOf(error)}`)
      return
    }
    for (const session of sessions) {
      try {
        await handle(session)
      } catch (error) {
        log(`handling session ${session.runtimeSessionId} failed: ${messageOf(error)}`)
      }
    }
  }

  const check = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      do {
        again = false
        await checkOnce()
      } while (again)
    })().finally(() => {
      running = undefined
    })
    return running
  }

  const tick = async () => {
    await advertise()
    await check()
  }

  return {
    start: async () => {
      cancel ??= clock.every(STARTER_TICK_MS, () => void tick())
      await (keysLoaded ??= loadSessionKeys())
      return tick()
    },
    check,
    stop: async () => {
      cancel?.()
      cancel = undefined
      try {
        await client.updatePresence(presence("offline"))
      } catch (error) {
        log(`posting starter offline failed: ${messageOf(error)}`)
      }
    },
  }
}
