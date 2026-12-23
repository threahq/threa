import { readFileSync } from "node:fs"
import {
  RemoteSession,
  StartedSessionClient,
  ThreaClient,
  writeFileAtomic,
  type ShutdownOptions,
} from "@threahq/remote-session"
import type { HermesRemoteConfig } from "./config"
import { HermesRunsClient, type FetchLike } from "./hermes-client"
import { HERMES_RUNTIME, HermesTurnRunner, type ConversationStore } from "./run-bridge"
import { createHermesSessionControl } from "./session-control"

/** `/clear` generations, thread forks and `/model` locks, swapped in whole so a crash cannot truncate it. */
export function createFileConversationStore(path: string): ConversationStore {
  return {
    load: () => {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
        const generations = Object.fromEntries(
          Object.entries((parsed.generations ?? {}) as Record<string, unknown>).flatMap(([key, value]) =>
            typeof value === "number" && Number.isFinite(value) ? [[key, value] as const] : []
          )
        )
        const forked = Array.isArray(parsed.forked)
          ? parsed.forked.flatMap((entry) => (typeof entry === "string" && entry.length > 0 ? [entry] : []))
          : []
        const models = Object.fromEntries(
          Object.entries((parsed.models ?? {}) as Record<string, unknown>).flatMap(([key, value]) => {
            const { provider, model } = (value ?? {}) as { provider?: unknown; model?: unknown }
            return typeof provider === "string" && typeof model === "string"
              ? [[key, { provider, model }] as const]
              : []
          })
        )
        return { generations, forked, models }
      } catch {
        return { generations: {}, forked: [], models: {} }
      }
    },
    save: (state) => writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`),
  }
}

export interface HermesConnectorOptions {
  fetch?: FetchLike
  log?: (message: string) => void
  /** Set for a session Threa started, which its host closes and opens again instead of leaving it linked. */
  started?: {
    /** Threa ended the link: the session never comes back. */
    onLinkGone: () => void
    onArchived: () => void
  }
  /** Override the archive→restore grace window (tests). */
  archiveGraceMs?: number
}

export interface HermesConnector {
  session: RemoteSession
  /** Locks a scratchpad's conversation to one of the gateway's models, named exactly; throws when it can't. */
  startOn(model: string, rootStreamId: string): Promise<void>
  start(): Promise<void>
  shutdown(options?: ShutdownOptions): Promise<void>
}

export function createHermesConnector(
  config: HermesRemoteConfig,
  options: HermesConnectorOptions = {}
): HermesConnector {
  const log = options.log ?? (() => {})
  const { started } = options
  const client = started ? new StartedSessionClient(config, started.onLinkGone) : new ThreaClient(config)
  const hermes = new HermesRunsClient({
    baseUrl: config.hermes.apiUrl,
    apiKey: config.hermes.apiKey,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })

  let session: RemoteSession
  const runner = new HermesTurnRunner({
    client: hermes,
    session: {
      get rootStreamId() {
        return session.rootStreamId
      },
      recordSteps: (id, frames, statusText) => session.recordSteps(id, frames, statusText),
      reply: (id, text) => session.reply(id, text),
      failTurn: (id, message) => session.failTurn(id, message),
      requestDecision: (input, opts) => session.requestDecision(input, opts),
    },
    sessionKeyFor: (rootStreamId) => `threa:${config.workspaceId}:${rootStreamId}`,
    conversationStore: createFileConversationStore(config.install.conversationsPath),
    onForked: (sourceId, forkId) => sessionControl.inheritModel(sourceId, forkId),
    log,
  })

  const sessionControl = createHermesSessionControl(runner, hermes, log)

  session = new RemoteSession({
    config,
    client,
    delegate: {
      deliverTurn: (turn) => runner.deliverTurn(turn),
      sessionControl,
      ...(started ? { onArchived: started.onArchived, onLinkRefusedArchived: started.onArchived } : {}),
    },
    runtime: HERMES_RUNTIME,
    log,
    archiveGraceMs: options.archiveGraceMs,
  })

  return {
    session,
    startOn: sessionControl.startOn,
    start: () => session.start(),
    shutdown: async (shutdownOptions?: ShutdownOptions) => {
      runner.shutdown()
      await session.shutdown(shutdownOptions)
    },
  }
}
