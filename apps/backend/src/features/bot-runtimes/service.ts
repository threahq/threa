import type { Pool, PoolClient } from "pg"
import { isMessageId, threadOpeningId } from "@threahq/record"
import type { Querier } from "../../db"
import {
  AuthorTypes,
  BotInvocationCapabilities,
  BotInvocationTriggers,
  BotRuntimeStatuses,
  UNROUTED_BOT_INVOCATION_TRIGGERS,
  LabelActorTypes,
  LabelableResourceTypes,
  CompanionModes,
  E2eKeyWrapRecipientKinds,
  MemoryModes,
  ScratchpadAgentErrorCodes,
  StreamTypes,
  botHasCapability,
  type E2eKeyWrapRecipientKind,
  type MemoryMode,
  AgentSessionStatuses,
} from "@threahq/types"
import type {
  BotInvocationCapability,
  BotInvocationTrigger,
  BotRuntimeKind,
  BotRuntimeManifest,
  BotRuntimePresenceSummary,
  BotRuntimeStatus,
  BotSessionStarter,
  BotTrait,
} from "@threahq/types"
import { advisoryXactLock, withTransaction } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { endSessionLinksForStreams } from "./session-archive"
import { BotRepository, type Bot } from "../public-api"
import {
  botInvocationId,
  botRuntimeInstanceId,
  botRuntimeSessionLinkId,
  eventId,
  startedRuntimeInstanceId,
  startedRuntimeSessionId,
  streamActiveActorId,
} from "../../lib/id"
import { logger } from "../../lib/logger"
import { agentModelSchema } from "../../lib/schemas"
import { HttpError, serializeBigInt } from "@threahq/backend-common"
import {
  BOT_CLAIM_MAX_ATTEMPTS,
  RuntimeAttachmentConflict,
  BotInvocationRepository,
  BotRuntimeInstanceRepository,
  BotRuntimeSessionLinkRepository,
  StreamActiveActorRepository,
  resolveControlTarget,
  type BotInvocation,
  type BotInvocationCancellation,
  type BotRuntimeInstance,
  type BotRuntimeSessionLink,
  type StreamActiveActor,
} from "./repository"
import { RuntimeE2eKeysRepository, type RuntimeE2eKeyRegistration } from "./runtime-e2e-key-repository"
import {
  insertCommandFailedEvent,
  listStarterCommandInfos,
  parseRuntimeCommandInvocationMetadata,
  supervisorHeldPresenceExpired,
  toSuggestions,
} from "../commands"
import type { LabelAssignmentService } from "../labels"
import {
  assertStreamWritable,
  StreamEventRepository,
  NO_AGENT,
  StreamRepository,
  type ActorMutation,
  type CreateScratchpadParams,
  type Stream,
  type StreamAgent,
  type StreamService,
} from "../streams"
import { AgentSessionRepository, failSessionWithLifecycleInTransaction } from "../agents"
import {
  E2E_GRANT_BOOTSTRAP_LIMIT,
  E2eStreamActorsRepository,
  E2eStreamsRepository,
  StreamE2eKeyWrapsRepository,
  emitRewrapSocketNudge,
} from "../e2e-streams"
import { MessageRepository, type InvocationSourceState } from "../messaging"
import { UserRepository } from "../workspaces"
import { parseReactionEvents, planReactionChange, reactionMetadata } from "./reaction-events"
import { findBotLinkCoveringStream } from "./runtime-route-selection"
import { resolveRuntimeKindConfig } from "./runtime-kind-config"
import {
  buildCanonicalInvocationPrompt,
  resolveCanonicalInvocationRoutes,
  type CanonicalInvocationRoute,
} from "./invocation-route-resolver"

interface BotRuntimeServiceDeps {
  pool: Pool
  streamService?: Pick<
    StreamService,
    | "createScratchpadInTransaction"
    | "createOrFindScratchpadInTransaction"
    | "addBotToStreamOn"
    | "inviteActorInTransaction"
    | "createThreadForPrincipalOn"
    | "archiveStreamOn"
    | "unarchiveStreamOn"
  >
  labelAssignmentService?: Pick<LabelAssignmentService, "assignByNameInTransaction" | "inheritInTransaction">
}

type ScratchpadAgentAnswer = { stream: Stream } | ActorMutation

interface MissingLinkNotice {
  botId: string
  streamId: string
  rootStreamId: string
  recipientUserId: string
  contentMarkdown: string
}

class ClaimCandidateFenceLost extends Error {}

export const SUPERVISOR_HELD_CAPABILITY = "supervisorHeld"

const SESSION_STARTER_CAPABILITY = "sessionStarter"

export function isSupervisorHeld(capabilities: Record<string, unknown> | undefined): boolean {
  return capabilities?.[SUPERVISOR_HELD_CAPABILITY] === true
}

export function isSessionStarter(capabilities: Record<string, unknown> | undefined): boolean {
  return capabilities?.[SESSION_STARTER_CAPABILITY] === true
}

export const SESSION_STARTER_CAPABILITIES = {
  [SUPERVISOR_HELD_CAPABILITY]: true,
  [SESSION_STARTER_CAPABILITY]: true,
}

export function isFreshSessionStarter(presence: BotRuntimeInstance | null): presence is BotRuntimeInstance {
  return (
    presence !== null &&
    isSessionStarter(presence.capabilities) &&
    isSupervisorHeld(presence.capabilities) &&
    (presence.status === BotRuntimeStatuses.AVAILABLE || presence.status === BotRuntimeStatuses.BUSY) &&
    !supervisorHeldPresenceExpired(presence)
  )
}

async function findFreshSessionStarter(
  db: Querier,
  params: { workspaceId: string; botId: string }
): Promise<BotRuntimeInstance | null> {
  const starter = await BotRuntimeInstanceRepository.findLatestOnlineWithCapabilities(db, {
    ...params,
    capabilities: SESSION_STARTER_CAPABILITIES,
  })
  return isFreshSessionStarter(starter) ? starter : null
}

function starterInstanceIdOf(link: BotRuntimeSessionLink): string | null {
  return typeof link.metadata.starterInstanceId === "string" ? link.metadata.starterInstanceId : null
}

export async function findFreshLinkStarter(
  db: Querier,
  link: BotRuntimeSessionLink
): Promise<BotRuntimeInstance | null> {
  const starterInstanceId = starterInstanceIdOf(link)
  if (starterInstanceId === null) return null
  const starter = await BotRuntimeInstanceRepository.findByInstance(db, {
    workspaceId: link.workspaceId,
    botId: link.botId,
    instanceId: starterInstanceId,
  })
  return isFreshSessionStarter(starter) ? starter : null
}

export async function linkStarterIsFresh(db: Querier, link: BotRuntimeSessionLink): Promise<boolean> {
  return (await findFreshLinkStarter(db, link)) !== null
}

async function isUnstartedStarterLink(db: Querier, link: BotRuntimeSessionLink): Promise<boolean> {
  if (starterInstanceIdOf(link) === null) return false
  return (await BotRuntimeInstanceRepository.findByInstance(db, link)) === null
}

function starterLinkMetadata(starterInstanceId: string, model: string | null = null) {
  return { starterInstanceId, ...(model !== null && { model }) }
}

const DELETED_SOURCE_SESSION_REPAIR_BATCH_SIZE = 100

function pendingReactionVanished(invocationId: string): Error {
  return new Error(`Pending reaction invocation ${invocationId} changed while its row was locked`)
}

function serializeBotForOutbox(bot: Bot) {
  const common = {
    id: bot.id,
    workspaceId: bot.workspaceId,
    traits: bot.traits,
    slug: bot.slug,
    name: bot.name,
    description: bot.description,
    avatarEmoji: bot.avatarEmoji,
    avatarUrl: bot.avatarUrl,
    archivedAt: bot.archivedAt?.toISOString() ?? null,
    createdAt: bot.createdAt.toISOString(),
    updatedAt: bot.updatedAt.toISOString(),
  }
  if (bot.type === "personal") {
    return { ...common, type: "personal" as const, ownerUserId: bot.ownerUserId, readsAsOwner: bot.readsAsOwner }
  }
  return { ...common, type: "shared" as const, ownerUserId: null, readsAsOwner: false as const }
}

function resolveAdvertisedKeys(params: {
  publicKey?: string | null
  publicKeyId?: string | null
  e2eKeys?: RuntimeE2eKeyRegistration[]
  retainBik?: boolean
}): RuntimeE2eKeyRegistration[] | undefined {
  if (params.e2eKeys) return params.e2eKeys
  if (params.publicKey && params.publicKeyId) return [{ keyId: params.publicKeyId, publicKey: params.publicKey }]
  return params.retainBik ? undefined : []
}

type BriefTarget = { anchorId: string; responseStreamId: string }

async function terminalizeCancelledSessions(
  db: Querier,
  workspaceId: string,
  invocations: BotInvocation[],
  status: "deleted" | "superseded"
): Promise<void> {
  for (const invocation of invocations) {
    const terminal = invocation.status === "cancelled" || (invocation.status === "completed" && status === "deleted")
    if (!terminal) continue
    const updated = await AgentSessionRepository.updateStatus(db, workspaceId, invocation.id, status, {
      error: status === "deleted" ? "Invocation source deleted" : "Invocation route superseded",
      onlyIfStatusIn:
        status === "deleted"
          ? [AgentSessionStatuses.RUNNING, AgentSessionStatuses.COMPLETED]
          : [AgentSessionStatuses.RUNNING],
    })
    if (!updated || status !== "deleted") continue
    const streamEvent = await StreamEventRepository.insert(db, {
      id: eventId(),
      workspaceId,
      streamId: updated.streamId,
      eventType: "agent_session:deleted",
      payload: { sessionId: updated.id, deletedAt: updated.completedAt?.toISOString() ?? new Date().toISOString() },
      actorId: updated.personaId,
      actorType: AuthorTypes.BOT,
    })
    const stream = await StreamRepository.findById(db, workspaceId, updated.streamId)
    await OutboxRepository.insert(db, "agent_session:deleted", {
      workspaceId,
      streamId: updated.streamId,
      rootStreamId: stream?.rootStreamId ?? stream?.id,
      event: serializeBigInt(streamEvent),
    })
  }
}

async function emitAvailabilityHint(db: Querier, invocation: BotInvocation): Promise<void> {
  const command =
    invocation.trigger === BotInvocationTriggers.SESSION_CONTROL
      ? parseRuntimeCommandInvocationMetadata(invocation.metadata)
      : null
  await OutboxRepository.insert(db, "bot_invocation:available", {
    workspaceId: invocation.workspaceId,
    botId: invocation.actorId,
    invocationId: invocation.id,
    requiredCapability: invocation.requiredCapability,
    targetInstanceId: invocation.targetInstanceId,
    targetRuntimeSessionId: invocation.targetRuntimeSessionId,
    sessionControlCommand: command?.name ?? null,
    createdAt: invocation.createdAt.toISOString(),
  })
}

export async function signalTurnsAwaitingKeyGrant(
  db: Querier,
  params: {
    workspaceId: string
    rootStreamId: string
    insertedWraps: { recipientKeyId: string; recipientKind: E2eKeyWrapRecipientKind }[]
  }
): Promise<void> {
  const keyIds = params.insertedWraps
    .filter((wrap) => wrap.recipientKind === E2eKeyWrapRecipientKinds.BOT)
    .map((wrap) => wrap.recipientKeyId)
  if (keyIds.length === 0) return
  const pending = await BotInvocationRepository.listPendingInRootForKeyHolders(db, {
    workspaceId: params.workspaceId,
    rootStreamId: params.rootStreamId,
    keyIds,
  })
  for (const invocation of pending) await emitAvailabilityHint(db, invocation)
}

async function emitCancellationHints(db: Querier, invocations: BotInvocation[]): Promise<void> {
  for (const invocation of invocations) {
    if (invocation.status !== "cancelled" || !invocation.cancellationReason) continue
    await OutboxRepository.insert(db, "bot_invocation:cancelled", {
      workspaceId: invocation.workspaceId,
      botId: invocation.actorId,
      invocationId: invocation.id,
      sourceRevision: invocation.sourceMessageRevision,
      ...resolveControlTarget(invocation),
      reason: invocation.cancellationReason,
    })
  }
}

const SESSION_ENDED_COMMAND_FAILURE = "The session ended before the command ran."
const SESSION_NOT_STARTED_COMMAND_FAILURE = "The session could not start."

async function cancelSessionTurnsInTransaction(
  db: Querier,
  params: {
    workspaceId: string
    botId: string
    runtimeSessionId: string
    exceptInvocationId?: string
    commandFailure?: string
  }
): Promise<BotInvocation[]> {
  const { commandFailure = SESSION_ENDED_COMMAND_FAILURE, ...target } = params
  const cancelled = await BotInvocationRepository.cancelActiveByTargetRuntimeSession(db, target)
  await terminalizeCancelledSessions(db, params.workspaceId, cancelled, "superseded")
  await emitCancellationHints(db, cancelled)
  for (const invocation of cancelled) {
    const command = parseRuntimeCommandInvocationMetadata(invocation.metadata)
    if (!command) continue
    await insertCommandFailedEvent(db, {
      workspaceId: params.workspaceId,
      streamId: invocation.responseStreamId,
      userId: invocation.authorUserId,
      commandId: command.id,
      error: commandFailure,
    })
  }
  return cancelled
}

async function endAgentSessionInTransaction(
  db: Querier,
  params: { workspaceId: string; botId: string; rootStreamId: string }
): Promise<void> {
  const ended = await endSessionLinksForStreams(db, {
    workspaceId: params.workspaceId,
    streamIds: [params.rootStreamId],
    botId: params.botId,
    cause: "agent_changed",
  })
  for (const link of ended) {
    await cancelSessionTurnsInTransaction(db, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeSessionId: link.runtimeSessionId,
    })
  }
}

async function lockOwnedAgentScratchpad(
  db: Querier,
  params: { workspaceId: string; rootStreamId: string; userId: string }
): Promise<Stream> {
  const root = await StreamRepository.findByIdForUpdateBlocking(db, params.workspaceId, params.rootStreamId)
  if (!root) throw new HttpError("Scratchpad not found", { status: 404, code: "NOT_FOUND" })
  if (root.type !== StreamTypes.SCRATCHPAD) {
    throw new HttpError("Only a scratchpad has an agent", { status: 400, code: "AGENT_STREAM_NOT_SCRATCHPAD" })
  }
  if (root.createdBy !== params.userId) {
    throw new HttpError("Only the scratchpad's owner can choose its agent", { status: 403, code: "FORBIDDEN" })
  }
  if (root.archivedAt) throw new HttpError("Scratchpad is archived", { status: 409, code: "SCRATCHPAD_ARCHIVED" })
  return root
}

type PersonalBot = Bot & { type: "personal" }

const AGENT_BOT_REFUSALS = {
  notFound: { message: "Bot not found or archived", status: 404, code: ScratchpadAgentErrorCodes.BOT_NOT_FOUND },
  notPersonal: {
    message: "Only your own bots can be a scratchpad's agent",
    status: 400,
    code: ScratchpadAgentErrorCodes.BOT_NOT_PERSONAL,
  },
  notScratchpadCapable: {
    message: "This bot cannot run a scratchpad",
    status: 400,
    code: ScratchpadAgentErrorCodes.BOT_NOT_SCRATCHPAD_CAPABLE,
  },
} as const

function checkAgentBot(bot: Bot | null, ownerUserId: string): PersonalBot | keyof typeof AGENT_BOT_REFUSALS {
  if (!bot || bot.archivedAt || (bot.type === "personal" && bot.ownerUserId !== ownerUserId)) return "notFound"
  if (bot.type !== "personal") return "notPersonal"
  if (!botHasCapability(bot, "active-scratchpad")) return "notScratchpadCapable"
  return bot
}

export async function assertUsableAgentBot(
  db: Querier,
  params: { workspaceId: string; userId: string; botId: string }
): Promise<PersonalBot> {
  const bot = checkAgentBot(await BotRepository.findById(db, params.workspaceId, params.botId), params.userId)
  if (typeof bot !== "string") return bot
  const { message, status, code } = AGENT_BOT_REFUSALS[bot]
  throw new HttpError(message, { status, code })
}

function serializeSessionStarter(presence: BotRuntimeInstance): BotSessionStarter {
  return {
    botId: presence.botId,
    runtimeKind: presence.runtimeKind,
    lastSeenAt: presence.lastSeenAt.toISOString(),
    modelSuggestions: toSuggestions(presence.capabilities.modelSuggestions).filter(
      (suggestion) => agentModelSchema.safeParse(suggestion.value).success
    ),
    commands: listStarterCommandInfos(presence),
    startModel: capabilityToken(presence.capabilities.startModel),
    startThinkingLevel: capabilityToken(presence.capabilities.startThinkingLevel),
  }
}

function capabilityToken(raw: unknown): string | null {
  const parsed = agentModelSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export async function listSessionStarters(
  db: Querier,
  params: { workspaceId: string; ownerUserId: string }
): Promise<BotSessionStarter[]> {
  const starters = await BotRuntimeInstanceRepository.listLatestOnlineWithCapabilitiesForOwner(db, {
    ...params,
    capabilities: SESSION_STARTER_CAPABILITIES,
  })
  return starters.map(serializeSessionStarter)
}

export async function listSessionOnlyBotIds(
  db: Querier,
  params: { workspaceId: string; botIds: string[] }
): Promise<string[]> {
  const latest = await BotRuntimeInstanceRepository.findLatestForBots(db, params.workspaceId, params.botIds)
  return [...latest.values()]
    .filter(({ runtimeKind }) => resolveRuntimeKindConfig(runtimeKind).sessionLinking === "required")
    .map(({ botId }) => botId)
}

export async function findSessionStarter(
  db: Querier,
  params: { workspaceId: string; botId: string }
): Promise<BotSessionStarter | null> {
  const starter = await BotRuntimeInstanceRepository.findLatestOnlineWithCapabilities(db, {
    ...params,
    capabilities: SESSION_STARTER_CAPABILITIES,
  })
  return starter ? serializeSessionStarter(starter) : null
}

interface StartableAgent {
  bot: PersonalBot
  starter: BotRuntimeInstance
}

async function findStartableAgent(
  db: Querier,
  params: { workspaceId: string; rootStreamId: string; botId: string }
): Promise<StartableAgent | null> {
  const root = await StreamRepository.findById(db, params.workspaceId, params.rootStreamId)
  if (!root) return null
  const bot = checkAgentBot(await BotRepository.findById(db, params.workspaceId, params.botId), root.createdBy)
  if (typeof bot === "string") return null
  const starter = await findFreshSessionStarter(db, { workspaceId: params.workspaceId, botId: bot.id })
  if (!starter || resolveRuntimeKindConfig(starter.runtimeKind).sessionLinking !== "required") return null
  return { bot, starter }
}

export async function findStartableAgentForUnlinkedRoot(
  db: Querier,
  params: { workspaceId: string; rootStreamId: string; botId: string }
): Promise<StartableAgent | null> {
  const agent = await findStartableAgent(db, params)
  if (!agent) return null
  const linkedByConnector = await BotRuntimeSessionLinkRepository.hasConnectorLinkForRoot(db, {
    workspaceId: params.workspaceId,
    botId: agent.bot.id,
    rootStreamId: params.rootStreamId,
  })
  return linkedByConnector ? null : agent
}

type StarterLinkOutcome =
  | { status: "linked"; link: BotRuntimeSessionLink }
  | { status: "already-linked" }
  | { status: "linked-by-connector" }
  | { status: "agent-changed" }

async function linkStarterSessionUnderLock(
  db: Querier,
  params: { workspaceId: string; rootStreamId: string; firstSeen: StartableAgent }
): Promise<StarterLinkOutcome> {
  const { workspaceId, rootStreamId, firstSeen } = params
  await advisoryXactLock(db, "stream_active_actors", workspaceId, rootStreamId)
  const actorUnderLock = await StreamActiveActorRepository.findByRootStream(db, workspaceId, rootStreamId)
  if (actorUnderLock?.actorType !== "bot") return { status: "agent-changed" }
  const agent =
    actorUnderLock.actorId === firstSeen.bot.id
      ? firstSeen
      : await findStartableAgent(db, { workspaceId, rootStreamId, botId: actorUnderLock.actorId })
  if (!agent) return { status: "agent-changed" }
  const linkedByConnector = await BotRuntimeSessionLinkRepository.hasConnectorLinkForRoot(db, {
    workspaceId,
    botId: agent.bot.id,
    rootStreamId,
  })
  if (linkedByConnector) return { status: "linked-by-connector" }
  const link = await BotRuntimeSessionLinkRepository.upsertUnlessActive(db, {
    id: botRuntimeSessionLinkId(),
    workspaceId,
    botId: agent.bot.id,
    runtimeKind: agent.starter.runtimeKind,
    instanceId: startedRuntimeInstanceId(),
    runtimeSessionId: startedRuntimeSessionId(),
    rootStreamId,
    activeStreamId: rootStreamId,
    linkedBy: agent.bot.ownerUserId,
    metadata: starterLinkMetadata(agent.starter.instanceId, actorUnderLock.model),
  })
  if (!link) return { status: "already-linked" }
  logger.info(
    { workspaceId, botId: agent.bot.id, rootStreamId, linkId: link.id },
    "Linked a session for the session starter to start"
  )
  return { status: "linked", link }
}

function agentOf(actor: StreamActiveActor | null): StreamAgent {
  return actor?.actorType === "bot" ? { agentBotId: actor.actorId, agentModel: actor.model } : NO_AGENT
}

async function publishAgentChange(
  db: Querier,
  params: { workspaceId: string; rootStreamId: string; agent: StreamAgent }
): Promise<void> {
  const stream = await StreamRepository.findById(db, params.workspaceId, params.rootStreamId)
  if (!stream) throw new Error(`Stream ${params.rootStreamId} vanished while its agent changed`)
  await OutboxRepository.insert(db, "stream:updated", {
    workspaceId: params.workspaceId,
    streamId: stream.id,
    stream: { ...stream, ...params.agent },
  })
}

export async function clearScratchpadAgentInTransaction(
  db: Querier,
  params: { workspaceId: string; root: Pick<Stream, "id" | "createdBy">; actingUserId: string }
): Promise<void> {
  const { workspaceId, root } = params
  await advisoryXactLock(db, "stream_active_actors", workspaceId, root.id)
  const removed = await StreamActiveActorRepository.delete(db, workspaceId, root.id)
  if (!removed) return
  if (removed.actorType === "bot" && root.createdBy !== params.actingUserId) {
    throw new HttpError("Only the scratchpad's owner can replace its agent", { status: 403, code: "FORBIDDEN" })
  }
  await OutboxRepository.insert(db, "bot:active_actor_changed", {
    workspaceId,
    rootStreamId: root.id,
    previousActorType: removed.actorType,
    previousActorId: removed.actorId,
    newActorType: null,
    newActorId: null,
    affectedBotIds: removed.actorType === "bot" ? [removed.actorId] : [],
  })
  if (removed.actorType === "bot") {
    await publishAgentChange(db, { workspaceId, rootStreamId: root.id, agent: agentOf(null) })
    await endAgentSessionInTransaction(db, { workspaceId, rootStreamId: root.id, botId: removed.actorId })
  }
}

export class BotRuntimeService {
  private readonly pool: Pool
  private readonly streamService?: BotRuntimeServiceDeps["streamService"]
  private readonly labelAssignmentService?: Pick<
    LabelAssignmentService,
    "assignByNameInTransaction" | "inheritInTransaction"
  >

  constructor(deps: BotRuntimeServiceDeps) {
    this.pool = deps.pool
    this.streamService = deps.streamService
    this.labelAssignmentService = deps.labelAssignmentService
  }

  async findLatestPresence(params: { workspaceId: string; botId: string }): Promise<BotRuntimeInstance | null> {
    return BotRuntimeInstanceRepository.findLatestForBot(this.pool, params.workspaceId, params.botId)
  }

  async findPresenceByInstance(params: {
    workspaceId: string
    botId: string
    instanceId: string
  }): Promise<BotRuntimeInstance | null> {
    return BotRuntimeInstanceRepository.findByInstance(this.pool, params)
  }

  async findStreamBotPresences(params: {
    workspaceId: string
    botIds: string[]
    streamId: string
    sessionLinked: boolean
  }): Promise<Map<string, BotRuntimeInstance | null>> {
    const { workspaceId, botIds } = params
    const links = params.sessionLinked
      ? await BotRuntimeSessionLinkRepository.findActiveByBotsAndStream(this.pool, {
          workspaceId,
          botIds,
          activeStreamId: params.streamId,
        })
      : new Map<string, BotRuntimeSessionLink>()
    const latest = await BotRuntimeInstanceRepository.findLatestForBots(
      this.pool,
      workspaceId,
      botIds.filter((botId) => !links.has(botId))
    )
    const presences = new Map<string, BotRuntimeInstance | null>()
    for (const botId of botIds) {
      const link = links.get(botId)
      if (!link) {
        presences.set(botId, latest.get(botId) ?? null)
        continue
      }
      const presence = await BotRuntimeInstanceRepository.findByInstance(this.pool, {
        workspaceId,
        botId,
        instanceId: link.instanceId,
      })
      presences.set(botId, presence?.capabilities.runtimeSessionId === link.runtimeSessionId ? presence : null)
    }
    return presences
  }

  async upsertPresenceFromBotKey(params: {
    workspaceId: string
    botId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    displayName?: string | null
    status: BotRuntimeStatus
    acceptingInvocations: boolean
    capabilities?: Record<string, unknown>
    manifest?: BotRuntimeManifest | null
    statusText?: string | null
    publicKey?: string | null
    publicKeyId?: string | null
    e2eKeys?: RuntimeE2eKeyRegistration[]
    mergeCapabilities?: boolean
    retainBik?: boolean
    retainManifest?: boolean
  }): Promise<BotRuntimeInstance> {
    const retainBik = params.retainBik ?? isSupervisorHeld(params.capabilities)
    const keys = resolveAdvertisedKeys({ ...params, retainBik })
    return withTransaction(this.pool, async (client) => {
      const presence = await BotRuntimeInstanceRepository.upsertPresence(client, {
        id: botRuntimeInstanceId(),
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: params.runtimeKind,
        instanceId: params.instanceId,
        displayName: params.displayName,
        status: params.status,
        acceptingInvocations: params.acceptingInvocations,
        capabilities: params.capabilities ?? {},
        manifest: params.manifest,
        statusText: params.statusText,
        publicKey: params.publicKey,
        publicKeyId: params.publicKeyId,
        mergeCapabilities: params.mergeCapabilities,
        retainBik,
        retainManifest: params.retainManifest,
      })
      if (keys) {
        const newlyHeld = await RuntimeE2eKeysRepository.replaceInstanceKeys(client, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          instanceId: params.instanceId,
          keys,
        })
        await this.nudgeOwnerForUnwrappedKeys(client, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          keyIds: newlyHeld,
        })
      }
      return presence
    })
  }

  private async nudgeOwnerForUnwrappedKeys(
    db: Querier,
    params: { workspaceId: string; botId: string; keyIds: string[] }
  ): Promise<void> {
    if (params.keyIds.length === 0) return
    const streams = await StreamE2eKeyWrapsRepository.listRootsMissingBotWrap(db, params)
    for (const { rootStreamId, ownerUserId } of streams) {
      await emitRewrapSocketNudge(db, { workspaceId: params.workspaceId, rootStreamId, ownerUserId })
    }
  }

  async setActiveActor(params: {
    workspaceId: string
    rootStreamId: string
    actorType: "persona" | "bot"
    actorId: string
    createdBy: string
  }): Promise<StreamActiveActor> {
    return withTransaction(this.pool, (db) => this.setActiveActorInTransaction(db, params))
  }

  async setActiveActorInTransaction(
    db: Querier,
    params: {
      workspaceId: string
      rootStreamId: string
      actorType: "persona" | "bot"
      actorId: string
      model?: string | null
      createdBy: string
    }
  ): Promise<StreamActiveActor> {
    await advisoryXactLock(db, "stream_active_actors", params.workspaceId, params.rootStreamId)
    const existing = await StreamActiveActorRepository.findByRootStream(db, params.workspaceId, params.rootStreamId)
    const previousActorType = existing?.actorType ?? null
    const previousActorId = existing?.actorId ?? null
    const identityChanged = previousActorId !== params.actorId || previousActorType !== params.actorType
    const keptModel = identityChanged ? null : (existing?.model ?? null)
    const upserted = await StreamActiveActorRepository.upsert(db, {
      id: streamActiveActorId(),
      ...params,
      model: params.model === undefined ? keptModel : params.model,
    })

    if (identityChanged) {
      const affectedBotIds: string[] = []
      if (previousActorType === "bot" && previousActorId) affectedBotIds.push(previousActorId)
      if (upserted.actorType === "bot" && upserted.actorId !== previousActorId) affectedBotIds.push(upserted.actorId)

      await OutboxRepository.insert(db, "bot:active_actor_changed", {
        workspaceId: params.workspaceId,
        rootStreamId: params.rootStreamId,
        previousActorType,
        previousActorId,
        newActorType: upserted.actorType,
        newActorId: upserted.actorId,
        affectedBotIds,
      })
    }
    const previousAgent = agentOf(existing)
    const agent = agentOf(upserted)
    if (agent.agentBotId !== previousAgent.agentBotId || agent.agentModel !== previousAgent.agentModel) {
      await publishAgentChange(db, { workspaceId: params.workspaceId, rootStreamId: params.rootStreamId, agent })
    }
    return upserted
  }

  async createAgentScratchpad(
    params: Omit<CreateScratchpadParams, "companionMode" | "memoryMode" | "contextBag"> & {
      agentBotId: string
      agentModel: string | null
    }
  ): Promise<Stream> {
    const { streamService } = this
    if (!streamService) throw new Error("BotRuntimeService missing scratchpad session dependencies")
    if (params.e2e) {
      throw new HttpError("Choose an encrypted scratchpad's agent once it exists", {
        status: 400,
        code: ScratchpadAgentErrorCodes.E2E_UNSUPPORTED,
      })
    }
    const { agentBotId, agentModel, ...create } = params
    return withTransaction(this.pool, async (client) => {
      const { stream, created } = await streamService.createOrFindScratchpadInTransaction(client, {
        ...create,
        companionMode: CompanionModes.OFF,
        memoryMode: MemoryModes.OFF,
      })
      if (!created) return stream
      await this.setScratchpadAgentInTransaction(client, {
        workspaceId: params.workspaceId,
        rootStreamId: stream.id,
        userId: params.createdBy,
        botId: agentBotId,
        model: agentModel,
      })
      return stream
    })
  }

  async setScratchpadAgent(params: {
    workspaceId: string
    rootStreamId: string
    userId: string
    botId: string | null
    model: string | null
  }): Promise<ScratchpadAgentAnswer> {
    const { botId } = params
    return withTransaction(this.pool, async (client) => {
      if (botId) return this.setScratchpadAgentInTransaction(client, { ...params, botId })
      const root = await lockOwnedAgentScratchpad(client, params)
      await clearScratchpadAgentInTransaction(client, {
        workspaceId: params.workspaceId,
        root,
        actingUserId: params.userId,
      })
      const stream = await StreamRepository.findById(client, params.workspaceId, root.id)
      if (!stream) throw new Error(`Scratchpad ${root.id} vanished while locked`)
      return { stream: { ...stream, ...agentOf(null) } }
    })
  }

  private async setScratchpadAgentInTransaction(
    client: Querier,
    params: { workspaceId: string; rootStreamId: string; userId: string; botId: string; model: string | null }
  ): Promise<ScratchpadAgentAnswer> {
    const { streamService } = this
    if (!streamService) throw new Error("BotRuntimeService missing scratchpad session dependencies")
    const { workspaceId, userId } = params
    const root = await lockOwnedAgentScratchpad(client, params)
    const encrypted = await E2eStreamsRepository.isE2eStream(client, workspaceId, root.id)
    const bot = await assertUsableAgentBot(client, { workspaceId, userId, botId: params.botId })

    await advisoryXactLock(client, "stream_active_actors", workspaceId, root.id)
    const previous = await StreamActiveActorRepository.findByRootStream(client, workspaceId, root.id)
    const picked = previous?.actorType !== "bot" || previous.actorId !== bot.id
    if (previous?.actorType === "bot" && picked) {
      await endAgentSessionInTransaction(client, { workspaceId, botId: previous.actorId, rootStreamId: root.id })
    }
    const changes = {
      ...(root.companionMode !== CompanionModes.OFF && { companionMode: CompanionModes.OFF }),
      ...(picked && root.memoryMode !== MemoryModes.OFF && { memoryMode: MemoryModes.OFF }),
    }
    const changed = Object.keys(changes).length > 0
    const updated = changed ? await StreamRepository.update(client, workspaceId, root.id, changes) : root
    if (!updated) throw new Error(`Scratchpad ${root.id} vanished while locked`)
    const actor = await this.setActiveActorInTransaction(client, {
      workspaceId,
      rootStreamId: root.id,
      actorType: "bot",
      actorId: bot.id,
      model: params.model,
      createdBy: userId,
    })
    await streamService.addBotToStreamOn(client, root.id, bot.id, workspaceId, userId, userId)
    if (changed && !picked && actor.model === previous?.model) {
      await OutboxRepository.insert(client, "stream:updated", { workspaceId, streamId: updated.id, stream: updated })
    }
    if (!encrypted) return { stream: { ...updated, ...agentOf(actor) } }
    const { stream, keyRoll } = await streamService.inviteActorInTransaction(client, {
      workspaceId,
      streamId: root.id,
      userId,
      kind: "bot",
      actorId: bot.id,
    })
    return { stream: { ...stream, ...agentOf(actor) }, keyRoll }
  }

  async findActivePiRemoteSession(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId: string
    runtimeKind?: BotRuntimeKind
  }): Promise<BotRuntimeSessionLink | null> {
    return BotRuntimeSessionLinkRepository.findActiveByRuntimeSession(this.pool, params)
  }

  async findActivePiRemoteSessionsForStreams(params: {
    workspaceId: string
    botId: string
    streamIds: string[]
  }): Promise<Map<string, BotRuntimeSessionLink>> {
    return BotRuntimeSessionLinkRepository.findActiveByStreams(this.pool, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      activeStreamIds: params.streamIds,
    })
  }

  async repairBotTraitsInTransaction(
    db: Querier,
    params: { workspaceId: string; botId: string; traits: readonly BotTrait[] }
  ): Promise<void> {
    const updated = await BotRepository.addTraitsIfMissing(db, params.botId, params.workspaceId, params.traits)
    if (!updated) return
    await OutboxRepository.insert(db, "bot:updated", {
      workspaceId: params.workspaceId,
      bot: serializeBotForOutbox(updated),
    })
  }

  async createOrLinkPiRemoteSession(params: {
    workspaceId: string
    botId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    runtimeSessionId: string
    rootStreamId: string
    activeStreamId: string
    linkedBy: string
    metadata?: Record<string, unknown>
  }): Promise<BotRuntimeSessionLink> {
    return withTransaction(this.pool, (client) => this.createOrLinkPiRemoteSessionInTransaction(client, params))
  }

  async createLinkedScratchpadSession(params: {
    workspaceId: string
    botId: string
    ownerUserId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    runtimeSessionId: string
    displayName: string
    localCwd?: string
    memoryMode?: MemoryMode
    labelName?: string
    description?: string
    traits: readonly BotTrait[]
    e2e?: { ownerKeyId: string }
  }): Promise<{ link: BotRuntimeSessionLink; stream: Stream }> {
    const { streamService, labelAssignmentService } = this
    if (!streamService || !labelAssignmentService) {
      throw new Error("BotRuntimeService missing scratchpad session dependencies")
    }

    return withTransaction(this.pool, async (client) => {
      const stream = await streamService.createScratchpadInTransaction(client, {
        workspaceId: params.workspaceId,
        displayName: params.displayName,
        description: params.description,
        descriptionActor: params.description ? { id: params.botId, type: AuthorTypes.BOT } : undefined,
        memoryMode: params.e2e ? MemoryModes.OFF : (params.memoryMode ?? MemoryModes.OFF),
        createdBy: params.ownerUserId,
        ...(params.e2e ? { e2e: { ownerKeyId: params.e2e.ownerKeyId } } : {}),
      })
      if (params.e2e) {
        await E2eStreamActorsRepository.add(client, params.workspaceId, stream.id, "bot", params.botId, null)
        stream.e2eActors = [{ kind: "bot", actorId: params.botId, keyId: null }]
      }
      await streamService.addBotToStreamOn(client, stream.id, params.botId, params.workspaceId, params.ownerUserId)

      if (params.labelName) {
        await labelAssignmentService.assignByNameInTransaction(client, {
          workspaceId: params.workspaceId,
          actor: { type: LabelActorTypes.USER, id: params.ownerUserId },
          name: params.labelName,
          resourceType: LabelableResourceTypes.STREAM,
          resourceId: stream.id,
        })
      }

      await this.repairBotTraitsInTransaction(client, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        traits: params.traits,
      })
      const link = await this.createOrLinkPiRemoteSessionInTransaction(client, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: params.runtimeKind,
        instanceId: params.instanceId,
        runtimeSessionId: params.runtimeSessionId,
        rootStreamId: stream.id,
        activeStreamId: stream.id,
        linkedBy: params.ownerUserId,
        metadata: { displayName: params.displayName, localCwd: params.localCwd ?? null },
      })
      return { link, stream }
    })
  }

  async attachRuntimeSessionToThread(params: {
    workspaceId: string
    botId: string
    ownerUserId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    runtimeSessionId: string
    rootStreamId: string
    anchorId: string
    displayName: string
    localCwd?: string
    traits: readonly BotTrait[]
  }): Promise<{ link: BotRuntimeSessionLink; stream: Stream }> {
    return withTransaction(this.pool, async (client) => {
      await this.assertOwnedLiveScratchpad(client, params)
      if (await E2eStreamsRepository.isE2eStream(client, params.workspaceId, params.rootStreamId)) {
        throw new HttpError("Scratchpad is end-to-end encrypted; attach is unsupported", {
          status: 400,
          code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
        })
      }

      const thread = await this.openBotThreadInTransaction(client, params)

      await this.repairBotTraitsInTransaction(client, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        traits: params.traits,
      })
      const linkParams = {
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: params.runtimeKind,
        instanceId: params.instanceId,
        runtimeSessionId: params.runtimeSessionId,
        rootStreamId: params.rootStreamId,
        activeStreamId: thread.id,
        linkedBy: params.ownerUserId,
        metadata: { displayName: params.displayName, localCwd: params.localCwd ?? null },
      }
      await this.upsertPiRemoteSessionPresenceInTransaction(client, linkParams)
      const link = await BotRuntimeSessionLinkRepository.upsertUnlessActive(client, {
        id: botRuntimeSessionLinkId(),
        ...linkParams,
      })
      if (!link) {
        throw new HttpError("A runtime session is already linked to this thread", {
          status: 409,
          code: "THREAD_SESSION_EXISTS",
        })
      }
      return { link, stream: thread }
    })
  }

  private async assertOwnedLiveScratchpad(
    client: Querier,
    params: { workspaceId: string; rootStreamId: string; ownerUserId: string }
  ): Promise<void> {
    const root = await StreamRepository.findByIdForUpdateBlocking(client, params.workspaceId, params.rootStreamId)
    if (!root) throw new HttpError("Scratchpad not found", { status: 404, code: "NOT_FOUND" })
    if (root.type !== StreamTypes.SCRATCHPAD) {
      throw new HttpError("Root stream must be a scratchpad", { status: 400, code: "ATTACH_ROOT_NOT_SCRATCHPAD" })
    }
    if (root.archivedAt) {
      throw new HttpError("Scratchpad is archived", { status: 409, code: "SCRATCHPAD_ARCHIVED" })
    }
    if (root.createdBy !== params.ownerUserId) {
      throw new HttpError("Scratchpad belongs to another user", { status: 403, code: "FORBIDDEN" })
    }
  }

  private async openBotThreadInTransaction(
    client: PoolClient,
    params: {
      workspaceId: string
      botId: string
      ownerUserId: string
      rootStreamId: string
      anchorId: string
      displayName: string
    }
  ): Promise<Stream> {
    const { streamService, labelAssignmentService } = this
    if (!streamService || !labelAssignmentService) {
      throw new Error("BotRuntimeService missing scratchpad session dependencies")
    }

    await streamService.addBotToStreamOn(
      client,
      params.rootStreamId,
      params.botId,
      params.workspaceId,
      params.ownerUserId
    )

    const found = await streamService.createThreadForPrincipalOn(
      client,
      { kind: "bot", botId: params.botId },
      {
        workspaceId: params.workspaceId,
        parentStreamId: params.rootStreamId,
        parentAnchorId: params.anchorId,
        displayName: params.displayName,
        createdBy: params.botId,
        createdByType: "bot",
      }
    )
    const thread = await this.reopenOwnArchivedThread(client, params.workspaceId, params.botId, found)
    await labelAssignmentService.inheritInTransaction(client, {
      workspaceId: params.workspaceId,
      from: { resourceType: LabelableResourceTypes.STREAM, resourceId: params.rootStreamId },
      to: { resourceType: LabelableResourceTypes.STREAM, resourceId: thread.id },
    })

    const existingLinks = await BotRuntimeSessionLinkRepository.listActiveByStreamForShare(client, {
      workspaceId: params.workspaceId,
      rootStreamId: params.rootStreamId,
      activeStreamId: thread.id,
    })
    if (existingLinks.length > 0) {
      throw new HttpError("A runtime session is already linked to this thread", {
        status: 409,
        code: "THREAD_SESSION_EXISTS",
      })
    }
    return thread
  }

  private async reopenOwnArchivedThread(
    client: Querier,
    workspaceId: string,
    botId: string,
    thread: Stream
  ): Promise<Stream> {
    if (!thread.archivedAt) return thread
    if (thread.createdBy !== botId) {
      throw new HttpError("Thread is archived", { status: 409, code: "THREAD_ARCHIVED" })
    }
    if (!this.streamService) throw new Error("BotRuntimeService missing scratchpad session dependencies")
    const reopened = await this.streamService.unarchiveStreamOn(client, workspaceId, thread.id, { kind: "bot", botId })
    if (!reopened) throw new HttpError("Thread not found", { status: 404, code: "NOT_FOUND" })
    return reopened
  }

  async createOrLinkPiRemoteSessionInTransaction(
    db: Querier,
    params: {
      workspaceId: string
      botId: string
      runtimeKind: BotRuntimeKind
      instanceId: string
      runtimeSessionId: string
      rootStreamId: string
      activeStreamId: string
      linkedBy: string
      metadata?: Record<string, unknown>
    }
  ): Promise<BotRuntimeSessionLink> {
    await this.upsertPiRemoteSessionPresenceInTransaction(db, params)
    if (params.activeStreamId === params.rootStreamId) {
      await advisoryXactLock(db, "stream_active_actors", params.workspaceId, params.rootStreamId)
      const previous = await StreamActiveActorRepository.findByRootStream(db, params.workspaceId, params.rootStreamId)
      const replaced =
        previous?.actorType === "bot" && previous.actorId !== params.botId
          ? await BotRuntimeSessionLinkRepository.findActiveByStream(db, {
              workspaceId: params.workspaceId,
              botId: previous.actorId,
              rootStreamId: params.rootStreamId,
              activeStreamId: params.rootStreamId,
            })
          : null
      if (replaced && (await isUnstartedStarterLink(db, replaced))) {
        await endAgentSessionInTransaction(db, {
          workspaceId: params.workspaceId,
          botId: replaced.botId,
          rootStreamId: params.rootStreamId,
        })
      }
      await this.setActiveActorInTransaction(db, {
        workspaceId: params.workspaceId,
        rootStreamId: params.rootStreamId,
        actorType: "bot",
        actorId: params.botId,
        createdBy: params.linkedBy,
      })
    }
    const link = await BotRuntimeSessionLinkRepository.upsert(db, {
      id: botRuntimeSessionLinkId(),
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeKind: params.runtimeKind,
      instanceId: params.instanceId,
      runtimeSessionId: params.runtimeSessionId,
      rootStreamId: params.rootStreamId,
      activeStreamId: params.activeStreamId,
      linkedBy: params.linkedBy,
      metadata: params.metadata,
    })
    await this.moveSessionToInstanceInTransaction(db, link)
    return link
  }

  private async moveSessionToInstanceInTransaction(db: Querier, link: BotRuntimeSessionLink): Promise<void> {
    const moved = await BotInvocationRepository.retargetSessionInstance(db, {
      workspaceId: link.workspaceId,
      botId: link.botId,
      runtimeSessionId: link.runtimeSessionId,
      instanceId: link.instanceId,
    })
    for (const invocation of moved) {
      if (invocation.status === "pending") await emitAvailabilityHint(db, invocation)
    }
  }

  async rebindPiRemoteSessionInstance(params: {
    workspaceId: string
    botId: string
    linkId: string
    instanceId: string
    runtimeSessionId: string
    newInstanceId: string
  }): Promise<BotRuntimeSessionLink | null> {
    return withTransaction(this.pool, async (db) => {
      const link = await BotRuntimeSessionLinkRepository.rebindInstance(db, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        linkId: params.linkId,
        instanceId: params.instanceId,
        runtimeSessionId: params.runtimeSessionId,
        newInstanceId: params.newInstanceId,
      })
      if (!link) return null
      await this.upsertPiRemoteSessionPresenceInTransaction(db, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: link.runtimeKind,
        instanceId: params.newInstanceId,
        runtimeSessionId: params.runtimeSessionId,
        mergeCapabilities: true,
      })
      await this.moveSessionToInstanceInTransaction(db, link)
      return link
    })
  }

  private async upsertPiRemoteSessionPresenceInTransaction(
    db: Querier,
    params: {
      workspaceId: string
      botId: string
      runtimeKind: BotRuntimeKind
      instanceId: string
      runtimeSessionId: string
      mergeCapabilities?: boolean
    }
  ): Promise<void> {
    await BotRuntimeInstanceRepository.upsertPresence(db, {
      mergeCapabilities: params.mergeCapabilities,
      id: botRuntimeInstanceId(),
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeKind: params.runtimeKind,
      instanceId: params.instanceId,
      status: "available",
      acceptingInvocations: true,
      capabilities: {
        runtimeSessionId: params.runtimeSessionId,
        supportsActiveScratchpad: true,
        supportsPersistentSessions: true,
        ...(params.runtimeKind === "pi-local"
          ? {
              supportsSessionControlCommands: true,
              sessionControlCommands: ["compact", "model", "thinking", "skill", "reload", "shell", "stop", "kick"],
            }
          : {}),
      },
      retainBik: true,
      retainManifest: true,
    })
  }

  async endSessionsForArchivedStream(params: { workspaceId: string; streamIds: readonly string[] }): Promise<number> {
    return withTransaction(
      this.pool,
      async (db) => (await endSessionLinksForStreams(db, { ...params, cause: "stream_archived" })).length
    )
  }

  async restoreSessionsForUnarchivedStream(params: {
    workspaceId: string
    streamIds: readonly string[]
  }): Promise<number> {
    return withTransaction(this.pool, async (db) => {
      const restored = await BotRuntimeSessionLinkRepository.reactivateArchivedByStreams(db, params)
      for (const link of restored) {
        await OutboxRepository.insert(db, "bot:session_restored", {
          workspaceId: params.workspaceId,
          botId: link.botId,
          instanceId: link.instanceId,
          runtimeSessionId: link.runtimeSessionId,
          rootStreamId: link.rootStreamId,
        })
      }
      if (restored.length > 0) {
        logger.info(
          { workspaceId: params.workspaceId, streamIds: params.streamIds, restoredLinks: restored.length },
          "Restored runtime session links for unarchived stream"
        )
      }
      return restored.length
    })
  }

  async reattachArchivedRuntimeSession(params: {
    workspaceId: string
    botId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    runtimeSessionId: string
  }): Promise<{ status: "reattached"; link: BotRuntimeSessionLink } | { status: "archived_stream" | "none" }> {
    return withTransaction(this.pool, async (db) => {
      const link = await BotRuntimeSessionLinkRepository.reactivateArchivedByRuntimeSession(db, params)
      if (!link) {
        const active = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSession(db, params)
        if (active) return { status: "reattached" as const, link: active }
        const archived = await BotRuntimeSessionLinkRepository.findArchivedByRuntimeSession(db, params)
        return { status: archived ? ("archived_stream" as const) : ("none" as const) }
      }
      await this.upsertPiRemoteSessionPresenceInTransaction(db, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        runtimeKind: params.runtimeKind,
        instanceId: params.instanceId,
        runtimeSessionId: params.runtimeSessionId,
      })
      if (link.activeStreamId === link.rootStreamId) {
        await this.setActiveActorInTransaction(db, {
          workspaceId: params.workspaceId,
          rootStreamId: link.rootStreamId,
          actorType: "bot",
          actorId: params.botId,
          createdBy: link.linkedBy,
        })
      }
      logger.info(
        { workspaceId: params.workspaceId, botId: params.botId, rootStreamId: link.rootStreamId, linkId: link.id },
        "Reattached archived runtime session link"
      )
      return { status: "reattached" as const, link }
    })
  }

  async retireArchivedRuntimeSession(params: {
    workspaceId: string
    botId: string
    runtimeKind: BotRuntimeKind
    instanceId: string
    runtimeSessionId: string
  }): Promise<boolean> {
    return withTransaction(this.pool, async (db) => {
      const retired = await BotRuntimeSessionLinkRepository.retireArchivedByRuntimeSession(db, params)
      if (!retired) return false
      logger.info(
        {
          workspaceId: params.workspaceId,
          botId: params.botId,
          rootStreamId: retired.rootStreamId,
          linkId: retired.id,
        },
        "Retired archived runtime session link for replacement"
      )
      return true
    })
  }

  async endRuntimeSession(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId: string
    exceptInvocationId?: string
  }): Promise<BotRuntimeSessionLink | null> {
    return withTransaction(this.pool, (db) => this.endRuntimeSessionInTransaction(db, params))
  }

  private async endRuntimeSessionInTransaction(
    db: Querier,
    params: {
      workspaceId: string
      botId: string
      instanceId: string
      runtimeSessionId: string
      exceptInvocationId?: string
      commandFailure?: string
    }
  ): Promise<BotRuntimeSessionLink | null> {
    const ended = await BotRuntimeSessionLinkRepository.endActiveByRuntimeSession(db, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      instanceId: params.instanceId,
      runtimeSessionId: params.runtimeSessionId,
    })
    if (!ended) return null
    const cancelled = await cancelSessionTurnsInTransaction(db, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      runtimeSessionId: params.runtimeSessionId,
      exceptInvocationId: params.exceptInvocationId,
      commandFailure: params.commandFailure,
    })
    logger.info(
      {
        workspaceId: params.workspaceId,
        botId: params.botId,
        rootStreamId: ended.rootStreamId,
        activeStreamId: ended.activeStreamId,
        linkId: ended.id,
        cancelledInvocations: cancelled.length,
      },
      "Ended runtime session link"
    )
    return ended
  }

  async listStartableSessions(params: {
    workspaceId: string
    botId: string
    starterInstanceId: string
  }): Promise<Array<{ link: BotRuntimeSessionLink; rootDisplayName: string | null; model: string | null }>> {
    const links = await BotRuntimeSessionLinkRepository.listUnstartedRootLinks(this.pool, {
      workspaceId: params.workspaceId,
      botId: params.botId,
      metadata: starterLinkMetadata(params.starterInstanceId),
    })
    return links.map((entry) => ({
      ...entry,
      model: typeof entry.link.metadata.model === "string" ? entry.link.metadata.model : null,
    }))
  }

  async endUnstartedSession(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId: string
  }): Promise<{ link: BotRuntimeSessionLink; botName: string; rootOwnerId: string }> {
    return withTransaction(this.pool, async (db) => {
      const bot = await BotRepository.findById(db, params.workspaceId, params.botId)
      if (!bot || bot.archivedAt) throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      const notFound = () => new HttpError("No session waiting to be started", { status: 404, code: "NOT_FOUND" })
      const link = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSession(db, params)
      if (typeof link?.metadata.starterInstanceId !== "string") throw notFound()
      if (await BotRuntimeInstanceRepository.findByInstance(db, params)) {
        throw new HttpError("The runtime session has already started", {
          status: 409,
          code: "RUNTIME_SESSION_STARTED",
        })
      }
      const ended = await this.endRuntimeSessionInTransaction(db, {
        ...params,
        commandFailure: SESSION_NOT_STARTED_COMMAND_FAILURE,
      })
      if (!ended) throw notFound()
      const root = await StreamRepository.findById(db, params.workspaceId, ended.rootStreamId)
      if (!root) throw new Error(`Scratchpad ${ended.rootStreamId} vanished while its session link ended`)
      return { link: ended, botName: bot.name, rootOwnerId: root.createdBy }
    })
  }

  async archiveOwnCommandThread(
    db: Querier,
    params: { workspaceId: string; botId: string; streamId: string }
  ): Promise<string | null> {
    const thread = await StreamRepository.findById(db, params.workspaceId, params.streamId)
    if (!thread || thread.type !== StreamTypes.THREAD || thread.createdBy !== params.botId || thread.archivedAt) {
      return null
    }
    if (!this.streamService) throw new Error("BotRuntimeService missing scratchpad session dependencies")
    await this.streamService.archiveStreamOn(db, params.workspaceId, thread.id, {
      kind: "bot",
      botId: params.botId,
    })
    return thread.id
  }

  async briefRuntimeSession(params: {
    workspaceId: string
    botId: string
    ownerUserId: string
    instanceId: string
    runtimeSessionId: string
    contentMarkdown: string
    thread?: { anchorId: string; displayName: string }
  }): Promise<{ invocation: BotInvocation } | null> {
    return withTransaction(this.pool, async (db) => {
      const link = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSessionForShare(db, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        instanceId: params.instanceId,
        runtimeSessionId: params.runtimeSessionId,
      })
      if (!link) return null
      if (await E2eStreamsRepository.isE2eStream(db, params.workspaceId, link.rootStreamId)) {
        throw new HttpError("Stream is end-to-end encrypted; use the sealed-messages endpoint", {
          status: 400,
          code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED",
        })
      }
      const { anchorId, responseStreamId } = params.thread
        ? await this.openBriefThreadInTransaction(db, { ...params, thread: params.thread }, link)
        : await this.linkedBriefTargetInTransaction(db, params.workspaceId, link)
      const { invocation, wasNewlyInserted } = await this.createInvocationInTransaction(db, {
        workspaceId: params.workspaceId,
        rootStreamId: link.rootStreamId,
        activeStreamId: link.rootStreamId,
        sourceMessageId: anchorId,
        responseStreamId,
        actorId: params.botId,
        trigger: BotInvocationTriggers.BRIEF,
        requiredCapability: BotInvocationCapabilities.ACTIVE_SCRATCHPAD,
        promptMarkdown: params.contentMarkdown,
        authorUserId: params.ownerUserId,
        targetInstanceId: link.instanceId,
        targetRuntimeSessionId: link.runtimeSessionId,
      })
      if (!wasNewlyInserted && invocation.promptMarkdown !== params.contentMarkdown) {
        throw new HttpError("An invocation for this thread's anchor is already in flight", {
          status: 409,
          code: "BRIEF_SOURCE_ALREADY_INVOKED",
        })
      }
      return { invocation }
    })
  }

  async recordReactionChange(params: {
    workspaceId: string
    messageId: string
    emoji: string
    reactorId: string
    change: "added" | "removed"
  }): Promise<void> {
    await withTransaction(this.pool, async (db) => {
      const source = await MessageRepository.findInvocationSourceStateForShare(db, {
        workspaceId: params.workspaceId,
        messageId: params.messageId,
      })
      if (!source || source.deleted || source.authorType !== AuthorTypes.BOT) return
      const botId = source.authorId
      const target = await this.findReactionTargetInTransaction(db, source, botId)
      if (!target) return

      const history = await BotInvocationRepository.findReactionHistoryForUpdate(db, {
        workspaceId: params.workspaceId,
        sourceMessageId: params.messageId,
        botId,
      })
      const plan = planReactionChange(
        history.delivered.flatMap((invocation) => parseReactionEvents(invocation.metadata)),
        history.pending && { id: history.pending.id, events: parseReactionEvents(history.pending.metadata) },
        { action: params.change, emoji: params.emoji, reactorId: params.reactorId }
      )
      if (plan.kind === "unchanged") return

      if (plan.kind === "cancel") {
        const cancelled = await BotInvocationRepository.cancelPendingReaction(db, {
          workspaceId: params.workspaceId,
          invocationId: plan.invocationId,
          reason: "routing_changed",
        })
        if (!cancelled) throw pendingReactionVanished(plan.invocationId)
        await emitCancellationHints(db, [cancelled])
        return
      }

      const reactor = (await UserRepository.findByIds(db, params.workspaceId, [params.reactorId]))[0]
      const event = {
        action: params.change,
        emoji: params.emoji,
        reactorId: params.reactorId,
        reactorName: reactor?.name ?? null,
      }
      if (plan.kind === "replace") {
        const replaced = await BotInvocationRepository.replacePendingReaction(db, {
          workspaceId: params.workspaceId,
          invocationId: plan.invocationId,
          metadata: reactionMetadata(plan.append ? [...plan.retained, event] : plan.retained),
          rootStreamId: target.rootStreamId,
          activeStreamId: source.streamId,
          responseStreamId: source.streamId,
          targetInstanceId: target.link.instanceId,
          targetRuntimeSessionId: target.link.runtimeSessionId,
        })
        if (!replaced) throw pendingReactionVanished(plan.invocationId)
        return
      }
      const invocation = await BotInvocationRepository.insertPendingReaction(db, {
        id: botInvocationId(),
        workspaceId: params.workspaceId,
        rootStreamId: target.rootStreamId,
        activeStreamId: source.streamId,
        sourceMessageId: params.messageId,
        responseStreamId: source.streamId,
        actorId: botId,
        promptMarkdown: source.contentMarkdown,
        sourceMessageRevision: source.revision,
        authorUserId: params.reactorId,
        targetInstanceId: target.link.instanceId,
        targetRuntimeSessionId: target.link.runtimeSessionId,
        metadata: reactionMetadata([event]),
      })
      await emitAvailabilityHint(db, invocation)
    })
  }

  private async findReactionTargetInTransaction(
    db: Querier,
    source: InvocationSourceState,
    botId: string
  ): Promise<{ link: BotRuntimeSessionLink; rootStreamId: string } | null> {
    const stream = await StreamRepository.findById(db, source.workspaceId, source.streamId)
    if (!stream) return null
    const rootStreamId = stream.rootStreamId ?? stream.id
    const link = await findBotLinkCoveringStream(db, {
      workspaceId: source.workspaceId,
      botId,
      rootStreamId,
      activeStreamId: stream.id,
    })
    if (!link) return null
    const instance = await BotRuntimeInstanceRepository.findByInstance(db, {
      workspaceId: source.workspaceId,
      botId,
      instanceId: link.instanceId,
    })
    if (instance?.capabilities.supportsReactions !== true) return null
    try {
      await assertStreamWritable(db, {
        workspaceId: source.workspaceId,
        streamId: source.streamId,
        principal: { kind: "bot", botId },
      })
    } catch (error) {
      const denial = error as { code?: string }
      if (denial.code === "STREAM_READ_ONLY" || denial.code === "STREAM_NOT_FOUND") return null
      throw error
    }
    return { link, rootStreamId }
  }

  private async linkedBriefTargetInTransaction(
    db: Querier,
    workspaceId: string,
    link: BotRuntimeSessionLink
  ): Promise<BriefTarget> {
    const thread = await StreamRepository.findById(db, workspaceId, link.activeStreamId)
    const anchorId = thread ? threadOpeningId(thread) : null
    const anchor = anchorId
      ? await MessageRepository.findInvocationSourceStateForShare(db, { workspaceId, messageId: anchorId })
      : null
    if (!anchorId || !anchor || anchor.deleted) {
      throw new HttpError("Runtime session is not attached to a live message thread", {
        status: 400,
        code: "SESSION_NOT_MESSAGE_ANCHORED",
      })
    }
    return { anchorId, responseStreamId: link.activeStreamId }
  }

  private async openBriefThreadInTransaction(
    db: PoolClient,
    params: {
      workspaceId: string
      botId: string
      ownerUserId: string
      thread: { anchorId: string; displayName: string }
    },
    link: BotRuntimeSessionLink
  ): Promise<BriefTarget> {
    if (link.activeStreamId !== link.rootStreamId) {
      throw new HttpError("A brief can only open a thread for a session linked to the scratchpad itself", {
        status: 400,
        code: "BRIEF_THREAD_REQUIRES_ROOT_LINK",
      })
    }
    const { anchorId, displayName } = params.thread
    await this.assertOwnedLiveScratchpad(db, { ...params, rootStreamId: link.rootStreamId })
    await BotInvocationRepository.lockSource(db, { workspaceId: params.workspaceId, sourceMessageId: anchorId })
    const anchor = isMessageId(anchorId)
      ? await MessageRepository.findByIdForUpdate(db, params.workspaceId, anchorId)
      : null
    if (!anchor || anchor.deletedAt || anchor.streamId !== link.rootStreamId) {
      throw new HttpError("Thread anchor must be a live message in the linked scratchpad", {
        status: 400,
        code: "BRIEF_ANCHOR_INVALID",
      })
    }
    const thread = await this.openBotThreadInTransaction(db, {
      ...params,
      anchorId,
      displayName,
      rootStreamId: link.rootStreamId,
    })
    return { anchorId, responseStreamId: thread.id }
  }

  private async cancelInvocationsForDeletedSourceInTransaction(
    db: PoolClient,
    params: { workspaceId: string; sourceMessageId: string },
    options: { locksHeld?: boolean } = {}
  ): Promise<number> {
    const cancelled = await BotInvocationRepository.cancelActiveBySource(
      db,
      { ...params, reason: "source_deleted" },
      options
    )
    await terminalizeCancelledSessions(
      db,
      params.workspaceId,
      [...cancelled.transitioned, ...cancelled.sessionRepairCandidates],
      "deleted"
    )
    await emitCancellationHints(db, cancelled.transitioned)
    return cancelled.transitioned.length + cancelled.sessionRepairCandidates.length
  }

  async cancelInvocationsForDeletedSource(params: { workspaceId: string; sourceMessageId: string }): Promise<number> {
    return withTransaction(this.pool, (db) => this.cancelInvocationsForDeletedSourceInTransaction(db, params))
  }

  async repairDeletedSourceSession(params: { workspaceId: string; sessionId: string }): Promise<boolean> {
    const source = await BotInvocationRepository.findDeletedSourceForRunningSession(this.pool, params)
    if (!source) return false
    await this.cancelInvocationsForDeletedSource(source)
    return true
  }

  async repairDeletedSourceSessions(): Promise<number> {
    let repairedSources = 0
    for (;;) {
      const sources = await BotInvocationRepository.findDeletedSourcesWithRunningSessions(
        this.pool,
        DELETED_SOURCE_SESSION_REPAIR_BATCH_SIZE
      )
      if (sources.length === 0) return repairedSources
      for (const source of sources) {
        await this.cancelInvocationsForDeletedSource(source)
        repairedSources += 1
      }
    }
  }

  private async insertCanonicalRoute(
    db: PoolClient,
    source: InvocationSourceState,
    sourceMessageId: string,
    route: CanonicalInvocationRoute,
    options: { locksHeld?: boolean } = {}
  ): Promise<void> {
    const { invocation, wasNewlyInserted, didAdvanceSourceRevision, routingDestinationChanged } =
      await BotInvocationRepository.insertIdempotent(
        db,
        {
          id: botInvocationId(),
          workspaceId: source.workspaceId,
          rootStreamId: route.rootStreamId,
          activeStreamId: route.activeStreamId,
          sourceMessageId,
          responseStreamId: route.responseStreamId,
          actorType: "bot",
          actorId: route.actorId,
          trigger: route.trigger,
          requiredCapability: route.requiredCapability,
          promptMarkdown: route.promptMarkdown,
          sourceMessageRevision: source.revision,
          authorUserId: route.authorUserId,
          mentionedActorSlugs: route.mentionedActorSlugs,
          targetInstanceId: route.targetInstanceId,
          targetRuntimeSessionId: route.targetRuntimeSessionId,
          metadata: {},
        },
        options
      )
    if (!wasNewlyInserted) {
      if (routingDestinationChanged && invocation.status === "pending") {
        await emitAvailabilityHint(db, invocation)
        return
      }
      if (!didAdvanceSourceRevision || invocation.status !== "claimed") return
      if (invocation.claimedInputUpdateMode === "live") {
        await OutboxRepository.insert(db, "bot_invocation:input_updated", {
          workspaceId: invocation.workspaceId,
          botId: invocation.actorId,
          invocationId: invocation.id,
          sourceRevision: invocation.sourceMessageRevision,
          ...resolveControlTarget(invocation),
        })
        return
      }
      if (invocation.claimedInputUpdateMode === "restart") {
        const cancelled = await BotInvocationRepository.cancelClaim(db, {
          workspaceId: invocation.workspaceId,
          invocationId: invocation.id,
          reason: "input_restart",
          expectedSourceRevision: invocation.sourceMessageRevision,
          bumpToRevision: invocation.sourceMessageRevision,
        })
        if (!cancelled) return
        await terminalizeCancelledSessions(db, invocation.workspaceId, [cancelled], "superseded")
        await emitCancellationHints(db, [cancelled])
        await this.insertCanonicalRoute(db, source, sourceMessageId, route, { locksHeld: true })
      }
      return
    }
    await emitAvailabilityHint(db, invocation)
  }

  private async createReplyThreads(
    db: Querier,
    workspaceId: string,
    routes: CanonicalInvocationRoute[]
  ): Promise<CanonicalInvocationRoute[]> {
    const results: CanonicalInvocationRoute[] = []
    for (const route of routes) {
      if (!route.replyThreadAnchorId) {
        results.push(route)
        continue
      }
      if (!this.streamService) throw new Error("BotRuntimeService missing thread reply dependencies")
      const thread = await this.streamService.createThreadForPrincipalOn(
        db,
        { kind: "bot", botId: route.actorId },
        {
          workspaceId,
          parentStreamId: route.activeStreamId,
          parentAnchorId: route.replyThreadAnchorId,
          createdBy: route.actorId,
          createdByType: "bot",
        }
      )
      results.push({ ...route, responseStreamId: thread.id, replyThreadAnchorId: null })
    }
    return results
  }

  private async reconcileInvocationSourceInTransaction(
    db: PoolClient,
    params: { workspaceId: string; sourceMessageId: string },
    options: { locksHeld?: boolean; source?: InvocationSourceState | null } = {}
  ): Promise<MissingLinkNotice[]> {
    if (options.source === undefined && !options.locksHeld) await BotInvocationRepository.lockSource(db, params)
    const source =
      options.source === undefined
        ? await MessageRepository.findInvocationSourceStateForShare(db, {
            workspaceId: params.workspaceId,
            messageId: params.sourceMessageId,
          })
        : options.source
    if (!source || source.deleted) {
      await this.cancelInvocationsForDeletedSourceInTransaction(db, params, options)
      return []
    }

    let resolved = await resolveCanonicalInvocationRoutes(db, source)
    if (await this.linkStarterSessionInTransaction(db, source, resolved)) {
      resolved = await resolveCanonicalInvocationRoutes(db, source)
    }
    const routes = await this.createReplyThreads(db, params.workspaceId, resolved)
    const dispatchable = routes.filter((route) => !route.missingLinkNotice)
    const cancelled = await BotInvocationRepository.cancelActiveRoutesNotDesired(
      db,
      {
        ...params,
        sourceMessageRevision: source.revision,
        desiredRoutes: dispatchable.map((route) => ({
          actorId: route.actorId,
          trigger: route.trigger,
          activeStreamId: route.activeStreamId,
          responseStreamId: route.responseStreamId,
          targetInstanceId: route.targetInstanceId,
          targetRuntimeSessionId: route.targetRuntimeSessionId,
        })),
      },
      options
    )
    await terminalizeCancelledSessions(db, params.workspaceId, cancelled, "superseded")
    await emitCancellationHints(db, cancelled)
    const orderedDispatchable = dispatchable.toSorted((left, right) => left.actorId.localeCompare(right.actorId))
    for (const route of orderedDispatchable) {
      await this.insertCanonicalRoute(db, source, params.sourceMessageId, route, options)
    }

    return routes.flatMap((route) =>
      route.missingLinkNotice
        ? [
            {
              botId: route.actorId,
              streamId: source.streamId,
              rootStreamId: route.rootStreamId,
              recipientUserId: route.authorUserId,
              contentMarkdown: route.missingLinkNotice,
            },
          ]
        : []
    )
  }

  private async findMentionOfScratchpadAgent(
    db: Querier,
    workspaceId: string,
    routes: CanonicalInvocationRoute[]
  ): Promise<CanonicalInvocationRoute | undefined> {
    const rootStreamId = routes[0]?.rootStreamId
    if (!rootStreamId) return undefined
    const agent = await StreamActiveActorRepository.findByRootStream(db, workspaceId, rootStreamId)
    return agent?.actorType === "bot" ? routes.find((route) => route.actorId === agent.actorId) : undefined
  }

  private async linkStarterSessionInTransaction(
    db: PoolClient,
    source: InvocationSourceState,
    routes: CanonicalInvocationRoute[]
  ): Promise<boolean> {
    const route =
      routes.find((candidate) => candidate.trigger === BotInvocationTriggers.ACTIVE_SCRATCHPAD) ??
      (await this.findMentionOfScratchpadAgent(db, source.workspaceId, routes))
    if (!route) return false
    const workspaceId = source.workspaceId
    const rootStreamId = route.rootStreamId
    if (route.targetInstanceId !== null && route.targetRuntimeSessionId !== null) {
      await this.followFreshStarterInTransaction(db, {
        workspaceId,
        botId: route.actorId,
        instanceId: route.targetInstanceId,
        runtimeSessionId: route.targetRuntimeSessionId,
      })
      return false
    }
    const firstSeen = await findStartableAgent(db, { workspaceId, rootStreamId, botId: route.actorId })
    if (!firstSeen) return false
    const outcome = await linkStarterSessionUnderLock(db, { workspaceId, rootStreamId, firstSeen })
    return outcome.status !== "linked-by-connector"
  }

  async linkStarterSessionForCommandInTransaction(
    db: Querier,
    params: { workspaceId: string; rootStreamId: string; botId: string }
  ): Promise<BotRuntimeSessionLink | null> {
    const { workspaceId, rootStreamId } = params
    const firstSeen = await findStartableAgent(db, params)
    if (!firstSeen) return null
    const outcome = await linkStarterSessionUnderLock(db, { workspaceId, rootStreamId, firstSeen })
    if (outcome.status === "linked") return outcome.link.botId === params.botId ? outcome.link : null
    if (outcome.status !== "already-linked") return null
    const link = await BotRuntimeSessionLinkRepository.findActiveByStream(db, {
      workspaceId,
      botId: params.botId,
      rootStreamId,
      activeStreamId: rootStreamId,
    })
    return link && starterInstanceIdOf(link) !== null ? link : null
  }

  private async followFreshStarterInTransaction(
    db: PoolClient,
    params: { workspaceId: string; botId: string; instanceId: string; runtimeSessionId: string }
  ): Promise<void> {
    const link = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSession(db, params)
    if (!link || link.activeStreamId !== link.rootStreamId) return
    const fromStarterInstanceId = starterInstanceIdOf(link)
    if (fromStarterInstanceId === null) return
    if (!(await isUnstartedStarterLink(db, link)) || (await linkStarterIsFresh(db, link))) return
    const agent = await findStartableAgent(db, {
      workspaceId: params.workspaceId,
      rootStreamId: link.rootStreamId,
      botId: link.botId,
    })
    if (!agent) return
    await advisoryXactLock(db, "stream_active_actors", params.workspaceId, link.rootStreamId)
    const followed = await BotRuntimeSessionLinkRepository.retargetUnstartedStarter(db, {
      workspaceId: params.workspaceId,
      linkId: link.id,
      runtimeSessionId: link.runtimeSessionId,
      fromStarterInstanceId,
      toStarterInstanceId: agent.starter.instanceId,
      runtimeKind: agent.starter.runtimeKind,
    })
    if (followed) {
      logger.info(
        {
          workspaceId: params.workspaceId,
          botId: link.botId,
          linkId: link.id,
          starterInstanceId: agent.starter.instanceId,
        },
        "Moved an unstarted session to the bot's fresh session starter"
      )
    }
  }

  async reconcileInvocationSource(params: {
    workspaceId: string
    sourceMessageId: string
  }): Promise<MissingLinkNotice[]> {
    return withTransaction(this.pool, (db) => this.reconcileInvocationSourceInTransaction(db, params))
  }

  async createInvocation(params: {
    workspaceId: string
    rootStreamId: string
    activeStreamId: string
    sourceMessageId: string
    responseStreamId: string
    actorId: string
    trigger: BotInvocationTrigger
    requiredCapability: BotInvocationCapability
    promptMarkdown: string
    authorUserId: string
    mentionedActorSlugs?: string[]
    targetInstanceId?: string | null
    targetRuntimeSessionId?: string | null
    metadata?: Record<string, unknown>
  }): Promise<{ invocation: BotInvocation; wasNewlyInserted: boolean }> {
    return withTransaction(this.pool, (db) => this.createInvocationInTransaction(db, params))
  }

  async enqueueMessageInTransaction(
    db: PoolClient,
    params: { workspaceId: string; sourceMessageId: string; botId: string }
  ): Promise<boolean> {
    await BotInvocationRepository.lockSource(db, params)
    const source = await MessageRepository.findInvocationSourceStateForShare(db, {
      workspaceId: params.workspaceId,
      messageId: params.sourceMessageId,
    })
    if (!source || source.deleted) return false
    const route = (await resolveCanonicalInvocationRoutes(db, source)).find(
      (candidate) => candidate.actorId === params.botId && !candidate.missingLinkNotice
    )
    if (!route) return false
    const [routed] = await this.createReplyThreads(db, params.workspaceId, [route])
    await this.insertCanonicalRoute(db, source, params.sourceMessageId, {
      ...routed,
      requiredCapability: BotInvocationCapabilities.QUEUED_MESSAGE,
    })
    return true
  }

  async createInvocationInTransaction(
    db: PoolClient,
    params: {
      workspaceId: string
      rootStreamId: string
      activeStreamId: string
      sourceMessageId: string
      responseStreamId: string
      actorId: string
      trigger: BotInvocationTrigger
      requiredCapability: BotInvocationCapability
      promptMarkdown: string
      authorUserId: string
      mentionedActorSlugs?: string[]
      targetInstanceId?: string | null
      targetRuntimeSessionId?: string | null
      metadata?: Record<string, unknown>
    }
  ): Promise<{ invocation: BotInvocation; wasNewlyInserted: boolean }> {
    if (params.trigger === "runtime-origin") throw new Error("Runtime-origin invocations require adoption")
    await assertStreamWritable(db, {
      workspaceId: params.workspaceId,
      streamId: params.responseStreamId,
      principal: { kind: "bot", botId: params.actorId },
    })
    const source =
      params.trigger === "session-control"
        ? null
        : await MessageRepository.findInvocationSourceStateForShare(db, {
            workspaceId: params.workspaceId,
            messageId: params.sourceMessageId,
          })
    if (
      params.trigger !== "session-control" &&
      (!source || source.deleted || source.streamId !== params.activeStreamId)
    ) {
      throw new Error(`Invocation source is unavailable: ${params.sourceMessageId}`)
    }
    const { invocation, wasNewlyInserted } = await BotInvocationRepository.insertIdempotent(db, {
      id: botInvocationId(),
      workspaceId: params.workspaceId,
      rootStreamId: params.rootStreamId,
      activeStreamId: params.activeStreamId,
      sourceMessageId: params.sourceMessageId,
      responseStreamId: params.responseStreamId,
      actorType: "bot",
      actorId: params.actorId,
      trigger: params.trigger,
      requiredCapability: params.requiredCapability,
      promptMarkdown:
        source && !UNROUTED_BOT_INVOCATION_TRIGGERS.includes(params.trigger)
          ? buildCanonicalInvocationPrompt(source)
          : params.promptMarkdown,
      sourceMessageRevision: source?.revision ?? 0,
      authorUserId: params.authorUserId,
      mentionedActorSlugs: params.mentionedActorSlugs ?? [],
      targetInstanceId: params.targetInstanceId ?? null,
      targetRuntimeSessionId: params.targetRuntimeSessionId ?? null,
      metadata: params.metadata ?? {},
    })
    if (
      invocation.workspaceId !== params.workspaceId ||
      invocation.actorType !== "bot" ||
      invocation.actorId !== params.actorId
    ) {
      throw new Error("Idempotent bot invocation identity mismatch")
    }
    if (wasNewlyInserted) await emitAvailabilityHint(db, invocation)
    return { invocation, wasNewlyInserted }
  }

  async getBootstrapForRuntime(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId?: string | null
    supportedCapabilities: BotInvocationCapability[]
    sinceCursor?: Date | null
  }): Promise<{
    serverGeneratedAt: Date
    available: BotInvocation[]
    ownedClaims: BotInvocation[]
    recentCancellations: BotInvocationCancellation[]
    activeActorByStream: StreamActiveActor[]
    activeSessionLinks: BotRuntimeSessionLink[]
    e2eGrantedStreamIds: string[]
  }> {
    const now = new Date()
    const lookbackFloor = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    const cursor = params.sinceCursor ?? null
    const since = cursor && cursor > lookbackFloor && cursor <= now ? cursor : lookbackFloor
    return withTransaction(
      this.pool,
      async (db) => {
        const bootstrap = await BotInvocationRepository.findBootstrapInvocations(db, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          instanceId: params.instanceId,
          runtimeSessionId: params.runtimeSessionId ?? null,
          supportedCapabilities: params.supportedCapabilities,
          since,
          maxAttempts: BOT_CLAIM_MAX_ATTEMPTS,
        })
        const activeActorByStream = await StreamActiveActorRepository.findActiveForBot(db, {
          workspaceId: params.workspaceId,
          botId: params.botId,
        })
        const activeSessionLinks = await BotRuntimeSessionLinkRepository.findActiveByBotInstance(db, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          instanceId: params.instanceId,
        })
        const e2eGrantedStreamIds = await E2eStreamActorsRepository.listSealedRootsForBot(db, {
          workspaceId: params.workspaceId,
          botId: params.botId,
          limit: E2E_GRANT_BOOTSTRAP_LIMIT,
        })
        return {
          serverGeneratedAt: now,
          available: bootstrap.available,
          ownedClaims: bootstrap.ownedClaims,
          recentCancellations: bootstrap.recentCancellations,
          activeActorByStream,
          activeSessionLinks,
          e2eGrantedStreamIds,
        }
      },
      { isolation: "repeatable read", readOnly: true }
    )
  }

  async startInvocationSessionInTransaction(
    db: Querier,
    invocation: BotInvocation,
    bot: Pick<Bot, "id" | "name">,
    callbackBinding?: { callbackTokenHash: string; replyKeyGeneration: number }
  ) {
    const latestSequence = await StreamEventRepository.getLatestSequence(
      db,
      invocation.workspaceId,
      invocation.responseStreamId
    )
    const session = await AgentSessionRepository.insertRunningOrSkip(db, {
      id: invocation.id,
      workspaceId: invocation.workspaceId,
      streamId: invocation.responseStreamId,
      personaId: bot.id,
      triggerMessageId: invocation.sourceMessageId,
      initialSequence: latestSequence ?? 0n,
      ...callbackBinding,
    })
    if (!session) return null
    const event = await StreamEventRepository.insert(db, {
      id: eventId(),
      workspaceId: invocation.workspaceId,
      streamId: invocation.responseStreamId,
      eventType: "agent_session:started",
      payload: {
        sessionId: session.id,
        personaId: bot.id,
        personaName: bot.name,
        triggerMessageId: invocation.sourceMessageId,
        rerunContext: null,
        startedAt: session.createdAt.toISOString(),
      },
      actorId: bot.id,
      actorType: AuthorTypes.BOT,
    })
    await OutboxRepository.insert(db, "agent_session:started", {
      workspaceId: invocation.workspaceId,
      streamId: invocation.responseStreamId,
      rootStreamId: invocation.rootStreamId,
      event,
    })
    return session
  }

  async adoptRuntimeRun(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId: string
    responseStreamId: string
    externalRunId: string
    attachmentRequestId: string
    claimToken: string
    claimTtlSeconds: number
  }): Promise<BotInvocation> {
    return withTransaction(this.pool, async (db) => {
      await assertStreamWritable(db, {
        workspaceId: params.workspaceId,
        streamId: params.responseStreamId,
        principal: { kind: "bot", botId: params.botId },
      })
      const link = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSessionForShare(db, params)
      const stream = await StreamRepository.findById(db, params.workspaceId, params.responseStreamId)
      if (
        !link ||
        !stream ||
        (stream.id !== link.activeStreamId &&
          (link.activeStreamId !== link.rootStreamId || stream.rootStreamId !== link.rootStreamId))
      )
        throw new HttpError("No active runtime session link for this stream", { status: 404, code: "NOT_FOUND" })
      if (await E2eStreamsRepository.getByStreamId(db, params.workspaceId, link.rootStreamId))
        throw new HttpError("Runtime run adoption is unavailable for encrypted streams", {
          status: 409,
          code: "ENCRYPTED_RUNTIME_ADOPTION_UNSUPPORTED",
        })
      const bot = await BotRepository.findById(db, params.workspaceId, params.botId)
      if (!bot || bot.archivedAt || bot.type !== "personal")
        throw new HttpError("Personal bot required", { status: 403, code: "PERSONAL_BOT_REQUIRED" })
      const invocation = await BotInvocationRepository.adoptRuntimeRun(db, {
        ...params,
        id: botInvocationId(),
        rootStreamId: link.rootStreamId,
        authorUserId: bot.ownerUserId,
      }).catch((error: unknown) => {
        if (error instanceof RuntimeAttachmentConflict)
          throw new HttpError(error.message, { status: 409, code: "RUNTIME_ATTACHMENT_CONFLICT" })
        throw error
      })
      if (invocation.status === "claimed") {
        const started = await this.startInvocationSessionInTransaction(db, invocation, bot)
        const session = started ?? (await AgentSessionRepository.findById(db, params.workspaceId, invocation.id))
        if (!session)
          throw new HttpError("Another session is already running for this bot in the stream", {
            status: 409,
            code: "RUNTIME_ATTACHMENT_SESSION_BUSY",
          })
      } else if (invocation.status === "parked") {
        const session = await AgentSessionRepository.findById(db, params.workspaceId, invocation.id)
        if (session)
          await failSessionWithLifecycleInTransaction(
            db,
            session,
            stream,
            invocation.errorMessage ?? "Claim attempts exhausted without completion"
          )
      }
      return invocation
    })
  }

  async claimNextInvocation(params: {
    workspaceId: string
    botId: string
    instanceId: string
    runtimeSessionId?: string
    runtimeKind: BotRuntimeKind
    claimToken: string
    supportedCapabilities: BotInvocationCapability[]
    claimTtlSeconds: number
    responseStreamId?: string
    excludeResponseStreamIds?: string[]
    invocationId?: string
  }): Promise<BotInvocation | null> {
    const parked = await withTransaction(this.pool, (db) =>
      BotInvocationRepository.parkExhausted(db, {
        workspaceId: params.workspaceId,
        botId: params.botId,
        maxAttempts: BOT_CLAIM_MAX_ATTEMPTS,
      })
    )
    for (const invocation of parked) {
      logger.warn(
        {
          invocationId: invocation.id,
          workspaceId: invocation.workspaceId,
          botId: invocation.actorId,
          attempts: invocation.attempts,
        },
        "Parked bot invocation after exhausting claim attempts"
      )
    }

    try {
      return await withTransaction(this.pool, async (db) => {
        const candidate = await BotInvocationRepository.findNextClaimable(db, {
          ...params,
          maxAttempts: BOT_CLAIM_MAX_ATTEMPTS,
        })
        if (!candidate) return null

        let authorityDenial: { details?: { reason?: string } } | null = null
        try {
          await assertStreamWritable(db, {
            workspaceId: candidate.workspaceId,
            streamId: candidate.responseStreamId,
            principal: { kind: "bot", botId: candidate.actorId },
          })
        } catch (error) {
          const denial = error as { code?: string; details?: { reason?: string } }
          if (denial.code !== "STREAM_READ_ONLY" && denial.code !== "STREAM_NOT_FOUND") throw error
          authorityDenial = denial
        }

        for (;;) {
          const claimed = await BotInvocationRepository.claimOne(db, {
            ...params,
            responseStreamId: candidate.responseStreamId,
            maxAttempts: BOT_CLAIM_MAX_ATTEMPTS,
          })
          if (!claimed) return null
          let pinned = claimed
          if (
            claimed.trigger !== BotInvocationTriggers.SESSION_CONTROL &&
            claimed.trigger !== BotInvocationTriggers.RUNTIME_ORIGIN
          ) {
            const source = await MessageRepository.findInvocationSourceStateForShare(db, {
              workspaceId: claimed.workspaceId,
              messageId: claimed.sourceMessageId,
            })
            const cancelCandidate = async (reason: "source_deleted" | "routing_changed") => {
              const cancelled = await BotInvocationRepository.cancelClaim(db, {
                workspaceId: claimed.workspaceId,
                invocationId: claimed.id,
                instanceId: params.instanceId,
                claimToken: params.claimToken,
                reason,
              })
              if (!cancelled) throw new ClaimCandidateFenceLost()
              await terminalizeCancelledSessions(
                db,
                claimed.workspaceId,
                [cancelled],
                reason === "source_deleted" ? "deleted" : "superseded"
              )
            }
            if (!source || source.deleted) {
              await cancelCandidate(source?.deleted ? "source_deleted" : "routing_changed")
              continue
            }
            const promptMarkdown =
              authorityDenial || UNROUTED_BOT_INVOCATION_TRIGGERS.includes(claimed.trigger)
                ? claimed.promptMarkdown
                : (await resolveCanonicalInvocationRoutes(db, source)).find(
                    (candidate) =>
                      !candidate.missingLinkNotice &&
                      candidate.actorId === claimed.actorId &&
                      candidate.trigger === claimed.trigger &&
                      candidate.activeStreamId === claimed.activeStreamId &&
                      candidate.responseStreamId === claimed.responseStreamId &&
                      candidate.targetInstanceId === claimed.targetInstanceId &&
                      candidate.targetRuntimeSessionId === claimed.targetRuntimeSessionId
                  )?.promptMarkdown
            if (promptMarkdown === undefined) {
              await cancelCandidate("routing_changed")
              continue
            }
            const refreshed = await BotInvocationRepository.pinClaimSource(db, {
              workspaceId: claimed.workspaceId,
              invocationId: claimed.id,
              instanceId: params.instanceId,
              claimToken: params.claimToken,
              revision: source.revision,
              promptMarkdown,
            })
            if (!refreshed) throw new ClaimCandidateFenceLost()
            pinned = refreshed
          }
          if (authorityDenial) {
            await BotInvocationRepository.failClaim(db, {
              workspaceId: pinned.workspaceId,
              botId: pinned.actorId,
              invocationId: pinned.id,
              instanceId: params.instanceId,
              claimToken: params.claimToken,
              errorMessage: `STREAM_READ_ONLY:${authorityDenial.details?.reason ?? "not_a_member"}`,
            })
            return null
          }

          await OutboxRepository.insert(db, "bot_invocation:claimed", {
            workspaceId: pinned.workspaceId,
            botId: pinned.actorId,
            invocationId: pinned.id,
          })
          return pinned
        }
      })
    } catch (error) {
      if (error instanceof ClaimCandidateFenceLost) return null
      throw error
    }
  }

  async findActiveClaim(params: {
    workspaceId: string
    botId: string
    invocationId: string
    instanceId: string
    claimToken: string
  }): Promise<BotInvocation | null> {
    return BotInvocationRepository.findActiveClaim(this.pool, params)
  }

  async findInvocationForCallback(
    db: Querier,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      instanceId?: string
      claimToken: string
    }
  ): Promise<BotInvocation | null> {
    return BotInvocationRepository.findForCallback(db, params)
  }

  private async runtimeOriginStillLinked(db: Querier, claim: BotInvocation): Promise<boolean> {
    if (claim.trigger !== "runtime-origin") return true
    if (!claim.claimedByInstanceId || !claim.claimedRuntimeSessionId) return false
    const link = await BotRuntimeSessionLinkRepository.findActiveByRuntimeSessionForShare(db, {
      workspaceId: claim.workspaceId,
      botId: claim.actorId,
      instanceId: claim.claimedByInstanceId,
      runtimeSessionId: claim.claimedRuntimeSessionId,
    })
    return (
      link !== null &&
      link.rootStreamId === claim.rootStreamId &&
      (link.activeStreamId === claim.activeStreamId || link.activeStreamId === link.rootStreamId)
    )
  }

  async findActiveClaimForUpdate(
    db: PoolClient,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      instanceId?: string
      claimToken: string
    }
  ): Promise<BotInvocation | null> {
    const snapshot = await BotInvocationRepository.findForCallback(db, params)
    if (!snapshot || !(await this.runtimeOriginStillLinked(db, snapshot))) return null
    return BotInvocationRepository.findActiveClaimForUpdate(db, params)
  }

  async findActiveClaimForUpdateByToken(
    db: PoolClient,
    params: { workspaceId: string; botId: string; invocationId: string; claimToken: string }
  ): Promise<BotInvocation | null> {
    return this.findActiveClaimForUpdate(db, params)
  }

  async findCompletedInvocationForReplay(
    db: Querier,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      claimToken: string
      instanceId?: string
    }
  ): Promise<BotInvocation | null> {
    return BotInvocationRepository.findCompletedForReplay(db, params)
  }

  async findActiveSessionLinkForCompletedClaim(
    db: Querier,
    params: { workspaceId: string; botId: string; instanceId: string; runtimeSessionId: string }
  ): Promise<BotRuntimeSessionLink | null> {
    return BotRuntimeSessionLinkRepository.findActiveByRuntimeSessionForShare(db, params)
  }

  async validateClaimSourceForCompletion(
    db: Querier,
    claim: BotInvocation,
    suppliedRevision?: number
  ): Promise<boolean> {
    if (claim.trigger === "session-control" || claim.trigger === "runtime-origin")
      return claim.claimedSourceMessageRevision === 0 && (suppliedRevision == null || suppliedRevision === 0)
    const source = await MessageRepository.findInvocationSourceStateForShare(db, {
      workspaceId: claim.workspaceId,
      messageId: claim.sourceMessageId,
    })
    if (!source || source.deleted || source.streamId !== claim.activeStreamId) return false
    if (suppliedRevision == null) return source.revision === claim.claimedSourceMessageRevision
    if (suppliedRevision === claim.claimedSourceMessageRevision) return source.revision === suppliedRevision
    return (
      claim.claimedInputUpdateMode === "live" &&
      suppliedRevision > (claim.claimedSourceMessageRevision ?? -1) &&
      suppliedRevision === source.revision
    )
  }

  async reconcileStaleCompletionInTransaction(db: PoolClient, claim: BotInvocation): Promise<void> {
    const source =
      claim.trigger === "session-control" || claim.trigger === "runtime-origin"
        ? null
        : await MessageRepository.findInvocationSourceStateForShare(db, {
            workspaceId: claim.workspaceId,
            messageId: claim.sourceMessageId,
          })
    if (claim.claimedByInstanceId == null || claim.claimToken == null || claim.claimedSourceMessageRevision == null)
      return
    const cancelled = await BotInvocationRepository.cancelClaim(db, {
      workspaceId: claim.workspaceId,
      botId: claim.actorId,
      invocationId: claim.id,
      reason: "input_stale",
      instanceId: claim.claimedByInstanceId,
      claimToken: claim.claimToken,
      expectedClaimedRevision: claim.claimedSourceMessageRevision,
      bumpToRevision: source?.revision ?? claim.sourceMessageRevision,
    })
    if (!cancelled) return
    await terminalizeCancelledSessions(db, claim.workspaceId, [cancelled], "superseded")
    await emitCancellationHints(db, [cancelled])
    if (claim.trigger === "session-control" || claim.trigger === "runtime-origin") return
    await this.reconcileInvocationSourceInTransaction(
      db,
      { workspaceId: claim.workspaceId, sourceMessageId: claim.sourceMessageId },
      { locksHeld: true, source }
    )
  }

  async renewInvocationClaimInTransaction(
    db: PoolClient,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      instanceId: string
      claimToken: string
      claimTtlSeconds: number
      knownSourceRevision?: number
      restartRequiredRevision?: number
    }
  ): Promise<BotInvocation | null> {
    const snapshot = await BotInvocationRepository.findClaimControl(db, params, { mode: "snapshot" })
    if (!snapshot || !(await this.runtimeOriginStillLinked(db, snapshot))) return null
    let control = await BotInvocationRepository.findClaimControl(db, params)
    if (!control) return null
    if (control.status === "cancelled") return control
    if (control.trigger !== "session-control" && control.trigger !== "runtime-origin") {
      const source = await MessageRepository.findInvocationSourceStateForShare(db, {
        workspaceId: params.workspaceId,
        messageId: control.sourceMessageId,
      })
      await this.reconcileInvocationSourceInTransaction(
        db,
        { workspaceId: params.workspaceId, sourceMessageId: control.sourceMessageId },
        { source }
      )
    }
    control = await BotInvocationRepository.findClaimControl(db, params, { mode: "row-lock" })
    if (!control || control.status === "cancelled") return control
    if (
      params.knownSourceRevision != null &&
      (params.knownSourceRevision < (control.claimedSourceMessageRevision ?? 0) ||
        params.knownSourceRevision > control.sourceMessageRevision)
    )
      return null
    if (params.restartRequiredRevision != null) {
      if (
        control.claimedInputUpdateMode !== "live" ||
        params.restartRequiredRevision !== control.sourceMessageRevision ||
        params.restartRequiredRevision <= (control.claimedSourceMessageRevision ?? 0) ||
        params.knownSourceRevision !== params.restartRequiredRevision
      )
        return null
      const cancelled = await BotInvocationRepository.cancelClaim(db, {
        workspaceId: params.workspaceId,
        invocationId: params.invocationId,
        reason: "adapter_restart_required",
        instanceId: params.instanceId,
        claimToken: params.claimToken,
        expectedSourceRevision: params.restartRequiredRevision,
        bumpToRevision: params.restartRequiredRevision,
      })
      if (!cancelled) return null
      await terminalizeCancelledSessions(db, params.workspaceId, [cancelled], "superseded")
      await emitCancellationHints(db, [cancelled])
      if (cancelled.trigger !== "session-control" && cancelled.trigger !== "runtime-origin") {
        const source = await MessageRepository.findInvocationSourceStateForShare(db, {
          workspaceId: params.workspaceId,
          messageId: cancelled.sourceMessageId,
        })
        await this.reconcileInvocationSourceInTransaction(
          db,
          { workspaceId: params.workspaceId, sourceMessageId: cancelled.sourceMessageId },
          { locksHeld: true, source }
        )
      }
      return cancelled
    }
    return BotInvocationRepository.renewClaim(db, params)
  }

  async renewInvocationClaim(params: {
    workspaceId: string
    botId: string
    invocationId: string
    instanceId: string
    claimToken: string
    claimTtlSeconds: number
    knownSourceRevision?: number
    restartRequiredRevision?: number
  }): Promise<BotInvocation | null> {
    return withTransaction(this.pool, (db) => this.renewInvocationClaimInTransaction(db, params))
  }

  async cancelOwnedClaimForKeyGrantLossInTransaction(
    db: Querier,
    control: BotInvocation
  ): Promise<BotInvocation | null> {
    if (control.status !== "claimed" || control.claimedByInstanceId == null || control.claimToken == null)
      return control
    const cancelled = await BotInvocationRepository.cancelClaim(db, {
      workspaceId: control.workspaceId,
      invocationId: control.id,
      reason: "key_grant_lost",
      instanceId: control.claimedByInstanceId,
      claimToken: control.claimToken,
      expectedSourceRevision: control.sourceMessageRevision,
      bumpToRevision: control.sourceMessageRevision,
    })
    if (!cancelled) return null
    await terminalizeCancelledSessions(db, control.workspaceId, [cancelled], "superseded")
    await emitCancellationHints(db, [cancelled])
    return cancelled
  }

  async completeInvocation(params: {
    workspaceId: string
    botId: string
    invocationId: string
    instanceId: string
    claimToken: string
    sourceRevision: number
  }): Promise<BotInvocation | null> {
    return withTransaction(this.pool, (db) => this.completeInvocationInTransaction(db, params))
  }

  async completeInvocationInTransaction(
    db: PoolClient,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      instanceId?: string
      claimToken: string
      sourceRevision: number
    }
  ): Promise<BotInvocation | null> {
    const claim = await this.findActiveClaimForUpdate(db, params)
    if (!claim) return null
    return BotInvocationRepository.completeClaim(db, params, { locksHeld: true })
  }

  async failInvocation(params: {
    workspaceId: string
    botId: string
    invocationId: string
    instanceId: string
    claimToken: string
    errorMessage: string
  }): Promise<BotInvocation | null> {
    return withTransaction(this.pool, (db) => this.failInvocationInTransaction(db, params))
  }

  async failInvocationInTransaction(
    db: PoolClient,
    params: {
      workspaceId: string
      botId: string
      invocationId: string
      instanceId?: string
      claimToken: string
      errorMessage: string
    }
  ): Promise<BotInvocation | null> {
    const claim = await this.findActiveClaimForUpdate(db, params)
    if (!claim) return null
    return BotInvocationRepository.failClaim(db, params)
  }

  async requestResync(params: {
    workspaceId: string
    botId?: string | null
    instanceId?: string | null
    reason: string
  }): Promise<void> {
    return withTransaction(this.pool, (db) => this.requestResyncInTransaction(db, params))
  }

  async requestResyncInTransaction(
    db: Querier,
    params: {
      workspaceId: string
      botId?: string | null
      instanceId?: string | null
      reason: string
    }
  ): Promise<void> {
    const botId = params.botId ?? null
    const instanceId = params.instanceId ?? null
    if (instanceId && !botId) {
      throw new Error("requestResync: instanceId requires botId")
    }
    await OutboxRepository.insert(db, "bot:resync", {
      workspaceId: params.workspaceId,
      botId,
      instanceId,
      reason: params.reason,
    })
  }
}

export function serializeBotRuntimePresence(presence: BotRuntimeInstance | null): BotRuntimePresenceSummary | null {
  return presence
    ? {
        botId: presence.botId,
        runtimeKind: presence.runtimeKind,
        instanceId: presence.instanceId,
        displayName: presence.displayName,
        status: presence.status,
        acceptingInvocations: presence.acceptingInvocations,
        statusText: presence.statusText,
        lastSeenAt: presence.lastSeenAt.toISOString(),
        currentModel: capabilityToken(presence.capabilities.currentModel),
        currentThinkingLevel: capabilityToken(presence.capabilities.currentThinkingLevel),
      }
    : null
}
