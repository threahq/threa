import { rmSync } from "node:fs"
import { BotSupervisorTransport, createSessionStarter, starterCommandCapabilities } from "@threahq/harness-client"
import {
  ThreaClient,
  listStartedSessions,
  readStartedSession,
  sessionKeySettings,
  startedSessionDir,
  writeStartedSession,
  type ShutdownOptions,
  type StartedSessionRecord,
} from "@threahq/remote-session"
import { startedSessionConfig, type HermesRemoteConfig } from "./config"
import { createHermesConnector, type HermesConnector } from "./connector"
import { HermesRunsClient, type FetchLike } from "./hermes-client"
import { HERMES_RUNTIME } from "./run-bridge"
import { errorText, loadModelOptions, startCapabilities } from "./session-control"

const REFRESH_MS = 10 * 60_000
const MODELS_RETRY_MS = 5_000
const FAILURE_LOG_LINES = 20

export interface HermesSessionsOptions {
  log: (message: string) => void
  fetch?: FetchLike
  archiveGraceMs?: number
}

export interface HermesSessions {
  /** A restore or a message named this session. */
  nudge(runtimeSessionId: string): Promise<void>
  start(): Promise<void>
  shutdown(options?: ShutdownOptions): Promise<void>
}

/**
 * Runs the sessions Threa starts for new scratchpads, each a connector of its own beside the main one in this process.
 * A session's directory outlives the process and an archive, so either brings it back; the link ending removes it.
 */
export function createHermesSessions(config: HermesRemoteConfig, options: HermesSessionsOptions): HermesSessions {
  const { log } = options
  const { sessionsDir } = config.install
  const client = new ThreaClient(config)
  const hermes = new HermesRunsClient({
    baseUrl: config.hermes.apiUrl,
    apiKey: config.hermes.apiKey,
    fetch: options.fetch,
  })
  const running = new Map<string, HermesConnector>()
  const closing = new Map<string, Promise<void>>()
  const lastLines = new Map<string, string[]>()
  let models: Record<string, unknown> = {}
  let stopped = false

  const open = (record: StartedSessionRecord): HermesConnector => {
    const id = record.runtimeSessionId
    const lines: string[] = []
    lastLines.set(id, lines)
    const connector = createHermesConnector(startedSessionConfig(config, record), {
      fetch: options.fetch,
      archiveGraceMs: options.archiveGraceMs,
      log: (message) => {
        lines.push(message)
        if (lines.length > FAILURE_LOG_LINES) lines.shift()
        log(`${id}: ${message}`)
      },
      started: {
        onLinkGone: () => {
          log(`Threa no longer has session ${id}; removing it`)
          void remove(id)
        },
        onArchived: () => {
          log(`scratchpad ${record.rootStreamId} is archived; session ${id} waits for it to be restored`)
          void close(id)
        },
      },
    })
    running.set(id, connector)
    return connector
  }

  const close = async (id: string, shutdown?: ShutdownOptions): Promise<void> => {
    const connector = running.get(id)
    if (!connector) return closing.get(id)
    running.delete(id)
    const closed = connector
      .shutdown(shutdown)
      .catch((error) => log(`closing session ${id} failed: ${errorText(error)}`))
      .finally(() => closing.delete(id))
    closing.set(id, closed)
    await closed
  }

  const remove = async (id: string): Promise<void> => {
    await close(id)
    lastLines.delete(id)
    rmSync(startedSessionDir(sessionsDir, id), { recursive: true, force: true })
  }

  const reopen = async (record: StartedSessionRecord): Promise<void> => {
    const id = record.runtimeSessionId
    await closing.get(id)
    if (stopped || running.has(id)) return
    try {
      await open(record).start()
    } catch (error) {
      log(`opening session ${id} failed: ${errorText(error)}`)
      await close(id)
    }
  }

  const starter = createSessionStarter({
    client,
    instanceId: `${config.instanceId}-starter`,
    runtimeKind: HERMES_RUNTIME.kind,
    log,
    sessionKeys: sessionKeySettings(config, HERMES_RUNTIME.kind),
    capabilities: () => ({ ...models, ...starterCommandCapabilities([]) }),
    startedAt: ({ runtimeSessionId }) => {
      const found = readStartedSession(sessionsDir, runtimeSessionId)
      return found ? Date.parse(found.record.startedAt) : undefined
    },
    start: async (session, startedAt) => {
      if (stopped) return
      const record = {
        instanceId: session.instanceId,
        runtimeSessionId: session.runtimeSessionId,
        rootStreamId: session.rootStreamId,
        startedAt: new Date(startedAt).toISOString(),
      }
      const connector = open(record)
      try {
        if (session.model) await connector.startOn(session.model, session.rootStreamId)
        writeStartedSession(sessionsDir, record)
        await connector.start()
      } catch (error) {
        await close(session.runtimeSessionId)
        throw error
      }
    },
    lastErrorLines: ({ runtimeSessionId }) => lastLines.get(runtimeSessionId)?.join("\n"),
    giveUp: ({ runtimeSessionId }) => void remove(runtimeSessionId),
  })

  const nudge = async (id: string): Promise<void> => {
    if (id === config.runtimeSessionId || running.has(id)) return
    const record = listStartedSessions(sessionsDir, log).find((entry) => entry.runtimeSessionId === id)
    if (record) await reopen(record)
    else await starter.check()
  }

  const sweep = async (): Promise<void> => {
    const idle = listStartedSessions(sessionsDir, log).filter(({ runtimeSessionId }) => !running.has(runtimeSessionId))
    await Promise.all(
      idle.map(async (record) => {
        try {
          if (await client.getStreamArchivedAt(record.rootStreamId)) return
        } catch (error) {
          log(`could not check scratchpad ${record.rootStreamId}: ${errorText(error)}; its link decides`)
        }
        await reopen(record)
      })
    )
  }

  /** The gateway can come up after the connector, so a failed read is retried soon and keeps the last list. */
  const refreshModels = async (failures = 0): Promise<void> => {
    let delay = REFRESH_MS
    try {
      const loaded = startCapabilities(await loadModelOptions(hermes))
      const changed = JSON.stringify(loaded) !== JSON.stringify(models)
      models = loaded
      if (changed && !stopped) await starter.start()
    } catch (error) {
      delay = Math.min(REFRESH_MS, MODELS_RETRY_MS * 2 ** failures)
      log(`reading the Hermes models failed: ${errorText(error)}; retrying in ${delay}ms`)
    }
    if (stopped) return
    modelsTimer = setTimeout(() => void refreshModels(delay === REFRESH_MS ? 0 : failures + 1), delay)
  }

  const transport = new BotSupervisorTransport({
    baseUrl: config.baseUrl,
    workspaceId: config.workspaceId,
    apiKey: config.apiKey,
    onReady: () => {
      void sweep()
      void starter.check()
    },
    onSessionRestored: ({ runtimeSessionId }) => void nudge(runtimeSessionId),
    onInvocationAvailable: ({ runtimeSessionId }) => void nudge(runtimeSessionId),
    log,
  })
  let sweepTimer: ReturnType<typeof setInterval> | undefined
  let modelsTimer: ReturnType<typeof setTimeout> | undefined

  return {
    nudge,
    start: async () => {
      sweepTimer = setInterval(() => void sweep(), REFRESH_MS)
      void transport.connect()
      await Promise.all([starter.start(), refreshModels(), sweep()])
    },
    shutdown: async (shutdown) => {
      stopped = true
      clearInterval(sweepTimer)
      clearTimeout(modelsTimer)
      transport.disconnect()
      await Promise.all([starter.stop(), ...[...running.keys()].map((id) => close(id, shutdown)), ...closing.values()])
    },
  }
}
