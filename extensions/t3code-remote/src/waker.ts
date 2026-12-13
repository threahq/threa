import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import {
  BotSupervisorTransport,
  createSessionStarter,
  lastLogLines,
  starterCommandCapabilities,
  type SessionStarterClient,
  type SessionStarterOptions,
  type StartableSession,
  type StarterClock,
} from "@threahq/harness-client"
import { ThreaClient, sessionKeySettings } from "@threahq/remote-session"
import {
  readSessionRecord,
  sessionDir,
  sessionUnitName,
  writeSessionRecord,
  type T3Install,
  type T3RemoteConfig,
} from "./config"
import { readLastUsedModel, t3ClientFor } from "./connector"
import { Hibernation, hibernationDir, systemctlUser, type HibernationRecord, type Systemctl } from "./hibernation"
import { T3CODE_RUNTIME } from "./run-bridge"
import { pickedModel, pickerValuesOf, suggestionsFrom, thinkingLevels } from "./session-control"
import type { ModelSelection, ProviderInfo } from "./t3-client"

export interface WakerOptions {
  hibernating: () => HibernationRecord[]
  isArchived: (rootStreamId: string) => Promise<boolean>
  start: (unit: string) => void
  /** Whether this machine holds the record of a session it started under this id. */
  isRecorded: (runtimeSessionId: string) => boolean
  /** Asks Threa which sessions this machine must start, and starts them. */
  listStartable: () => Promise<void>
  log: (message: string) => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Starts hibernating connector units and started sessions again from one supervisor socket; starting a unit that is already up is a no-op. */
export function createWaker(options: WakerOptions) {
  const startUnit = (unit: string, why: string) => {
    options.log(`${why}; starting ${unit}`)
    try {
      options.start(unit)
    } catch (error) {
      options.log(`starting ${unit} failed: ${messageOf(error)}`)
    }
  }
  return {
    /** A restore or a message named this session. */
    async nudge(runtimeSessionId: string): Promise<void> {
      const record = options.hibernating().find((entry) => entry.runtimeSessionId === runtimeSessionId)
      if (record) return startUnit(record.unit, `session ${runtimeSessionId} wanted again`)
      if (options.isRecorded(runtimeSessionId)) {
        return startUnit(sessionUnitName(runtimeSessionId), `started session ${runtimeSessionId} wanted`)
      }
      await options.listStartable()
    },
    /** Catch restores no push reached this waker for. */
    async sweep(): Promise<void> {
      for (const record of options.hibernating()) {
        if (!record.rootStreamId) continue
        try {
          const archived = await options.isArchived(record.rootStreamId)
          if (!archived) startUnit(record.unit, `scratchpad ${record.rootStreamId} restored`)
        } catch (error) {
          options.log(`could not check scratchpad ${record.rootStreamId}: ${messageOf(error)}`)
        }
      }
    },
  }
}

const SESSION_ERROR_LOG = "connector.error.log"
const FAILURE_LOG_LINES = 20

export interface T3WakerDeps {
  install: T3Install
  /** The main connector's instance id; the starter's own is derived from it, since presence is keyed by instance. */
  connectorInstanceId: string
  client: SessionStarterClient & Pick<ThreaClient, "getStreamArchivedAt">
  /** The models T3 Code offers now. */
  providers: () => Promise<ProviderInfo[]>
  hibernationDir: string
  systemctl: Systemctl
  /** The key settings of the sessions the template unit runs: the waker's own, since both read one config. */
  sessionKeys?: SessionStarterOptions["sessionKeys"]
  log: (message: string) => void
  clock?: StarterClock
}

/** The waker's decisions without its socket: wake hibernating units, start the sessions Threa links for this machine. */
export function createT3Waker(deps: T3WakerDeps) {
  const { install, systemctl, log } = deps
  const hibernation = new Hibernation(deps.hibernationDir, systemctl, log)
  const unitOf = (session: StartableSession) => sessionUnitName(session.runtimeSessionId)
  let models: ProviderInfo[] | undefined
  let modelsFailing = false
  const refreshModels = async (): Promise<void> => {
    try {
      models = await deps.providers()
      modelsFailing = false
    } catch (error) {
      models = undefined
      if (!modelsFailing) log(`reading the T3 Code models failed: ${messageOf(error)}; advertising none`)
      modelsFailing = true
    }
  }
  const resolvePick = async (pick: string): Promise<ModelSelection> => {
    try {
      models = await deps.providers()
    } catch (error) {
      throw new Error(`Could not read the T3 Code models to start on ${pick}: ${messageOf(error)}`)
    }
    const picked = pickedModel(models, pick, readLastUsedModel(install, log))
    if (!("selection" in picked)) throw new Error(`T3 Code cannot start on the picked model: ${picked.message}`)
    return picked.selection
  }
  let templateMissing = false
  const templateInstalled = (): boolean => {
    const installed = existsSync(install.sessionUnitPath)
    if (!installed && !templateMissing) {
      log(
        `${install.sessionUnitPath} is not installed, so this machine starts no sessions; run threa-t3code-install --force`
      )
    }
    templateMissing = !installed
    return installed
  }
  const starter = createSessionStarter({
    client: deps.client,
    instanceId: `${deps.connectorInstanceId}-starter`,
    runtimeKind: T3CODE_RUNTIME.kind,
    log,
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.sessionKeys ? { sessionKeys: deps.sessionKeys } : {}),
    capabilities: () => {
      if (!models?.length) return {}
      const startModel = readLastUsedModel(install, log)
      const start = pickerValuesOf(startModel)
      return {
        modelSuggestions: suggestionsFrom(models),
        ...starterCommandCapabilities(startModel ? thinkingLevels(models, startModel) : []),
        ...(start.model ? { startModel: start.model } : {}),
        ...(start.thinkingLevel ? { startThinkingLevel: start.thinkingLevel } : {}),
      }
    },
    canStart: templateInstalled,
    startedAt: (session) => {
      const record = readSessionRecord(install, session.runtimeSessionId)
      return record ? Date.parse(record.startedAt) : undefined
    },
    start: async (session, startedAt) => {
      const model = session.model ? await resolvePick(session.model) : undefined
      writeSessionRecord(install, {
        instanceId: session.instanceId,
        runtimeSessionId: session.runtimeSessionId,
        rootStreamId: session.rootStreamId,
        startedAt: new Date(startedAt).toISOString(),
        ...(model ? { model } : {}),
      })
      systemctl(["start", unitOf(session)])
    },
    lastErrorLines: (session) =>
      lastLogLines(join(sessionDir(install, session.runtimeSessionId), SESSION_ERROR_LOG), FAILURE_LOG_LINES),
    giveUp: (session) => {
      try {
        hibernation.retire(unitOf(session))
      } finally {
        rmSync(sessionDir(install, session.runtimeSessionId), { recursive: true, force: true })
      }
    },
  })
  const waker = createWaker({
    hibernating: () => hibernation.list(),
    isArchived: async (rootStreamId) => Boolean(await deps.client.getStreamArchivedAt(rootStreamId)),
    start: (unit) => systemctl(["start", unit]),
    isRecorded: (runtimeSessionId) => {
      try {
        return readSessionRecord(install, runtimeSessionId) !== undefined
      } catch (error) {
        log(`reading session ${runtimeSessionId}: ${messageOf(error)}`)
        return false
      }
    },
    listStartable: () => starter.check(),
    log,
  })
  return { waker, starter, hibernation, refreshModels }
}

const WAKE_RECONNECT_MS = 60_000
const WAKE_SWEEP_MS = 10 * 60_000
const MODEL_REFRESH_MS = 10 * 60_000

/** `threa-t3code wake`: the one resident process while connectors hibernate, starting each again when it is wanted, and starting the sessions Threa asks this machine for. */
export function createWakeService(config: T3RemoteConfig, deps: { log: (message: string) => void }) {
  const { log } = deps
  const dir = hibernationDir()
  const t3 = t3ClientFor(config, { log }).client
  const { waker, starter, hibernation, refreshModels } = createT3Waker({
    install: config.install,
    connectorInstanceId: config.instanceId,
    client: new ThreaClient(config),
    providers: async () => (await t3.call("orchestrator_capabilities", {})).providers,
    hibernationDir: dir,
    systemctl: systemctlUser,
    sessionKeys: sessionKeySettings(config, T3CODE_RUNTIME.kind),
    log,
  })
  const transport = new BotSupervisorTransport({
    baseUrl: config.baseUrl,
    workspaceId: config.workspaceId,
    apiKey: config.apiKey,
    onReady: () => {
      log("listening for restores and sessions to start")
      void waker.sweep()
      void starter.check()
    },
    onSessionRestored: (payload) => void waker.nudge(payload.runtimeSessionId),
    onInvocationAvailable: (payload) => void waker.nudge(payload.runtimeSessionId),
    log,
  })
  let timers: ReturnType<typeof setInterval>[] = []
  return {
    start(): void {
      log(`waking hibernating connectors (${hibernation.list().length} now) from ${dir}`)
      timers = [
        setInterval(() => void transport.connect(), WAKE_RECONNECT_MS),
        setInterval(() => void waker.sweep(), WAKE_SWEEP_MS),
        setInterval(() => void refreshModels(), MODEL_REFRESH_MS),
      ]
      void refreshModels()
      void transport.connect()
      void starter.start()
    },
    async shutdown(): Promise<void> {
      for (const timer of timers) clearInterval(timer)
      transport.disconnect()
      await starter.stop()
    },
  }
}
