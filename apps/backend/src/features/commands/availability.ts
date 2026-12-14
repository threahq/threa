import type { Pool } from "pg"
import {
  BotInvocationCapabilities,
  BotRuntimeStatuses,
  BotTypes,
  ASIDE_COMMAND,
  CommandKinds,
  StreamTypes,
  botHasCapability,
  isAsideHostType,
  SUPERVISOR_HELD_PRESENCE_TTL_MS,
  type BotRuntimeKind,
  type CommandArgumentInfo,
  type CommandArgumentSuggestion,
  type CommandInfo,
} from "@threahq/types"
import { withClient, type Querier } from "../../db"
import { canHostAside, checkStreamAccess, projectStreamForUser, StreamRepository, type Stream } from "../streams"
import { BotRepository } from "../public-api"
import {
  isSupervisorHeld,
  findFreshLinkStarter,
  findStartableAgentForUnlinkedRoot,
  linkStarterIsFresh,
  BotRuntimeInstanceRepository,
  type BotRuntimeInstance,
  resolveLinkedRuntimeRouteTarget,
  resolveRuntimeKindConfig,
} from "../bot-runtimes"
import type { CommandRegistry } from "./registry"
import { isRepliesAvailableInStream, REPLIES_COMMAND } from "./replies-command"
import { THREAD_COMMAND } from "./thread-command"
import {
  listClientActionCommandInfos,
  listSessionControlCommandInfos,
  listServerCommandInfos,
  listWorkspaceCommandInfos,
  SESSION_CONTROL_COMMAND_NAMES,
  SPAWN_MODEL_ARG,
  SPAWN_THINKING_ARG,
} from "./catalog"

export function supervisorHeldPresenceExpired(presence: BotRuntimeInstance, nowMs = Date.now()): boolean {
  if (!isSupervisorHeld(presence.capabilities)) return false
  const lastSeenMs = presence.lastSeenAt.getTime()
  if (!Number.isFinite(lastSeenMs)) return true
  return nowMs - lastSeenMs > SUPERVISOR_HELD_PRESENCE_TTL_MS
}

const READ_ONLY_COMMAND_NAMES = new Set(["invite", "stop", "status"])

export function commandRequiresWritableAuthority(name: string): boolean {
  return !READ_ONLY_COMMAND_NAMES.has(name.toLowerCase())
}

export type ResolvedCommand =
  | { info: CommandInfo; executionKind: "server" }
  | { info: CommandInfo; executionKind: "client-action" }
  | { info: CommandInfo; executionKind: "bot-runtime"; runtime: RuntimeCommandTarget }

export interface RuntimeCommandTarget {
  botId: string
  runtimeKind: BotRuntimeKind
  rootStreamId: string
  activeStreamId: string
  responseStreamId: string
  session: { instanceId: string; runtimeSessionId: string } | null
  supportsMentionable: boolean
  advertisedCommandNames: ReadonlySet<string>
  advertisedThinkingLevels: readonly string[]
  advertisedModelSuggestions: readonly CommandArgumentSuggestion[]
  advertisedSpawnRuntimes: readonly CommandArgumentSuggestion[]
  advertisedSpawnDefault: string | null
}

type AdvertisedSessionCommands = Pick<
  RuntimeCommandTarget,
  | "advertisedCommandNames"
  | "advertisedThinkingLevels"
  | "advertisedModelSuggestions"
  | "advertisedSpawnRuntimes"
  | "advertisedSpawnDefault"
>

export class CommandAvailabilityService {
  constructor(private readonly deps: { pool: Pool; commandRegistry: CommandRegistry }) {}

  listWorkspaceCommands(): CommandInfo[] {
    return listWorkspaceCommandInfos(this.deps.commandRegistry)
  }

  async listStreamCommands(params: { workspaceId: string; userId: string; streamId: string }): Promise<CommandInfo[]> {
    const resolved = await this.resolveStreamCommands(params)
    return resolved.map((command) => command.info)
  }

  async resolveCommand(params: {
    workspaceId: string
    userId: string
    streamId: string
    name: string
  }): Promise<ResolvedCommand | null> {
    return withClient(this.deps.pool, (db) => this.resolveCommandInTransaction(db, params))
  }

  async resolveCommandInTransaction(
    db: Querier,
    params: { workspaceId: string; userId: string; streamId: string; name: string },
    options?: { includeReadOnlyWorkCommands?: boolean }
  ): Promise<ResolvedCommand | null> {
    const commands = await this.resolveStreamCommandsInTransaction(db, params, options)
    const lower = params.name.toLowerCase()
    return commands.find((command) => command.info.name.toLowerCase() === lower) ?? null
  }

  async resolveCommandForDispatch(params: {
    workspaceId: string
    userId: string
    streamId: string
    name: string
  }): Promise<ResolvedCommand | null> {
    return withClient(this.deps.pool, (db) =>
      this.resolveCommandInTransaction(db, params, { includeReadOnlyWorkCommands: true })
    )
  }

  private async resolveStreamCommands(params: {
    workspaceId: string
    userId: string
    streamId: string
  }): Promise<ResolvedCommand[]> {
    return withClient(this.deps.pool, (db) => this.resolveStreamCommandsInTransaction(db, params))
  }

  private async resolveStreamCommandsInTransaction(
    db: Querier,
    params: { workspaceId: string; userId: string; streamId: string },
    options?: { includeReadOnlyWorkCommands?: boolean }
  ): Promise<ResolvedCommand[]> {
    const stream = await checkStreamAccess(db, params.streamId, params.workspaceId, params.userId)
    if (!stream) return []
    const projected = await projectStreamForUser(db, {
      workspaceId: params.workspaceId,
      stream,
      userId: params.userId,
    })
    if (!projected) return []
    const asideHost = canHostAside(projected)
    if (stream.originWorkspaceId) {
      return listClientActionCommandInfos()
        .filter((info) => isClientActionAvailableInStream(info, stream, { asideHost }))
        .map((info) => ({ info, executionKind: CommandKinds.CLIENT_ACTION }))
    }
    const writable = !projected.readOnly

    const commands: ResolvedCommand[] = []

    for (const info of listServerCommandInfos(this.deps.commandRegistry)) {
      if (
        (options?.includeReadOnlyWorkCommands || writable || !commandRequiresWritableAuthority(info.name)) &&
        (await isServerCommandAvailableInStream(info.name, stream, db))
      ) {
        commands.push({ info, executionKind: CommandKinds.SERVER })
      }
    }

    for (const info of listClientActionCommandInfos()) {
      if (isClientActionAvailableInStream(info, stream, { asideHost })) {
        commands.push({ info, executionKind: CommandKinds.CLIENT_ACTION })
      }
    }

    const runtimeTarget = await resolveRuntimeCommandTarget(db, {
      workspaceId: params.workspaceId,
      userId: params.userId,
      stream,
    })
    if (runtimeTarget) {
      for (const info of listAdvertisedSessionCommandInfos(runtimeTarget)) {
        if (!options?.includeReadOnlyWorkCommands && !writable && commandRequiresWritableAuthority(info.name)) continue
        commands.push({ info, executionKind: CommandKinds.BOT_RUNTIME, runtime: runtimeTarget })
      }
    }

    return dedupeCommands(commands)
  }
}

async function isServerCommandAvailableInStream(name: string, stream: Stream, db: Querier): Promise<boolean> {
  if (name === REPLIES_COMMAND) return isRepliesAvailableInStream(db, stream)
  if (name === THREAD_COMMAND) return stream.e2eEnabled !== true && isRepliesAvailableInStream(db, stream)
  if (name !== "invite") return true
  if (stream.type === StreamTypes.CHANNEL) return true
  if (stream.type !== StreamTypes.THREAD || !stream.rootStreamId) return false
  const root = await StreamRepository.findById(db, stream.workspaceId, stream.rootStreamId)
  return root?.type === StreamTypes.CHANNEL
}

export function isClientActionAvailableInStream(
  info: CommandInfo,
  stream: Stream,
  options?: { asideHost?: boolean }
): boolean {
  if (info.clientActionId === ASIDE_COMMAND) {
    return isAsideHostType(stream.type) && stream.e2eEnabled !== true && options?.asideHost !== false
  }
  return true
}

async function resolveRuntimeCommandTarget(
  db: Querier,
  params: { workspaceId: string; userId: string; stream: Stream }
): Promise<RuntimeCommandTarget | null> {
  const { workspaceId, stream } = params
  const rootStreamId = stream.rootStreamId ?? stream.id
  const rootStream =
    rootStreamId === stream.id ? stream : await StreamRepository.findById(db, workspaceId, rootStreamId)

  if (!rootStream || rootStream.workspaceId !== workspaceId) return null
  if (rootStream.type !== StreamTypes.SCRATCHPAD) return null

  const routeTarget = await resolveLinkedRuntimeRouteTarget(db, {
    workspaceId,
    rootStreamId: rootStream.id,
    activeStreamId: stream.id,
  })
  if (!routeTarget) return null

  const bot = await BotRepository.findById(db, workspaceId, routeTarget.botId)
  if (!bot || bot.archivedAt) return null
  if (!botHasCapability(bot, BotInvocationCapabilities.ACTIVE_SCRATCHPAD)) return null

  const target = (
    runtimeKind: BotRuntimeKind,
    session: RuntimeCommandTarget["session"],
    advertised: AdvertisedSessionCommands
  ): RuntimeCommandTarget | null =>
    advertised.advertisedCommandNames.size === 0
      ? null
      : {
          botId: bot.id,
          runtimeKind,
          rootStreamId: rootStream.id,
          activeStreamId: stream.id,
          responseStreamId: stream.id,
          session,
          supportsMentionable:
            botHasCapability(bot, BotInvocationCapabilities.MENTIONABLE) &&
            (bot.type === BotTypes.SHARED || bot.ownerUserId === params.userId),
          ...advertised,
        }

  const link = routeTarget.link
  if (!link) {
    if (params.userId !== rootStream.createdBy) return null
    const agent = await findStartableAgentForUnlinkedRoot(db, {
      workspaceId,
      rootStreamId: rootStream.id,
      botId: bot.id,
    })
    return agent ? target(agent.starter.runtimeKind, null, advertisedByStarter(agent.starter)) : null
  }

  const session = { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId }
  const presence = await BotRuntimeInstanceRepository.findByInstance(db, {
    workspaceId,
    botId: bot.id,
    instanceId: link.instanceId,
  })
  const untilSessionAdvertises = async () => {
    const starter = await findFreshLinkStarter(db, link)
    if (!starter || resolveRuntimeKindConfig(starter.runtimeKind).sessionLinking === "none") return null
    return target(starter.runtimeKind, session, advertisedByStarter(starter))
  }
  if (!presence) return untilSessionAdvertises()
  if (resolveRuntimeKindConfig(presence.runtimeKind).sessionLinking === "none") return null

  const runtimeSessionId =
    typeof presence.capabilities.runtimeSessionId === "string" ? presence.capabilities.runtimeSessionId : null
  if (runtimeSessionId !== link.runtimeSessionId) return null

  const advertised = advertisedBy(presence, resolveAdvertisedSessionControlCommandNames(presence))
  if (advertised.advertisedCommandNames.size === 0) return untilSessionAdvertises()

  const live =
    (presence.status === BotRuntimeStatuses.AVAILABLE || presence.status === BotRuntimeStatuses.BUSY) &&
    !supervisorHeldPresenceExpired(presence)
  if (!live && !(await linkStarterIsFresh(db, link))) return null

  return target(presence.runtimeKind, session, advertised)
}

function advertisedBy(presence: BotRuntimeInstance, commandNames: ReadonlySet<string>): AdvertisedSessionCommands {
  return {
    advertisedCommandNames: commandNames,
    advertisedThinkingLevels: toStrings(presence.capabilities.thinkingLevels),
    advertisedModelSuggestions: toSuggestions(presence.capabilities.modelSuggestions),
    advertisedSpawnRuntimes: resolveAdvertisedSpawnRuntimes(presence),
    advertisedSpawnDefault:
      typeof presence.capabilities.spawnDefaultRuntime === "string" ? presence.capabilities.spawnDefaultRuntime : null,
  }
}

function advertisedByStarter(starter: BotRuntimeInstance): AdvertisedSessionCommands {
  return advertisedBy(starter, knownSessionControlCommandNames(starter.capabilities.sessionControlCommands))
}

export function listStarterCommandInfos(starter: BotRuntimeInstance): CommandInfo[] {
  return listAdvertisedSessionCommandInfos(advertisedByStarter(starter))
}

function listAdvertisedSessionCommandInfos(advertised: AdvertisedSessionCommands): CommandInfo[] {
  return listSessionControlCommandInfos()
    .filter((info) => advertised.advertisedCommandNames.has(info.name.toLowerCase()))
    .map((info) => applyAdvertisedSuggestions(info, advertised))
}

function toStrings(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : []
}

export function toSuggestions(raw: unknown): CommandArgumentSuggestion[] {
  if (!Array.isArray(raw)) return []
  return raw.map(toSuggestion).filter((one): one is CommandArgumentSuggestion => one !== null)
}

function toSuggestion(entry: unknown): CommandArgumentSuggestion | null {
  if (!entry || typeof entry !== "object") return null
  const candidate = entry as Record<string, unknown>
  if (typeof candidate.value !== "string") return null
  const suggestion: CommandArgumentSuggestion = { value: candidate.value }
  if (typeof candidate.label === "string") suggestion.label = candidate.label
  if (typeof candidate.description === "string") suggestion.description = candidate.description
  if (typeof candidate.provider === "string") suggestion.provider = candidate.provider
  return suggestion
}

function resolveAdvertisedSpawnRuntimes(presence: BotRuntimeInstance): readonly CommandArgumentSuggestion[] {
  const raw = presence.capabilities.spawnRuntimes
  if (!Array.isArray(raw)) return []
  const result: CommandArgumentSuggestion[] = []
  for (const entry of raw) {
    const suggestion = toSuggestion(entry)
    if (!suggestion) continue
    const args = spawnOverrideArgs(entry as Record<string, unknown>)
    result.push(args.length > 0 ? { ...suggestion, args } : suggestion)
  }
  return result
}

function spawnOverrideArgs(candidate: Record<string, unknown>): CommandArgumentInfo[] {
  const args: CommandArgumentInfo[] = []
  const models = toSuggestions(candidate.models)
  if (models.length > 0) args.push({ name: SPAWN_MODEL_ARG, suggestions: models })
  const levels = toStrings(candidate.thinkingLevels)
  if (levels.length > 0) args.push({ name: SPAWN_THINKING_ARG, suggestions: levels.map((value) => ({ value })) })
  return args
}

function applyAdvertisedSuggestions(info: CommandInfo, target: AdvertisedSessionCommands): CommandInfo {
  if (info.name === "thinking" && target.advertisedThinkingLevels.length > 0) {
    return withArgSuggestions(
      info,
      "level",
      target.advertisedThinkingLevels.map((value) => ({ value }))
    )
  }
  if (info.name === "model" && target.advertisedModelSuggestions.length > 0) {
    return withArgSuggestions(info, "model", target.advertisedModelSuggestions)
  }
  if (info.name === "spawn" && target.advertisedSpawnRuntimes.length > 0) {
    const withRuntimes = withArgSuggestions(info, "runtime", target.advertisedSpawnRuntimes)
    const fallback = target.advertisedSpawnRuntimes.find((one) => one.value === target.advertisedSpawnDefault)
    return (fallback?.args ?? []).reduce(
      (carried, arg) => withArgSuggestions(carried, arg.name, arg.suggestions ?? []),
      withRuntimes
    )
  }
  return info
}

function withArgSuggestions(
  info: CommandInfo,
  argName: string,
  suggestions: readonly CommandArgumentSuggestion[]
): CommandInfo {
  if (!info.args) return info
  return {
    ...info,
    args: info.args.map((arg) => (arg.name === argName ? { ...arg, suggestions: [...suggestions] } : arg)),
  }
}

export function resolveAdvertisedSessionControlCommandNames(presence: BotRuntimeInstance): ReadonlySet<string> {
  if (presence.capabilities.supportsSessionControlCommands !== true) return new Set()
  return knownSessionControlCommandNames(presence.capabilities.sessionControlCommands)
}

function knownSessionControlCommandNames(advertised: unknown): ReadonlySet<string> {
  if (!Array.isArray(advertised)) return new Set()
  const advertisedLower = new Set(
    advertised.filter((value): value is string => typeof value === "string").map((value) => value.toLowerCase())
  )
  return new Set(SESSION_CONTROL_COMMAND_NAMES.filter((name) => advertisedLower.has(name.toLowerCase())))
}

function dedupeCommands(commands: ResolvedCommand[]): ResolvedCommand[] {
  const byName = new Map<string, ResolvedCommand>()
  for (const command of commands) {
    byName.set(command.info.name.toLowerCase(), command)
  }
  return Array.from(byName.values())
}
