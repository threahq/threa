import { rmSync } from "node:fs"
import { join } from "node:path"
import { BotSupervisorTransport, heldPresenceBody, spawnRuntimesResolver } from "@threahq/harness-client"
import {
  RemoteSession,
  ThreaApiError,
  ThreaClient,
  writeFileAtomic,
  type RuntimePresenceReport,
  type RuntimeSessionLink,
  type ShutdownOptions,
} from "@threahq/remote-session"
import { T3Auth, type FetchLike } from "./auth"
import { modelSelectionOf, readJsonFile, THREAD_STATE_FILE, type T3Install, type T3RemoteConfig } from "./config"
import { DormantLink } from "./dormant-link"
import { Hibernation, hibernationDir, systemctlUser, unitHibernation } from "./hibernation"
import { T3CODE_RUNTIME, T3TurnRunner, type PendingSpawn, type ThreadStore } from "./run-bridge"
import { createT3SessionControl } from "./session-control"
import { T3Client, type ModelSelection } from "./t3-client"

/** The T3 Code MCP client and its token source, as every process of the install builds them from its config. */
export function t3ClientFor(
  config: T3RemoteConfig,
  options: { fetch?: FetchLike; log: (message: string) => void }
): { auth: T3Auth; client: T3Client } {
  const auth = new T3Auth({
    url: config.t3.url,
    access: config.t3.access,
    tokenPath: config.install.tokenPath,
    autoLogin: config.t3.autoLogin,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    log: options.log,
  })
  return { auth, client: new T3Client(config.t3.url, auth, options.fetch) }
}

function pendingSpawnOf(value: unknown): PendingSpawn | undefined {
  const { title, model } = (value ?? {}) as { title?: unknown; model?: unknown }
  if (typeof title !== "string") return undefined
  const selection = modelSelectionOf(model)
  return { title, ...(selection ? { model: selection } : {}) }
}

function stringEntries(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries((value ?? {}) as Record<string, unknown>).flatMap(([key, entry]) =>
      typeof entry === "string" && entry.length > 0 ? [[key, entry] as const] : []
    )
  )
}

function stringLists(value: unknown): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries((value ?? {}) as Record<string, unknown>).flatMap(([key, entry]) => {
      if (!Array.isArray(entry)) return []
      const runs = [...new Set(entry.filter((run): run is string => typeof run === "string" && run.length > 0))]
      return runs.length ? [[key, runs]] : []
    })
  )
}

/** Stream → thread links, the `/model` default, pending spawns and each thread's last delivered run, swapped in whole so a crash cannot truncate it. */
export function createFileThreadStore(path: string): ThreadStore {
  return {
    load: () => {
      const parsed = readJsonFile(path) ?? {}
      const threads = stringEntries(parsed.threads)
      const attachments = Object.fromEntries(
        Object.entries((parsed.attachments ?? {}) as Record<string, unknown>).map(([threadId, entries]) => [
          threadId,
          stringEntries(entries),
        ])
      )
      const delivered = stringEntries(parsed.delivered)
      const posted = stringLists(parsed.posted)
      const owed = stringLists(parsed.owed)
      const spawns = Object.fromEntries(
        Object.entries((parsed.spawns ?? {}) as Record<string, unknown>).flatMap(([key, value]) => {
          const spawn = pendingSpawnOf(value)
          return spawn ? [[key, spawn] as const] : []
        })
      )
      const model = modelSelectionOf(parsed.model)
      return {
        threads,
        ...(Object.keys(attachments).length ? { attachments } : {}),
        ...(model ? { model } : {}),
        ...(Object.keys(spawns).length > 0 ? { spawns } : {}),
        ...(Object.keys(delivered).length > 0 ? { delivered } : {}),
        ...(Object.keys(posted).length > 0 ? { posted } : {}),
        ...(Object.keys(owed).length > 0 ? { owed } : {}),
      }
    },
    save: (state) => writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`),
  }
}

export type LastUsedModelPaths = Pick<T3Install, "lastModelPath" | "accountStatePath">

/**
 * The account's last-used model, else the one its main connector launches on, which is all an install from before the
 * record has. A damaged file is skipped, since every connector of the account shares them.
 */
export function readLastUsedModel(
  paths: LastUsedModelPaths,
  log: (message: string) => void
): ModelSelection | undefined {
  for (const path of [paths.lastModelPath, paths.accountStatePath]) {
    try {
      const model = modelSelectionOf(readJsonFile(path)?.model)
      if (model) return model
    } catch (error) {
      log(`ignoring the last-used model: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return undefined
}

/**
 * Mirrors this connector's model changes into the account's last-used model. With `startsFromIt`, a state that has no
 * model of its own loads `picked`, else the last-used one; `picked` is mirrored on the next save like any change.
 */
export function withLastUsedModel(
  store: ThreadStore,
  paths: LastUsedModelPaths,
  startsFromIt: boolean,
  log: (message: string) => void,
  picked?: ModelSelection
): ThreadStore {
  const path = paths.lastModelPath
  let current: ModelSelection | undefined
  return {
    load: () => {
      const state = store.load()
      const seed = startsFromIt && !state.model ? picked : undefined
      const model = state.model ?? seed ?? (startsFromIt ? readLastUsedModel(paths, log) : undefined)
      current = seed ? undefined : model
      return model ? { ...state, model } : state
    },
    save: (state) => {
      store.save(state)
      const changed = state.model && JSON.stringify(state.model) !== JSON.stringify(current)
      current = state.model
      if (!changed) return
      try {
        writeFileAtomic(path, `${JSON.stringify({ model: state.model })}\n`)
      } catch (error) {
        log(`recording the last-used model failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
  }
}

/** Once closed, saves are dropped, so nothing recreates a session directory removed for good. */
export function closableThreadStore(store: ThreadStore): ThreadStore & { close(): void } {
  let closed = false
  return {
    load: () => store.load(),
    save: (state) => {
      if (!closed) store.save(state)
    },
    close: () => {
      closed = true
    },
  }
}

class StartedSessionClient extends ThreaClient {
  constructor(
    config: T3RemoteConfig,
    private readonly onLinkGone: () => void
  ) {
    super(config)
  }

  override async createSession(body: Record<string, unknown>): Promise<RuntimeSessionLink> {
    try {
      return await super.createSession(body)
    } catch (error) {
      if (error instanceof ThreaApiError && error.status === 409 && error.code === "RUNTIME_SESSION_NOT_FOUND") {
        this.onLinkGone()
      }
      throw error
    }
  }
}

export interface T3ConnectorOptions {
  fetch?: FetchLike
  log?: (message: string) => void
  hibernation?: Hibernation
  /** Override the archive→restore grace window (tests). */
  archiveGraceMs?: number
}

const IDLE_WIND_DOWN_AFTER_MS = 90 * 60_000
const IDLE_TICK_MS = 60_000
const WATCH_TICK_MS = 5_000

export interface T3Connector {
  start(): Promise<void>
  shutdown(options?: ShutdownOptions): Promise<void>
}

export function createT3Connector(config: T3RemoteConfig, options: T3ConnectorOptions = {}): T3Connector {
  const log = options.log ?? (() => {})
  const { auth, client: t3 } = t3ClientFor(config, { ...(options.fetch ? { fetch: options.fetch } : {}), log })

  const client = config.startedSession ? new StartedSessionClient(config, () => linkGone()) : new ThreaClient(config)
  let session: RemoteSession
  const threadStore = closableThreadStore(
    withLastUsedModel(
      createFileThreadStore(join(config.install.workDir, THREAD_STATE_FILE)),
      config.install,
      config.startedSession === true,
      log,
      config.startedModel
    )
  )
  const runner = new T3TurnRunner({
    client: t3,
    session: {
      get rootStreamId() {
        return session.rootStreamId
      },
      recordSteps: (id, frames, statusText) => session.recordSteps(id, frames, statusText),
      reply: (id, text) => session.reply(id, text),
      sendInterim: (id, text) => session.sendInterim(id, text),
      postToInvocation: (id, body) => session.postToInvocation(id, body),
      endTurn: (id, text) => session.endTurn(id, text),
      adoptRuntimeRun: async (input) => {
        if (!(await dormant.ensureAwake())) throw new Error("The scratchpad is archived or could not be linked.")
        return session.adoptRuntimeRun(input)
      },
      isEncrypted: async (streamId) => (await client.getStream(streamId)).e2eEnabled,
      failTurn: (id, message) => session.failTurn(id, message),
      requestDecision: (input, opts) => session.requestDecision(input, opts),
      react: (input) => session.react(input),
      keepAlive: (streamId) => session.keepAlive(streamId),
    },
    access: config.t3.access,
    ...(config.t3.projectId === undefined ? {} : { projectId: config.t3.projectId }),
    traceMode: config.traceMode,
    sealedFullTrace: config.sealedFullTrace,
    threadStore,
    onModelNoted: () => void session.refreshCapabilities(),
    log,
  })
  const sessionControl = createT3SessionControl(runner, t3, {
    threa: { baseUrl: config.baseUrl, apiKey: config.apiKey },
    spawnRuntimes: spawnRuntimesResolver((error) => log(`harnessd runtimes: ${error}; /spawn offers T3 Code only`)),
    brief: (input) =>
      client.briefSession({ instanceId: config.instanceId, runtimeSessionId: config.runtimeSessionId, ...input }),
  })
  let presence: RuntimePresenceReport | undefined

  const hibernation = config.systemdUnit
    ? unitHibernation(
        options.hibernation ?? new Hibernation(hibernationDir(), systemctlUser, log),
        config.systemdUnit,
        config.runtimeSessionId,
        log,
        !config.startedSession
      )
    : undefined
  let retired = false
  const linkGone = () => {
    if (retired) return
    retired = true
    log(`Threa no longer has session ${config.runtimeSessionId}; removing ${config.install.workDir}`)
    threadStore.close()
    try {
      rmSync(config.install.workDir, { recursive: true, force: true })
    } catch (error) {
      log(`removing ${config.install.workDir} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    hibernation?.retire()
  }
  const linkOnly = (rootStreamId: string) => ({
    coldStartIfArchived: "wait" as const,
    expectedRootStreamId: rootStreamId,
  })
  const archived = (rootStreamId: string) => {
    if (hibernation?.hibernate(rootStreamId)) return
    log(`scratchpad ${rootStreamId} archived; waiting for it to be restored`)
    dormant.sleep(rootStreamId)
  }

  const dormant = new DormantLink({
    runtimeSessionId: config.runtimeSessionId,
    watch: (nudge) => {
      const watcher = new BotSupervisorTransport({
        baseUrl: config.baseUrl,
        workspaceId: config.workspaceId,
        apiKey: config.apiKey,
        onReady: () => nudge(),
        onSessionRestored: (payload) => nudge(payload.runtimeSessionId),
        onInvocationAvailable: (payload) => nudge(payload.runtimeSessionId),
        log,
      })
      void watcher.connect()
      return watcher
    },
    isArchived: async (rootStreamId) => Boolean(await client.getStreamArchivedAt(rootStreamId)),
    revive: async (rootStreamId) => {
      session = createSession(linkOnly(rootStreamId))
      try {
        await session.start()
        if (!session.rootStreamId) throw new Error("the session did not link")
      } catch (error) {
        await session.shutdown()
        throw error
      }
    },
    isBusy: () => runner.busy || session.busy,
    windDownTarget: () => (presence ? session.rootStreamId : undefined),
    windDown: async () => {
      runner.shutdown()
      await session.shutdown()
    },
    holdPresence: async () => {
      if (presence) await client.updatePresence(heldPresenceBody(presence))
    },
    ...(config.startedSession && hibernation
      ? { stopAfterWindDown: (rootStreamId: string) => hibernation.stopIdle(rootStreamId) }
      : {}),
    archivedWhileIdle: archived,
    idleAfterMs: IDLE_WIND_DOWN_AFTER_MS,
    log,
  })
  const idleTimer = setInterval(() => void dormant.tick(), IDLE_TICK_MS)
  const watchTimer = setInterval(() => {
    if (!dormant.archived) void runner.watch()
  }, WATCH_TICK_MS)

  const createSession = (link: Partial<T3RemoteConfig> = {}) =>
    new RemoteSession({
      config: { ...config, ...link },
      client,
      delegate: {
        deliverTurn: (turn) => {
          dormant.touch()
          return runner.deliverTurn(turn)
        },
        reactions: true,
        sessionControl,
        onLinked: () => hibernation?.linked(),
        onArchived: ({ rootStreamId }) => {
          runner.shutdown()
          archived(rootStreamId)
        },
        onLinkRefusedArchived: ({ rootStreamId }) => void hibernation?.hibernate(rootStreamId),
      },
      runtime: T3CODE_RUNTIME,
      onPresence: (report) => {
        if (report.status !== "offline") presence = report
      },
      log,
      ...(options.archiveGraceMs === undefined ? {} : { archiveGraceMs: options.archiveGraceMs }),
    })
  session = createSession(hibernation?.root ? linkOnly(hibernation.root) : {})

  return {
    start: async () => {
      await auth.token()
      await session.start()
    },
    shutdown: async (shutdownOptions?: ShutdownOptions) => {
      clearInterval(idleTimer)
      clearInterval(watchTimer)
      await dormant.stop()
      runner.shutdown()
      await session.shutdown(shutdownOptions)
    },
  }
}
