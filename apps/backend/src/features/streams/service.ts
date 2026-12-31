import { z } from "zod"
import { isMessageId } from "@threahq/record"
import { Pool } from "pg"
import { advisoryXactLock, withClient, withTransaction, type Querier } from "../../db"
import {
  NO_AGENT,
  StreamRepository,
  Stream,
  StreamWithPreview,
  type DmPeer,
  type StreamAgent,
  type UpdateStreamParams,
} from "./repository"
import { StreamMemberRepository, StreamMember } from "./member-repository"
import { StreamDirectoryStatsRepository } from "./directory-stats-repository"
import { ReadStateRepository, type StreamReadState } from "./read-state-repository"
import { getEffectiveReadState, type EffectiveReadState } from "./effective-read-state"
import { StreamEventRepository, type StreamEvent } from "./event-repository"
import { SparseReadRepository } from "./sparse-read-repository"
import { MessageRepository, type Message } from "../messaging"
import { ConversationRepository } from "@threahq/memory"
import { StreamContextRepository, contextSnippet, hostedDocContextRow } from "../stream-context"
import { OutboxRepository } from "../../lib/outbox"
import { streamId, eventId, streamContextItemId } from "../../lib/id"
import { logger } from "../../lib/logger"
import {
  DuplicateSlugError,
  HttpError,
  StreamNotFoundError,
  MessageNotFoundError,
  isUniqueViolation,
} from "../../lib/errors"
import { formatParticipantNames } from "./display-name"
import {
  checkStreamAccess,
  countDocMoveReaders,
  findReadersWithoutAccess,
  listAccessibleStreamIds,
  userReadsDocWithoutGrant,
  usersReadingWithoutMembership,
  type ReaderScope,
} from "./access"
import { findGuestPolicyClosedDmIds, isGuestDmOpenForUsers } from "./guest-dm-policy"
import { resolveInboxClearMode } from "./inbox-clear-mode"
import { releaseInboxHold } from "./inbox-release"
import {
  assertPrincipalMayManageChannel,
  assertStreamWritable,
  assertUserMayManageChannels,
  assertViewerStreamWritable,
  canHostAside,
  createStreamReadOnlyError,
  deriveStreamViewerState,
  lockEffectiveStreams,
  resolveLockedStreamAuthorities,
  type LockedStreamFacts,
  principalActorId,
  type StreamWritePrincipal,
} from "./write-authority"
import { PeoplePurposes, UserRepository } from "../workspaces"
import { BotChannelAccessRepository } from "../api-keys"
import {
  STREAM_TYPE_CAPABILITIES,
  DocErrorCodes,
  StreamTypes,
  isAsideHostType,
  Visibilities,
  CompanionModes,
  MemoryModes,
  THREAD_ANCHORABLE_EVENT_TYPES,
  isChannelLike,
  E2eKeyWrapRecipientKinds,
  type E2eActorKind,
  type StreamType,
  type Visibility,
  type CompanionMode,
  type MemoryMode,
  type NotificationLevel,
  type ThreadSummary,
  type ContextBag,
  E2E_ENCLAVE_ACTOR_ID,
  type E2eKeyRoll,
  type E2eKeyRollRecipient,
  type E2eKeyRollInput,
  type E2eActorRewrapInput,
  type ToolPrivacyPolicy,
  type AsideAnchoredEventPayload,
  type DocCreatedEventPayload,
  type DocMovedEventPayload,
  type DocMovePreviewResponse,
  type JSONContent,
  type AuthorType,
  type DescriptionSetEventPayload,
  type StreamReadFrontier,
  type StreamViewerState,
  type StreamReadFrontierSnapshot,
  TitleSources,
  StreamReadOnlyReasons,
  isOpenVisibility,
  type StreamDirectoryStats,
  type ReferenceAudience,
  STREAM_DISPLAY_NAME_MAX_LENGTH,
  NotificationLevels,
} from "@threahq/types"
import { ContextBagRepository, assertAssignablePersona } from "../agents"
import { draftStreamUniquenessKey } from "../drafts"
import { DocRepository } from "../docs"
import { E2eStreamsRepository, E2eStreamActorsRepository, StreamE2eKeyWrapsRepository } from "../e2e-streams"
import { DynamicNamingStateRepository } from "../dynamic-naming"
import type { E2eStream, StreamE2eKeyWrap } from "../e2e-streams"
import { EnclaveRuntimesRepository, ENCLAVE_RUNTIME_STALENESS_MS } from "../enclave-runtimes"
import {
  BOT_RUNTIME_BIK_STALENESS_MS,
  RuntimeE2eKeysRepository,
  clearScratchpadAgentInTransaction,
  endSessionLinksForStreams,
  signalTurnsAwaitingKeyGrant,
} from "../bot-runtimes"
import { BotRepository, serializeBot } from "../public-api"
import {
  streamTypeSchema,
  streamPurposeSchema,
  visibilitySchema,
  companionModeSchema,
  memoryModeSchema,
} from "../../lib/schemas"
import { isAllowedLevel } from "./notification-config"
import { resolveNotificationLevelsForMember } from "./notification-resolver"
import { StreamPoliciesRepository } from "./policy-repository"
import { normalizeStreamDescription } from "./description"
import { publishThreadUpdated } from "./thread-updated"

const DM_UNIQUENESS_KEY_PREFIX = "dm"

const VISIBILITY_WIDTH: Record<Visibility, number> = {
  [Visibilities.PRIVATE]: 0,
  [Visibilities.PUBLIC]: 1,
  [Visibilities.GUEST_PUBLIC]: 2,
}

export function onboardingStreamUniquenessKey(userId: string): string {
  return `onboarding:meet-ariadne:${userId}`
}

const createScratchpadParamsSchema = z.object({
  workspaceId: z.string(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  createdBy: z.string(),
  companionMode: companionModeSchema.optional(),
  companionPersonaId: z.string().optional(),
  memoryMode: memoryModeSchema.optional(),
  purpose: streamPurposeSchema.optional(),
  draftId: z.string().optional(),
  uniquenessKey: z.string().optional(),
  onboarding: z.literal(true).optional(),
})

export interface E2eCreateParams {
  ownerKeyId: string
}

export interface ActorMutation {
  stream: Stream
  keyRoll: E2eKeyRoll | null
}

export type CreateScratchpadParams = z.infer<typeof createScratchpadParamsSchema> & {
  contextBag?: ContextBag
  e2e?: E2eCreateParams
  allowedToolCategories?: ToolPrivacyPolicy
  descriptionActor?: { id: string; type: AuthorType }
}

const createChannelParamsSchema = z.object({
  workspaceId: z.string(),
  slug: z.string(),
  description: z.string().optional(),
  visibility: visibilitySchema.optional(),
  createdBy: z.string(),
  memberIds: z.array(z.string()).optional(),
})

export type CreateChannelParams = z.infer<typeof createChannelParamsSchema>

export interface MarkUnreadResult {
  membership: StreamMember | null
  readState: StreamReadFrontier
}

export interface MarkAsReadResult {
  membership: StreamMember | null
  readState: StreamReadFrontier | null
  lastReadOrdinal: number | null
  readMessageIds: string[] | null
  inboxHeld: boolean | null
}

const createThreadParamsSchema = z.object({
  workspaceId: z.string(),
  parentStreamId: z.string(),
  parentAnchorId: z.string(),
  createdBy: z.string(),
  createdByType: z.enum(["user", "bot"]).optional(),
  displayName: z.string().trim().min(1).max(STREAM_DISPLAY_NAME_MAX_LENGTH).optional(),
  id: z
    .string()
    .regex(/^stream_[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
})

export type CreateThreadParams = z.infer<typeof createThreadParamsSchema>

const createAsideParamsSchema = z.object({
  workspaceId: z.string(),
  parentStreamId: z.string(),
  parentAnchorId: z.string().optional(),
  conversationId: z.string().optional(),
  displayName: z.string().optional(),
  companionPersonaId: z.string().optional(),
  createdBy: z.string(),
})

export interface CreateDocParams {
  workspaceId: string
  parentStreamId?: string
  visibility?: Visibility
  principal: StreamWritePrincipal
  displayName?: string
}

export interface MoveDocParams {
  workspaceId: string
  docId: string
  fromStreamId?: string | null
  toStreamId: string | null
  visibility?: Visibility
  principal: StreamWritePrincipal
  isWorkspaceAdmin: boolean
}

export type CreateAsideParams = z.infer<typeof createAsideParamsSchema> & {
  contextBag?: ContextBag
  allowedToolCategories?: ToolPrivacyPolicy
}

const createStreamParamsSchema = z.object({
  workspaceId: z.string(),
  type: streamTypeSchema,
  slug: z.string().optional(),
  displayName: z.string().optional(),
  description: z.string().optional(),
  visibility: visibilitySchema.optional(),
  companionMode: companionModeSchema.optional(),
  companionPersonaId: z.string().optional(),
  memoryMode: memoryModeSchema.optional(),
  parentStreamId: z.string().optional(),
  parentAnchorId: z.string().optional(),
  conversationId: z.string().optional(),
  memberIds: z.array(z.string()).optional(),
  createdBy: z.string(),
  draftId: z.string().optional(),
})

export type CreateStreamParams = z.infer<typeof createStreamParamsSchema>

interface FindOrCreateDmParams {
  workspaceId: string
  userOneId: string
  userTwoId: string
}

type MessageTargetInput = { streamId: string } | { dmUserId: string }

const REFERENCE_AUDIENCE_SAMPLE_SIZE = 3

async function assertDmPairAllowed(db: Querier, workspaceId: string, userOneId: string, userTwoId: string) {
  if (userOneId === userTwoId) {
    throw new HttpError("Cannot create a DM with yourself", { status: 400, code: "DM_SELF_NOT_ALLOWED" })
  }
  const users = await UserRepository.findByIds(db, workspaceId, [userOneId, userTwoId], {
    viewer: { kind: "user", userId: userOneId },
    purpose: PeoplePurposes.TARGETABLE,
  })
  const workspaceUserIds = new Set(users.filter((user) => user.workspaceId === workspaceId).map((user) => user.id))
  if (!workspaceUserIds.has(userOneId) || !workspaceUserIds.has(userTwoId)) {
    throw new HttpError("Both users must belong to this workspace", {
      status: 404,
      code: "MEMBER_NOT_FOUND",
    })
  }
  if (!(await isGuestDmOpenForUsers(db, workspaceId, [userOneId, userTwoId]))) {
    throw createStreamReadOnlyError(StreamReadOnlyReasons.GUEST_DM_POLICY)
  }
}

interface ResolveWritableMessageStreamParams {
  workspaceId: string
  userId: string
  target: MessageTargetInput
}

export type MessageWriteTarget = { kind: "local" | "copy"; stream: Stream }

function normalizeDmUserPair(userOneId: string, userTwoId: string): { userAId: string; userBId: string } {
  return userOneId < userTwoId ? { userAId: userOneId, userBId: userTwoId } : { userAId: userTwoId, userBId: userOneId }
}

function buildDmUniquenessKey(userOneId: string, userTwoId: string): string {
  const { userAId, userBId } = normalizeDmUserPair(userOneId, userTwoId)
  return `${DM_UNIQUENESS_KEY_PREFIX}:${userAId}:${userBId}`
}

function threadCompanionFrom(
  root: Pick<Stream, "type" | "companionMode" | "companionPersonaId"> | null
): Pick<Stream, "companionMode" | "companionPersonaId"> {
  if (root?.type === StreamTypes.SCRATCHPAD || root?.type === StreamTypes.ASIDE) {
    return { companionMode: root.companionMode, companionPersonaId: root.companionPersonaId }
  }
  return { companionMode: CompanionModes.OFF, companionPersonaId: null }
}

async function assertCanHostDocs(db: Querier, workspaceId: string, host: Pick<Stream, "id" | "type">): Promise<void> {
  if (!STREAM_TYPE_CAPABILITIES[host.type].hostsDocs) {
    throw new HttpError("Docs cannot live on this stream type", {
      status: 400,
      code: DocErrorCodes.HOST_TYPE_INVALID,
    })
  }
  if (await E2eStreamsRepository.isE2eStream(db, workspaceId, host.id)) {
    throw new HttpError("Docs cannot live under an end-to-end encrypted stream", {
      status: 400,
      code: DocErrorCodes.E2E_HOST_NOT_ALLOWED,
    })
  }
}

const TOP_LEVEL_DOC_DEFAULT_VISIBILITY = Visibilities.PRIVATE

function topLevelDocOwnerId(principal: StreamWritePrincipal): string {
  if (principal.kind !== "user") {
    throw new HttpError("Only a person can own a top-level doc", {
      status: 403,
      code: DocErrorCodes.TOP_LEVEL_REQUIRES_USER,
    })
  }
  return principal.userId
}

function docAlreadyTopLevelError(): HttpError {
  return new HttpError("The doc is already top-level; change its visibility in its settings", {
    status: 400,
    code: "VALIDATION_ERROR",
  })
}

function docVisibilityInheritedError(): HttpError {
  return new HttpError("A doc under another stream takes that stream's visibility", {
    status: 400,
    code: DocErrorCodes.VISIBILITY_INHERITED,
  })
}

function docMoveCycleError(): HttpError {
  return new HttpError("A doc cannot be moved under itself or one of its descendants", {
    status: 400,
    code: DocErrorCodes.MOVE_CYCLE,
  })
}

async function lockLifecycleStreams(
  client: Querier,
  workspaceId: string,
  streamId: string
): Promise<LockedStreamFacts> {
  const [facts] = await lockEffectiveStreams(client, workspaceId, [streamId])
  if (!facts) throw new StreamNotFoundError()
  return facts
}

function assertCanArchive(target: Stream, root: Stream, principal: StreamWritePrincipal): void {
  const actorId = principalActorId(principal)
  if (target.createdBy === actorId || (principal.kind === "user" && root.createdBy === actorId)) return
  throw new HttpError("Only the creator of this stream or of its root can archive or unarchive it", {
    status: 403,
    code: "FORBIDDEN",
  })
}

async function lockPrincipalAccess(
  client: Querier,
  workspaceId: string,
  root: Stream,
  principal: StreamWritePrincipal
): Promise<void> {
  if (principal.kind === "user") return lockActorAccess(client, workspaceId, root, principal.userId)
  const grants = await BotChannelAccessRepository.lockGrants(client, workspaceId, principal.botId, [root.id])
  if (!grants.has(root.id) && !isOpenVisibility(root.visibility)) throw new StreamNotFoundError()
}

async function lockActorAccess(
  client: Querier,
  workspaceId: string,
  root: Stream,
  actorId: string,
  affectedMemberId?: string
): Promise<void> {
  const memberIds = [...new Set([actorId, affectedMemberId].filter((id): id is string => Boolean(id)))].sort()
  const memberships = await StreamMemberRepository.lockMemberPairs(
    client,
    workspaceId,
    memberIds.map((memberId) => ({ streamId: root.id, memberId }))
  )
  if (memberships.has(`${root.id}:${actorId}`)) return
  const readers = await usersReadingWithoutMembership(client, workspaceId, root.visibility, [actorId])
  if (!readers.has(actorId)) throw new StreamNotFoundError()
}

export class StreamService {
  constructor(private pool: Pool) {}

  async getStreamById(workspaceId: string, id: string): Promise<Stream | null> {
    return StreamRepository.findById(this.pool, workspaceId, id)
  }

  async agentAttacher(
    workspaceId: string,
    streamIds: string[]
  ): Promise<<T extends Stream>(stream: T) => T & StreamAgent> {
    const agents = await StreamRepository.findAgents(this.pool, workspaceId, streamIds)
    return (stream) => ({ ...stream, ...(agents.get(stream.id) ?? NO_AGENT) })
  }

  async withAgents<T extends Stream>(workspaceId: string, streams: T[]): Promise<Array<T & StreamAgent>> {
    const withAgent = await this.agentAttacher(
      workspaceId,
      streams.map((stream) => stream.id)
    )
    return streams.map(withAgent)
  }

  async withAgent<T extends Stream>(workspaceId: string, stream: T): Promise<T & StreamAgent> {
    const [withAgent] = await this.withAgents(workspaceId, [stream])
    return withAgent!
  }

  async validateStreamAccess(streamId: string, workspaceId: string, userId: string): Promise<Stream> {
    const stream = await this.checkAccess(streamId, workspaceId, userId)
    if (!stream) throw new StreamNotFoundError()
    return stream
  }

  async assertWritable(streamId: string, workspaceId: string, principal: StreamWritePrincipal): Promise<void> {
    await withTransaction(this.pool, (client) => assertStreamWritable(client, { workspaceId, streamId, principal }))
  }

  async tryAccess(streamId: string, workspaceId: string, userId: string): Promise<Stream | null> {
    return this.checkAccess(streamId, workspaceId, userId)
  }

  private async checkAccess(streamId: string, workspaceId: string, userId: string): Promise<Stream | null> {
    return withClient(this.pool, async (client) => checkStreamAccess(client, streamId, workspaceId, userId))
  }

  async readsDocWithoutGrant(doc: Pick<Stream, "id" | "rootStreamId">, workspaceId: string, userId: string) {
    return withClient(this.pool, (client) => userReadsDocWithoutGrant(client, doc, workspaceId, userId))
  }

  async getScratchpadsByUser(workspaceId: string, userId: string): Promise<Stream[]> {
    return withClient(this.pool, async (client) => {
      const memberships = await StreamMemberRepository.list(client, workspaceId, { memberId: userId })
      const streamIds = memberships.map((m) => m.streamId)

      if (streamIds.length === 0) return []

      const streams = await StreamRepository.list(client, workspaceId, {
        types: [StreamTypes.SCRATCHPAD],
      })
      return streams.filter((s) => streamIds.includes(s.id))
    })
  }

  async getStreamsByWorkspace(workspaceId: string): Promise<Stream[]> {
    return StreamRepository.list(this.pool, workspaceId)
  }

  async list(
    workspaceId: string,
    userId: string,
    filters?: { types?: StreamType[]; archiveStatus?: ("active" | "archived")[] }
  ): Promise<Stream[]> {
    return StreamRepository.list(this.pool, workspaceId, {
      types: filters?.types,
      archiveStatus: filters?.archiveStatus,
      viewerUserId: userId,
    })
  }

  async listWithPreviews(
    workspaceId: string,
    userId: string,
    filters?: { types?: StreamType[]; archiveStatus?: ("active" | "archived")[] }
  ): Promise<StreamWithPreview[]> {
    return StreamRepository.listWithPreviews(this.pool, workspaceId, {
      types: filters?.types,
      archiveStatus: filters?.archiveStatus,
      viewerUserId: userId,
    })
  }

  async listArchivedStreams(workspaceId: string, userId: string): Promise<Stream[]> {
    return StreamRepository.listArchivedStreams(this.pool, workspaceId, userId)
  }

  async findArchivedAncestor(
    workspaceId: string,
    streamId: string
  ): Promise<{ streamId: string; archivedAt: Date } | null> {
    return StreamRepository.findNearestArchivedAncestor(this.pool, workspaceId, streamId)
  }

  async resolveDmDisplayNames<T extends Pick<StreamWithPreview, "id" | "type" | "displayName">>(
    workspaceId: string,
    streams: T[],
    workspaceUsers: { id: string; name: string }[],
    viewingUserId: string
  ): Promise<T[]> {
    const dmStreams = streams.filter((s) => s.type === "dm")
    if (dmStreams.length === 0) return streams

    const dmStreamIds = dmStreams.map((s) => s.id)
    const allDmMembers = await StreamMemberRepository.list(this.pool, workspaceId, { streamIds: dmStreamIds })

    const userNameMap = new Map(workspaceUsers.map((u) => [u.id, u.name]))

    const membersByStream = new Map<string, { id: string; name: string }[]>()
    for (const sm of allDmMembers) {
      const name = userNameMap.get(sm.memberId)
      if (!name) continue
      const list = membersByStream.get(sm.streamId) ?? []
      list.push({ id: sm.memberId, name })
      membersByStream.set(sm.streamId, list)
    }

    const dmNameMap = new Map<string, string>()
    for (const dm of dmStreams) {
      const participants = membersByStream.get(dm.id) ?? []
      dmNameMap.set(dm.id, formatParticipantNames(participants, viewingUserId))
    }

    return streams.map((s) => (dmNameMap.has(s.id) ? { ...s, displayName: dmNameMap.get(s.id)! } : s))
  }

  async countParticipationByType(workspaceId: string, userId: string): Promise<{ channels: number; dms: number }> {
    return StreamMemberRepository.countParticipationByType(this.pool, workspaceId, userId)
  }

  async listDmPeers(workspaceId: string, userId: string): Promise<DmPeer[]> {
    return StreamRepository.listDmPeersForMember(this.pool, workspaceId, userId)
  }

  async listReferenceAudiences(params: {
    workspaceId: string
    userId: string
    target: MessageTargetInput
    streamIds: readonly string[]
  }): Promise<ReferenceAudience[]> {
    const { workspaceId, userId, target } = params
    let scope: ReaderScope
    if ("dmUserId" in target) {
      await assertDmPairAllowed(this.pool, workspaceId, userId, target.dmUserId)
      scope = { userIds: [target.dmUserId] }
    } else {
      if (!(await this.checkAccess(target.streamId, workspaceId, userId))) throw new StreamNotFoundError()
      scope = { streamId: target.streamId }
    }
    const requested = [...new Set(params.streamIds)]
    const readable = await listAccessibleStreamIds(this.pool, workspaceId, userId, requested)
    const readableIds = requested.filter((id) => readable.has(id))
    const exposed = await findReadersWithoutAccess(this.pool, workspaceId, scope, readableIds, {
      size: REFERENCE_AUDIENCE_SAMPLE_SIZE,
      viewerId: userId,
    })
    return readableIds.flatMap((streamId) => {
      const audience = exposed.get(streamId)
      return audience ? [{ streamId, ...audience }] : []
    })
  }

  async resolveWritableMessageStream(params: ResolveWritableMessageStreamParams): Promise<Stream> {
    const { stream, state } = await this.resolveMessageStreamState(params)
    assertViewerStreamWritable(state)
    return stream
  }

  async resolveMessageWriteTarget(params: ResolveWritableMessageStreamParams): Promise<MessageWriteTarget> {
    const { stream, state } = await this.resolveMessageStreamState(params)
    if (state.readOnlyReason === StreamReadOnlyReasons.SHARED_COPY) return { kind: "copy", stream }
    assertViewerStreamWritable(state)
    return { kind: "local", stream }
  }

  private async resolveMessageStreamState(
    params: ResolveWritableMessageStreamParams
  ): Promise<{ stream: Stream; state: StreamViewerState }> {
    if ("dmUserId" in params.target) {
      const stream = await this.findOrCreateDm({
        workspaceId: params.workspaceId,
        userOneId: params.userId,
        userTwoId: params.target.dmUserId,
      })

      if (stream.workspaceId !== params.workspaceId) {
        throw new StreamNotFoundError()
      }

      return {
        stream,
        state: deriveStreamViewerState({
          target: stream,
          ancestorArchived: false,
          participates: true,
          guestDmClosed: false,
        }),
      }
    }

    const stream = await this.getStreamById(params.workspaceId, params.target.streamId)
    if (!stream) throw new StreamNotFoundError()
    const root = stream.rootStreamId ? await this.getStreamById(params.workspaceId, stream.rootStreamId) : stream
    if (!root) throw new StreamNotFoundError()
    const participates = await this.participatesViaRoot(params.workspaceId, root.id, params.userId)
    if (!participates) {
      const readers = await usersReadingWithoutMembership(this.pool, params.workspaceId, root.visibility, [
        params.userId,
      ])
      if (!readers.has(params.userId)) throw new StreamNotFoundError()
    }
    const ancestorArchived =
      (await StreamRepository.findNearestArchivedAncestor(this.pool, params.workspaceId, stream.id)) !== null
    const guestDmClosed = (await findGuestPolicyClosedDmIds(this.pool, params.workspaceId, [root])).has(root.id)
    return { stream, state: deriveStreamViewerState({ target: stream, ancestorArchived, participates, guestDmClosed }) }
  }

  async findOrCreateDm(params: FindOrCreateDmParams): Promise<Stream> {
    const { userAId, userBId } = normalizeDmUserPair(params.userOneId, params.userTwoId)
    const uniquenessKey = buildDmUniquenessKey(userAId, userBId)

    return withTransaction(this.pool, async (client) => {
      await assertDmPairAllowed(client, params.workspaceId, params.userOneId, params.userTwoId)

      const { stream, created } = await StreamRepository.insertOrFindByUniquenessKey(client, {
        id: streamId(),
        workspaceId: params.workspaceId,
        type: StreamTypes.DM,
        visibility: Visibilities.PRIVATE,
        uniquenessKey,
        createdBy: params.userOneId,
      })

      if (stream.type !== StreamTypes.DM) {
        throw new Error(`Uniqueness key ${uniquenessKey} is already used by non-DM stream ${stream.id}`)
      }

      if (created) {
        await StreamMemberRepository.insertMany(client, params.workspaceId, stream.id, [userAId, userBId])
        await OutboxRepository.insert(client, "stream:created", {
          workspaceId: params.workspaceId,
          streamId: stream.id,
          stream,
          dmUserIds: [userAId, userBId],
        })
      }

      return stream
    })
  }

  async create(
    params: CreateStreamParams & {
      contextBag?: ContextBag
      e2e?: E2eCreateParams
      allowedToolCategories?: ToolPrivacyPolicy
    }
  ): Promise<Stream> {
    switch (params.type) {
      case StreamTypes.SCRATCHPAD:
        return this.createScratchpad({
          workspaceId: params.workspaceId,
          displayName: params.displayName,
          description: params.description,
          companionMode: params.companionMode,
          companionPersonaId: params.companionPersonaId,
          memoryMode: params.memoryMode,
          createdBy: params.createdBy,
          contextBag: params.contextBag,
          e2e: params.e2e,
          allowedToolCategories: params.allowedToolCategories,
          draftId: params.draftId,
        })
      case StreamTypes.CHANNEL:
        if (!params.slug) {
          throw new Error("Slug is required for channels")
        }
        await assertUserMayManageChannels(this.pool, params.workspaceId, params.createdBy)
        return this.createChannel({
          workspaceId: params.workspaceId,
          slug: params.slug,
          description: params.description,
          visibility: params.visibility,
          createdBy: params.createdBy,
          memberIds: params.memberIds,
        })
      case StreamTypes.THREAD: {
        const parentAnchorId = params.parentAnchorId
        if (!params.parentStreamId || !parentAnchorId) {
          throw new Error("parentStreamId and parentAnchorId are required for threads")
        }
        return this.createThread({
          workspaceId: params.workspaceId,
          parentStreamId: params.parentStreamId,
          parentAnchorId,
          createdBy: params.createdBy,
          principal: { kind: "user", userId: params.createdBy },
        })
      }
      case StreamTypes.ASIDE: {
        if (!params.parentStreamId) {
          throw new Error("parentStreamId is required for asides")
        }
        return this.createAside({
          workspaceId: params.workspaceId,
          parentStreamId: params.parentStreamId,
          parentAnchorId: params.parentAnchorId,
          conversationId: params.conversationId,
          displayName: params.displayName,
          companionPersonaId: params.companionPersonaId,
          createdBy: params.createdBy,
          contextBag: params.contextBag,
          allowedToolCategories: params.allowedToolCategories,
        })
      }
      case StreamTypes.DOC: {
        return this.createDoc({
          workspaceId: params.workspaceId,
          parentStreamId: params.parentStreamId,
          visibility: params.visibility,
          displayName: params.displayName,
          principal: { kind: "user", userId: params.createdBy },
        })
      }
      default:
        throw new Error(`Unsupported stream type for create: ${params.type}`)
    }
  }

  async createScratchpad(params: CreateScratchpadParams): Promise<Stream> {
    return withTransaction(this.pool, (client) => this.createScratchpadInTransaction(client, params))
  }

  async createScratchpadInTransaction(db: Querier, params: CreateScratchpadParams): Promise<Stream> {
    return (await this.createOrFindScratchpadInTransaction(db, params)).stream
  }

  async createOrFindScratchpadInTransaction(
    db: Querier,
    params: CreateScratchpadParams
  ): Promise<{ stream: Stream; created: boolean }> {
    const id = streamId()

    const normalizedDescription = normalizeStreamDescription({ description: params.description })

    const hasCompanion =
      (params.companionMode !== undefined && params.companionMode !== CompanionModes.OFF) ||
      Boolean(params.companionPersonaId)
    const memoryMode = params.memoryMode ?? (hasCompanion ? MemoryModes.OFF : MemoryModes.AUTO)

    const insertParams = {
      id,
      workspaceId: params.workspaceId,
      type: StreamTypes.SCRATCHPAD,
      displayName: params.displayName,
      displayNameSource: params.displayName === undefined ? undefined : TitleSources.EXPLICIT,
      displayNameUpdatedByUserId: params.displayName === undefined ? undefined : params.createdBy,
      description: normalizedDescription?.description ?? undefined,
      descriptionJson: normalizedDescription?.descriptionJson ?? undefined,
      visibility: Visibilities.PRIVATE,
      companionMode: params.companionMode ?? CompanionModes.OFF,
      companionPersonaId: params.companionPersonaId,
      memoryMode,
      purpose: params.purpose,
      createdBy: params.createdBy,
    }

    if (params.draftId && params.uniquenessKey) {
      throw new Error("A scratchpad is keyed by a draft id or a uniqueness key, not both")
    }
    const uniquenessKey = params.draftId
      ? draftStreamUniquenessKey(params.createdBy, params.draftId)
      : params.uniquenessKey

    const { stream, created } = uniquenessKey
      ? await StreamRepository.insertOrFindByUniquenessKey(db, { ...insertParams, uniquenessKey })
      : { stream: await StreamRepository.insert(db, insertParams), created: true }

    if (!created) {
      if (stream.type !== StreamTypes.SCRATCHPAD) {
        throw new Error(`Uniqueness key ${uniquenessKey} is already used by non-scratchpad stream ${stream.id}`)
      }
      return { stream, created }
    }

    await StreamMemberRepository.insert(db, params.workspaceId, id, params.createdBy)

    if (params.contextBag) {
      await ContextBagRepository.insert(db, {
        workspaceId: params.workspaceId,
        streamId: stream.id,
        intent: params.contextBag.intent,
        refs: params.contextBag.refs,
        createdBy: params.createdBy,
      })
    }

    if (params.e2e) {
      await E2eStreamsRepository.markStreamE2e(db, {
        streamId: stream.id,
        workspaceId: params.workspaceId,
        ownerUserId: params.createdBy,
        ownerUserKeyId: params.e2e.ownerKeyId,
      })
      stream.e2eEnabled = true
      stream.e2eOwnerKeyId = params.e2e.ownerKeyId
      stream.e2eActors = []
    }

    if (params.allowedToolCategories !== undefined) {
      await StreamPoliciesRepository.setToolPolicy(db, params.workspaceId, stream.id, params.allowedToolCategories)
    }

    await OutboxRepository.insert(db, "stream:created", {
      workspaceId: params.workspaceId,
      streamId: stream.id,
      stream,
      ...(params.onboarding && { onboarding: true }),
    })

    if (stream.description && params.descriptionActor) {
      await this.emitDescriptionSet(db, stream, params.descriptionActor.id, params.descriptionActor.type)
    }

    return { stream, created }
  }

  async createAside(params: CreateAsideParams): Promise<Stream> {
    return withTransaction(this.pool, async (client) => {
      const parent = await checkStreamAccess(client, params.parentStreamId, params.workspaceId, params.createdBy)
      if (!parent) throw new StreamNotFoundError()

      if (!isAsideHostType(parent.type)) {
        throw new HttpError("An aside cannot be opened on this stream type", {
          status: 400,
          code: "ASIDE_HOST_TYPE_INVALID",
        })
      }

      if (parent.e2eEnabled === true) {
        throw new HttpError("Asides cannot be opened on an end-to-end encrypted stream", {
          status: 400,
          code: "ASIDE_E2E_HOST_NOT_ALLOWED",
        })
      }

      const [{ state: parentState }] = await resolveLockedStreamAuthorities(client, {
        workspaceId: params.workspaceId,
        streamIds: [params.parentStreamId],
        principal: { kind: "user", userId: params.createdBy },
      })
      if (!canHostAside(parentState)) assertViewerStreamWritable(parentState)

      const anchorId = params.parentAnchorId
      if (anchorId !== undefined) {
        if (isMessageId(anchorId)) {
          const anchorMessage = await MessageRepository.findByIdForUpdate(client, params.workspaceId, anchorId)
          if (!anchorMessage || anchorMessage.streamId !== params.parentStreamId) {
            throw new MessageNotFoundError()
          }
        } else if (anchorId.startsWith("event_")) {
          const anchorEvent = await StreamEventRepository.findById(client, params.workspaceId, anchorId)
          if (!anchorEvent || anchorEvent.streamId !== params.parentStreamId) {
            throw new HttpError("Aside anchor event not found", { status: 404, code: "ANCHOR_NOT_FOUND" })
          }
        } else {
          throw new HttpError("Unrecognized aside anchor id", { status: 400, code: "ANCHOR_INVALID" })
        }
      }

      if (params.conversationId !== undefined) {
        const [conversation] = await ConversationRepository.findByIds(client, params.workspaceId, [
          params.conversationId,
        ])
        if (!conversation || conversation.streamId !== params.parentStreamId) {
          throw new HttpError("Aside conversation not found in the host stream", {
            status: 400,
            code: "ASIDE_CONVERSATION_INVALID",
          })
        }
      }

      const stream = await StreamRepository.insert(client, {
        id: streamId(),
        workspaceId: params.workspaceId,
        type: StreamTypes.ASIDE,
        displayName: params.displayName,
        displayNameSource: params.displayName === undefined ? undefined : TitleSources.EXPLICIT,
        displayNameUpdatedByUserId: params.displayName === undefined ? undefined : params.createdBy,
        visibility: Visibilities.PRIVATE,
        companionMode: CompanionModes.ON,
        companionPersonaId: params.companionPersonaId,
        memoryMode: MemoryModes.OFF,
        parentStreamId: params.parentStreamId,
        parentAnchorId: anchorId,
        createdBy: params.createdBy,
      })

      await StreamMemberRepository.insert(client, params.workspaceId, stream.id, params.createdBy)

      if (params.contextBag) {
        await ContextBagRepository.insert(client, {
          workspaceId: params.workspaceId,
          streamId: stream.id,
          intent: params.contextBag.intent,
          refs: params.contextBag.refs,
          createdBy: params.createdBy,
        })
      }

      if (params.allowedToolCategories !== undefined) {
        await StreamPoliciesRepository.setToolPolicy(
          client,
          params.workspaceId,
          stream.id,
          params.allowedToolCategories
        )
      }

      await OutboxRepository.insert(client, "stream:created", {
        workspaceId: params.workspaceId,
        streamId: stream.id,
        stream,
      })

      const anchorEvent = await StreamEventRepository.insert(client, {
        id: eventId(),
        workspaceId: params.workspaceId,
        streamId: params.parentStreamId,
        eventType: "aside:anchored",
        payload: {
          asideId: stream.id,
          anchorId: anchorId ?? null,
          ...(params.conversationId && { conversationId: params.conversationId }),
        } satisfies AsideAnchoredEventPayload,
        actorId: params.createdBy,
        actorType: "user",
      })
      await OutboxRepository.insert(client, "stream:aside_anchored", {
        workspaceId: params.workspaceId,
        streamId: params.parentStreamId,
        authorId: params.createdBy,
        event: anchorEvent,
      })

      return stream
    })
  }

  async createDoc(params: CreateDocParams): Promise<Stream> {
    const { principal, parentStreamId } = params
    if (!parentStreamId) return this.createTopLevelDoc(params)
    if (params.visibility !== undefined) throw docVisibilityInheritedError()
    const createdBy = principalActorId(principal)
    return withTransaction(this.pool, async (client) => {
      const [authority] = await resolveLockedStreamAuthorities(client, {
        workspaceId: params.workspaceId,
        streamIds: [parentStreamId],
        principal,
        typeReadOnly: "none",
      })
      if (!authority) throw new StreamNotFoundError()
      const { target: host, root, state } = authority

      await assertCanHostDocs(client, params.workspaceId, host)
      assertViewerStreamWritable(state)

      const stream = await StreamRepository.insert(client, {
        id: streamId(),
        workspaceId: params.workspaceId,
        type: StreamTypes.DOC,
        parentStreamId: host.id,
        rootStreamId: root.id,
        visibility: root.visibility,
        memoryMode: root.memoryMode,
        createdBy,
        displayName: params.displayName,
        displayNameUpdatedByUserId: principal.kind === "user" ? principal.userId : null,
      })
      await DocRepository.insertHead(client, { workspaceId: params.workspaceId, streamId: stream.id })

      await OutboxRepository.insert(client, "stream:created", {
        workspaceId: params.workspaceId,
        streamId: stream.id,
        stream,
      })

      const createdEvent = await StreamEventRepository.insert(client, {
        id: eventId(),
        workspaceId: params.workspaceId,
        streamId: host.id,
        eventType: "doc:created",
        payload: { docId: stream.id, createdBy } satisfies DocCreatedEventPayload,
        actorId: createdBy,
        actorType: principal.kind,
      })
      await OutboxRepository.insert(client, "stream:doc_created", {
        workspaceId: params.workspaceId,
        streamId: host.id,
        event: createdEvent,
      })
      await StreamContextRepository.insertMany(client, [
        hostedDocContextRow({
          workspaceId: params.workspaceId,
          hostStreamId: host.id,
          rootStreamId: root.id,
          docId: stream.id,
          createdEvent,
        }),
      ])

      return stream
    })
  }

  private async createTopLevelDoc(params: CreateDocParams): Promise<Stream> {
    const { workspaceId } = params
    const ownerId = topLevelDocOwnerId(params.principal)
    return withTransaction(this.pool, async (client) => {
      await assertUserMayManageChannels(client, workspaceId, ownerId)
      const stream = await StreamRepository.insert(client, {
        id: streamId(),
        workspaceId,
        type: StreamTypes.DOC,
        visibility: params.visibility ?? TOP_LEVEL_DOC_DEFAULT_VISIBILITY,
        createdBy: ownerId,
        displayName: params.displayName,
        displayNameUpdatedByUserId: ownerId,
      })
      await DocRepository.insertHead(client, { workspaceId, streamId: stream.id })
      await StreamMemberRepository.insert(client, workspaceId, stream.id, ownerId)
      await OutboxRepository.insert(client, "stream:created", { workspaceId, streamId: stream.id, stream })
      return stream
    })
  }

  async moveDoc(params: MoveDocParams): Promise<Stream> {
    const { workspaceId, docId, toStreamId, principal } = params
    if (toStreamId === null) topLevelDocOwnerId(principal)
    else if (params.visibility !== undefined) throw docVisibilityInheritedError()
    return withTransaction(this.pool, async (client) => {
      const seen = await StreamRepository.findById(client, workspaceId, docId)
      const seenSubtreeIds =
        seen?.type === StreamTypes.DOC
          ? await StreamRepository.listDocSubtreeIds(client, workspaceId, docId, seen.rootStreamId ?? docId)
          : []
      const authorities = await resolveLockedStreamAuthorities(client, {
        workspaceId,
        streamIds: toStreamId ? [docId, toStreamId] : [docId],
        alsoLockIds: seenSubtreeIds,
        principal,
        typeReadOnly: "none",
      })
      const findAuthority = (id: string) => authorities.find(({ target }) => target.id === id)
      const docAuthority = findAuthority(docId)
      const hostAuthority = toStreamId === null ? null : findAuthority(toStreamId)
      if (docAuthority?.target.type !== StreamTypes.DOC || hostAuthority === undefined) {
        throw new StreamNotFoundError()
      }
      const doc = docAuthority.target
      const oldHostId = doc.parentStreamId
      const oldRootId = doc.rootStreamId ?? doc.id
      const newHost = hostAuthority?.target ?? null

      const mover = principalActorId(principal)
      if (doc.createdBy !== mover && !(principal.kind === "user" && params.isWorkspaceAdmin)) {
        throw new HttpError("Only the doc's creator or a workspace admin can move it", {
          status: 403,
          code: DocErrorCodes.MOVE_FORBIDDEN,
        })
      }
      if (params.fromStreamId !== undefined && params.fromStreamId !== oldHostId) {
        throw new HttpError("The doc moved since this was requested", {
          status: 409,
          code: DocErrorCodes.MOVED_CONCURRENTLY,
          details: { hostStreamId: oldHostId },
        })
      }
      if (oldHostId === toStreamId) {
        if (params.visibility === undefined) return doc
        throw docAlreadyTopLevelError()
      }

      assertViewerStreamWritable(docAuthority.state)
      if (hostAuthority) {
        await assertCanHostDocs(client, workspaceId, hostAuthority.target)
        assertViewerStreamWritable(hostAuthority.state)
      }
      if (!newHost || !oldHostId) await assertUserMayManageChannels(client, workspaceId, topLevelDocOwnerId(principal))
      const root = hostAuthority?.root ?? {
        ...doc,
        visibility: params.visibility ?? TOP_LEVEL_DOC_DEFAULT_VISIBILITY,
      }

      const seenIds = new Set(seenSubtreeIds)
      const refreshedSubtreeIds = await StreamRepository.listDocSubtreeIds(client, workspaceId, docId, oldRootId)
      const lateIds = refreshedSubtreeIds.filter((id) => !seenIds.has(id))
      await StreamRepository.findByIdsForUpdateBlocking(client, workspaceId, lateIds)

      if (toStreamId !== null && refreshedSubtreeIds.includes(toStreamId)) {
        throw docMoveCycleError()
      }

      const threadCompanion = threadCompanionFrom(root)
      const movedStreamIds = await StreamRepository.moveDocSubtree(client, {
        workspaceId,
        docId,
        fromRootStreamId: oldRootId,
        parentStreamId: newHost?.id ?? null,
        root,
        threadCompanion,
      })
      const moved = await StreamRepository.findById(client, workspaceId, docId)
      if (!moved) throw new StreamNotFoundError()

      await StreamContextRepository.reRootStreams(client, workspaceId, movedStreamIds, root.id)
      await endSessionLinksForStreams(client, { workspaceId, streamIds: movedStreamIds, cause: "doc_moved" })

      const payload = { docId, fromStreamId: oldHostId, toStreamId: newHost?.id ?? null } satisfies DocMovedEventPayload
      const appendMoved = async (hostId: string) => {
        const event = await StreamEventRepository.insert(client, {
          id: eventId(),
          workspaceId,
          streamId: hostId,
          eventType: "doc:moved",
          payload,
          actorId: mover,
          actorType: principal.kind,
        })
        await OutboxRepository.insert(client, "stream:doc_moved", {
          workspaceId,
          streamId: hostId,
          event,
          doc: moved,
          movedStreamIds,
          threadCompanion,
        })
        return event
      }

      if (oldHostId) {
        await StreamContextRepository.deleteHostedDoc(client, workspaceId, oldHostId, docId)
        await appendMoved(oldHostId)
      } else {
        await this.vacateDocAccess(client, doc)
      }
      if (newHost) {
        const hostEvent = await appendMoved(newHost.id)
        await StreamContextRepository.insertMany(client, [
          hostedDocContextRow({
            workspaceId,
            hostStreamId: newHost.id,
            rootStreamId: root.id,
            docId,
            createdEvent: hostEvent,
          }),
        ])
      } else {
        await this.addToStream(client, moved, mover, mover)
        if (isOpenVisibility(moved.visibility)) {
          await OutboxRepository.insert(client, "stream:updated", { workspaceId, streamId: docId, stream: moved })
        }
      }
      await OutboxRepository.insert(client, "access:narrowed", { workspaceId, streamId: docId })
      return moved
    })
  }

  private async vacateDocAccess(client: Querier, doc: Stream): Promise<void> {
    const members = await StreamMemberRepository.list(client, doc.workspaceId, { streamId: doc.id })
    for (const member of members) await this.removeFromStream(client, doc, member.memberId)
    const botIds = await BotChannelAccessRepository.getGrantedBotIds(client, doc.workspaceId, doc.id)
    for (const botId of botIds) await this.revokeBotGrant(client, doc, botId)
  }

  async previewDocMove(params: {
    workspaceId: string
    docId: string
    toStreamId: string | null
    visibility?: Visibility
    userId: string
  }): Promise<DocMovePreviewResponse> {
    const { workspaceId, docId, toStreamId, userId } = params
    const lifting = toStreamId === null
    if (!lifting && params.visibility !== undefined) throw docVisibilityInheritedError()
    const readable = await listAccessibleStreamIds(
      this.pool,
      workspaceId,
      userId,
      lifting ? [docId] : [docId, toStreamId]
    )
    const doc = readable.has(docId) ? await StreamRepository.findById(this.pool, workspaceId, docId) : null
    if (doc?.type !== StreamTypes.DOC || (!lifting && !readable.has(toStreamId))) throw new StreamNotFoundError()
    if (doc.parentStreamId === toStreamId) {
      if (params.visibility === undefined) return { losing: 0, gaining: 0 }
      throw docAlreadyTopLevelError()
    }
    if (toStreamId !== null) {
      const subtreeIds = await StreamRepository.listDocSubtreeIds(
        this.pool,
        workspaceId,
        docId,
        doc.rootStreamId ?? doc.id
      )
      if (subtreeIds.includes(toStreamId)) {
        throw docMoveCycleError()
      }
    }
    const destination = lifting
      ? { visibility: params.visibility ?? TOP_LEVEL_DOC_DEFAULT_VISIBILITY, moverId: userId }
      : { streamId: toStreamId }
    return countDocMoveReaders(this.pool, workspaceId, docId, destination)
  }

  async createChannel(params: CreateChannelParams): Promise<Stream> {
    return withTransaction(this.pool, async (client) => {
      const id = streamId()

      const slugExists = await StreamRepository.slugExistsInWorkspace(client, params.workspaceId, params.slug)
      if (slugExists) {
        throw new DuplicateSlugError(params.slug)
      }

      const normalizedDescription = normalizeStreamDescription({ description: params.description })
      const stream = await StreamRepository.insert(client, {
        id,
        workspaceId: params.workspaceId,
        type: StreamTypes.CHANNEL,
        slug: params.slug,
        description: normalizedDescription?.description ?? undefined,
        descriptionJson: normalizedDescription?.descriptionJson ?? undefined,
        visibility: params.visibility ?? Visibilities.PUBLIC,
        createdBy: params.createdBy,
      })

      await StreamMemberRepository.insert(client, params.workspaceId, id, params.createdBy)

      await OutboxRepository.insert(client, "stream:created", {
        workspaceId: params.workspaceId,
        streamId: stream.id,
        stream,
      })

      const additionalMemberIds = (params.memberIds ?? []).filter((mid) => mid !== params.createdBy)
      if (additionalMemberIds.length > 0) {
        const members = await UserRepository.findByIds(client, params.workspaceId, additionalMemberIds, {
          viewer: { kind: "user", userId: params.createdBy },
          purpose: PeoplePurposes.TARGETABLE,
        })
        const validMemberIds = members.filter((m) => m.workspaceId === params.workspaceId).map((m) => m.id)

        const invalidCount = additionalMemberIds.length - validMemberIds.length
        if (invalidCount > 0) {
          logger.warn(
            "createChannel: dropped %d invalid member IDs not in workspace %s",
            invalidCount,
            params.workspaceId
          )
        }

        if (validMemberIds.length > 0) {
          await StreamMemberRepository.insertMany(client, params.workspaceId, stream.id, validMemberIds)

          const eventParams = validMemberIds.map((memberId) => ({
            id: eventId(),
            workspaceId: params.workspaceId,
            streamId: stream.id,
            eventType: "member_added" as const,
            payload: { addedBy: params.createdBy },
            actorId: memberId,
            actorType: "user" as const,
          }))
          const events = await StreamEventRepository.insertMany(client, eventParams)

          await OutboxRepository.insertMany(
            client,
            events.map((event) => ({
              eventType: "stream:member_added" as const,
              payload: {
                workspaceId: stream.workspaceId,
                streamId: stream.id,
                memberId: event.actorId!,
                stream,
                event,
              },
            }))
          )

          const lastEvent = events[events.length - 1]
          await ReadStateRepository.setForUsers(client, params.workspaceId, stream.id, validMemberIds, lastEvent.id)
        }
      }

      return stream
    })
  }

  async createThread(params: CreateThreadParams & { principal: StreamWritePrincipal }): Promise<Stream> {
    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, {
        workspaceId: params.workspaceId,
        streamId: params.parentStreamId,
        principal: params.principal,
        typeReadOnly: "threads",
      })
      return this.createThreadOn(client, params)
    })
  }

  async createThreadForPrincipalOn(
    client: Querier,
    principal: StreamWritePrincipal,
    params: CreateThreadParams
  ): Promise<Stream> {
    await assertStreamWritable(client, {
      workspaceId: params.workspaceId,
      streamId: params.parentStreamId,
      principal,
      typeReadOnly: "threads",
    })
    return this.createThreadOn(client, params)
  }

  async createThreadInternal(params: CreateThreadParams): Promise<Stream> {
    return withTransaction(this.pool, (client) => this.createThreadOn(client, params))
  }

  async createThreadOn(client: Querier, params: CreateThreadParams): Promise<Stream> {
    const parentStream = await StreamRepository.findById(client, params.workspaceId, params.parentStreamId)
    if (!parentStream) {
      throw new StreamNotFoundError()
    }

    const anchorId = params.parentAnchorId
    let anchorActorId: string | null = null
    let anchorActorType: AuthorType | null = null
    let anchorMessage: Message | null = null
    let anchorEventRow: StreamEvent | null = null
    const anchorPrefix = STREAM_TYPE_CAPABILITIES[parentStream.type].threadAnchorPrefixes.find((prefix) =>
      anchorId.startsWith(prefix)
    )
    if (anchorPrefix === "msg_") {
      const parentMessage = await MessageRepository.findByIdForUpdate(client, params.workspaceId, anchorId)
      if (!parentMessage || parentMessage.streamId !== params.parentStreamId) {
        throw new MessageNotFoundError()
      }
      anchorActorId = parentMessage.authorId
      anchorActorType = parentMessage.authorType
      anchorMessage = parentMessage
    } else if (anchorPrefix === "event_") {
      const anchorEvent = await StreamEventRepository.findById(client, params.workspaceId, anchorId)
      if (!anchorEvent || anchorEvent.streamId !== params.parentStreamId) {
        throw new HttpError("Thread anchor event not found", { status: 404, code: "ANCHOR_NOT_FOUND" })
      }
      if (
        anchorEvent.eventType === "message_created" ||
        !THREAD_ANCHORABLE_EVENT_TYPES.includes(anchorEvent.eventType)
      ) {
        throw new HttpError("This timeline item cannot be threaded", {
          status: 400,
          code: "ANCHOR_NOT_THREADABLE",
        })
      }
      if (anchorEvent.actorType === "user") {
        anchorActorId = anchorEvent.actorId
        anchorActorType = anchorEvent.actorType
      }
      anchorEventRow = anchorEvent
    } else if (anchorPrefix === "blk_") {
      const section = await DocRepository.findSection(client, params.workspaceId, params.parentStreamId, anchorId)
      if (!section) {
        throw new HttpError("Thread anchor block not found", { status: 404, code: "ANCHOR_NOT_FOUND" })
      }
    } else {
      throw new HttpError("Unrecognized thread anchor id", { status: 400, code: "ANCHOR_INVALID" })
    }

    const rootStreamId = parentStream.rootStreamId ?? parentStream.id

    if (!createThreadParamsSchema.shape.id.safeParse(params.id).success) {
      throw new HttpError("Supplied thread id must be a stream_-prefixed ULID", {
        status: 400,
        code: "THREAD_ID_INVALID",
      })
    }
    const id = params.id ?? streamId()

    const rootStream =
      rootStreamId === parentStream.id
        ? parentStream
        : await StreamRepository.findById(client, params.workspaceId, rootStreamId)
    const inheritedVisibility = rootStream?.visibility ?? Visibilities.PRIVATE
    const inheritedCompanion = threadCompanionFrom(rootStream)
    const inheritedMemoryMode = rootStream?.memoryMode ?? MemoryModes.AUTO

    const { stream, created } = await StreamRepository.insertThreadOrFind(client, {
      id,
      workspaceId: params.workspaceId,
      type: StreamTypes.THREAD,
      parentStreamId: params.parentStreamId,
      parentAnchorId: anchorId,
      rootStreamId,
      visibility: inheritedVisibility,
      companionMode: inheritedCompanion.companionMode,
      companionPersonaId: inheritedCompanion.companionPersonaId ?? undefined,
      memoryMode: inheritedMemoryMode,
      displayName: params.displayName,
      createdBy: params.createdBy,
    })

    if (created && rootStream?.e2eEnabled === true) {
      const rootE2e = await E2eStreamsRepository.getByStreamId(client, params.workspaceId, rootStreamId)
      if (!rootE2e) {
        throw new Error(`E2E root ${rootStreamId} has no e2e_streams row; cannot seal thread ${stream.id}`)
      }
      await E2eStreamsRepository.markStreamE2e(client, {
        streamId: stream.id,
        workspaceId: params.workspaceId,
        ownerUserId: rootE2e.ownerUserId,
        ownerUserKeyId: rootE2e.ownerUserKeyId,
        currentKeyGeneration: rootE2e.currentKeyGeneration,
      })
      await E2eStreamActorsRepository.copyToStream(client, {
        workspaceId: params.workspaceId,
        fromStreamId: rootStreamId,
        toStreamId: stream.id,
      })
      const sealed = await StreamRepository.findById(client, stream.workspaceId, stream.id)
      if (sealed) Object.assign(stream, sealed)
    }

    if (params.createdByType !== "bot") {
      const isMember = await StreamMemberRepository.isMember(client, params.workspaceId, stream.id, params.createdBy)
      if (!isMember) {
        await StreamMemberRepository.insert(client, params.workspaceId, stream.id, params.createdBy)
      }
    }

    if (anchorActorType === "user" && anchorActorId !== null && anchorActorId !== params.createdBy) {
      await this.addToStream(client, stream, anchorActorId, params.createdBy, params.createdByType ?? "user")
    }

    const threadAnchor = anchorMessage ?? anchorEventRow
    if (created && threadAnchor && parentStream.e2eEnabled !== true) {
      await StreamContextRepository.insertMany(client, [
        {
          id: streamContextItemId(),
          workspaceId: params.workspaceId,
          streamId: parentStream.id,
          rootStreamId: parentStream.rootStreamId ?? parentStream.id,
          category: "thread",
          refKind: "thread",
          refId: stream.id,
          groupKey: stream.id,
          sourceMessageId: anchorMessage?.id ?? null,
          authorId: anchorMessage ? anchorMessage.authorId : anchorActorId,
          occurredAt: threadAnchor.createdAt,
          sequence: threadAnchor.sequence,
          snippet: anchorMessage ? contextSnippet(anchorMessage.contentMarkdown) : "",
          detail: anchorMessage ? {} : { anchorEventId: anchorId },
        },
      ])
    }

    if (created) {
      await OutboxRepository.insert(client, "stream:created", {
        workspaceId: params.workspaceId,
        streamId: stream.id,
        stream,
      })
    }

    return stream
  }

  async updateCompanionMode(
    streamId: string,
    workspaceId: string,
    companionMode: CompanionMode,
    companionPersonaId: string | null | undefined,
    actingUserId: string
  ): Promise<Stream> {
    return withTransaction(this.pool, async (client) => {
      const { target } = await assertStreamWritable(client, {
        workspaceId,
        streamId,
        principal: { kind: "user", userId: actingUserId },
      })
      if (target.type === StreamTypes.ASIDE) {
        throw new HttpError("An aside is always a companion conversation", {
          status: 400,
          code: "INVALID_STREAM_TYPE",
        })
      }
      await assertPrincipalMayManageChannel(client, workspaceId, target, { kind: "user", userId: actingUserId })
      await assertAssignablePersona(client, companionPersonaId, workspaceId, { callerUserId: actingUserId })
      const stream = await StreamRepository.update(client, workspaceId, streamId, {
        companionMode,
        companionPersonaId,
      })
      if (!stream) {
        throw new Error("Stream not found")
      }
      if (companionMode !== CompanionModes.OFF && stream.type === StreamTypes.SCRATCHPAD) {
        await clearScratchpadAgentInTransaction(client, { workspaceId, root: stream, actingUserId })
      }
      await OutboxRepository.insert(client, "stream:updated", {
        workspaceId: stream.workspaceId,
        streamId: stream.id,
        stream,
      })
      return stream
    })
  }

  async setStreamToolPolicy(
    workspaceId: string,
    streamId: string,
    policy: ToolPrivacyPolicy,
    principal: StreamWritePrincipal
  ): Promise<ToolPrivacyPolicy> {
    return withTransaction(this.pool, async (client) => {
      const { target } = await assertStreamWritable(client, { workspaceId, streamId, principal })
      if (target.type !== StreamTypes.SCRATCHPAD && target.type !== StreamTypes.ASIDE) {
        throw new HttpError("Tool policy can only be set on a scratchpad or aside", {
          status: 400,
          code: "INVALID_STREAM_TYPE",
        })
      }
      const ownerId = principal.kind === "user" ? principal.userId : null
      if (target.createdBy !== ownerId) {
        throw new HttpError("Only the stream owner can change its tool policy", {
          status: 403,
          code: "FORBIDDEN",
        })
      }
      await StreamPoliciesRepository.setToolPolicy(client, workspaceId, streamId, policy)
      return policy
    })
  }

  async getStreamToolPolicy(
    workspaceId: string,
    stream: Pick<Stream, "id" | "type" | "rootStreamId">
  ): Promise<ToolPrivacyPolicy> {
    return StreamPoliciesRepository.getToolPolicy(this.pool, workspaceId, stream)
  }

  async archiveStream(streamId: string, workspaceId: string, archivedBy: string): Promise<Stream | null> {
    return this.setStreamArchived(workspaceId, streamId, { kind: "user", userId: archivedBy }, true)
  }

  async unarchiveStream(streamId: string, workspaceId: string, unarchivedBy: string): Promise<Stream | null> {
    return this.setStreamArchived(workspaceId, streamId, { kind: "user", userId: unarchivedBy }, false)
  }

  async setStreamArchived(
    workspaceId: string,
    streamId: string,
    principal: StreamWritePrincipal,
    archived: boolean
  ): Promise<Stream | null> {
    return withTransaction(this.pool, (client) => this.setArchived(client, workspaceId, streamId, principal, archived))
  }

  async archiveStreamOn(
    client: Querier,
    workspaceId: string,
    streamId: string,
    principal: StreamWritePrincipal
  ): Promise<Stream | null> {
    return this.setArchived(client, workspaceId, streamId, principal, true)
  }

  async unarchiveStreamOn(
    client: Querier,
    workspaceId: string,
    streamId: string,
    principal: StreamWritePrincipal
  ): Promise<Stream | null> {
    return this.setArchived(client, workspaceId, streamId, principal, false)
  }

  private async setArchived(
    client: Querier,
    workspaceId: string,
    streamId: string,
    principal: StreamWritePrincipal,
    archived: boolean
  ): Promise<Stream | null> {
    const { target, root } = await lockLifecycleStreams(client, workspaceId, streamId)
    await lockPrincipalAccess(client, workspaceId, root, principal)
    if (target.originWorkspaceId) throw createStreamReadOnlyError(StreamReadOnlyReasons.SHARED_COPY)
    await assertPrincipalMayManageChannel(client, workspaceId, target, principal)
    assertCanArchive(target, root, principal)
    if ((target.archivedAt !== null) === archived) return target
    const stream = await StreamRepository.update(client, workspaceId, streamId, {
      archivedAt: archived ? new Date() : null,
    })
    if (!stream) return stream
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId,
      streamId: stream.id,
      eventType: archived ? "stream_archived" : "stream_unarchived",
      payload: archived ? { archivedAt: stream.archivedAt } : {},
      actorId: principalActorId(principal),
      actorType: principal.kind,
    })
    await OutboxRepository.insert(client, archived ? "stream:archived" : "stream:unarchived", {
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      stream,
      event,
      threadStreamIds: await StreamRepository.listArchivalCascadeIds(client, stream.workspaceId, stream.id),
    })
    await this.refreshThreadCard(client, stream)
    return stream
  }

  private async refreshThreadCard(client: Querier, stream: Stream): Promise<void> {
    if (stream.type !== StreamTypes.THREAD) return
    await publishThreadUpdated(client, stream, { includeReplyCount: false })
  }

  private async emitDescriptionSet(
    client: Querier,
    stream: Stream,
    actorId: string,
    actorType: AuthorType
  ): Promise<void> {
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      eventType: "description_set",
      payload: { descriptionMarkdown: stream.description } satisfies DescriptionSetEventPayload,
      actorId,
      actorType,
    })
    await OutboxRepository.insert(client, "stream:description_set", {
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      event,
    })
  }

  async updateStream(
    streamId: string,
    data: {
      displayName?: string | null
      slug?: string
      description?: string
      descriptionJson?: JSONContent
      actorId?: string
      actorType?: AuthorType
      visibility?: Visibility
      memoryMode?: MemoryMode
      sealedName?: { ciphertext: string; envelope: unknown } | null
    },
    authority: { workspaceId: string; principal: StreamWritePrincipal }
  ): Promise<Stream | null> {
    const { sealedName, description, descriptionJson, actorId, actorType, ...rest } = data
    const { displayName, ...nonTitleData } = rest
    const streamData: UpdateStreamParams = { ...nonTitleData }
    const normalizedDescription = normalizeStreamDescription({ description, descriptionJson })
    if (normalizedDescription) {
      streamData.description = normalizedDescription.description
      streamData.descriptionJson = normalizedDescription.descriptionJson
    }
    const wantsDescriptionEvent = normalizedDescription !== undefined && actorId != null
    if (sealedName) {
    } else if (sealedName === null && displayName == null) {
      throw new HttpError("displayName is required when clearing a sealed name", {
        status: 400,
        code: "SEALED_NAME_REQUIRES_DISPLAY_NAME",
      })
    }
    try {
      return await withTransaction(this.pool, async (client) => {
        const { target } = await assertStreamWritable(client, {
          workspaceId: authority.workspaceId,
          streamId,
          principal: authority.principal,
          typeReadOnly: "settings",
        })
        await assertPrincipalMayManageChannel(client, authority.workspaceId, target, authority.principal)
        if (target.type === StreamTypes.DOC && normalizedDescription !== undefined) {
          throw new HttpError("Docs have no description", { status: 400, code: "DOC_HAS_NO_DESCRIPTION" })
        }
        if (target.type === StreamTypes.DOC && target.parentStreamId && streamData.visibility !== undefined) {
          throw docVisibilityInheritedError()
        }
        let previousDescription: string | null = null
        if (wantsDescriptionEvent) {
          previousDescription =
            (await StreamRepository.findById(client, authority.workspaceId, streamId))?.description ?? null
        }

        if (streamData.slug) {
          const current = await StreamRepository.findById(client, authority.workspaceId, streamId)
          if (current && streamData.slug !== current.slug) {
            const slugExists = await StreamRepository.slugExistsInWorkspace(
              client,
              current.workspaceId,
              streamData.slug
            )
            if (slugExists) {
              throw new DuplicateSlugError(streamData.slug)
            }
          }
        }

        let stream = await StreamRepository.update(client, authority.workspaceId, streamId, streamData)
        if (!stream) return null
        if (displayName !== undefined || sealedName) {
          stream = await StreamRepository.updateDisplayName(client, {
            workspaceId: stream.workspaceId,
            streamId,
            displayName: sealedName ? null : (displayName ?? null),
            source: TitleSources.EXPLICIT,
            updatedByUserId: actorId,
          })
          if (!stream) return null
        }

        if (sealedName !== undefined) {
          const sealedUpdated = await E2eStreamsRepository.updateSealedName(
            client,
            stream.workspaceId,
            streamId,
            sealedName
          )
          if (!sealedUpdated) {
            throw new HttpError("Sealed name updates require an end-to-end encrypted stream", {
              status: 400,
              code: "STREAM_NOT_E2E",
            })
          }
        }
        const result = (await StreamRepository.findById(client, authority.workspaceId, streamId)) ?? stream

        await OutboxRepository.insert(client, "stream:updated", {
          workspaceId: result.workspaceId,
          streamId: result.id,
          stream: result,
        })
        if (VISIBILITY_WIDTH[result.visibility] < VISIBILITY_WIDTH[target.visibility]) {
          await OutboxRepository.insert(client, "access:narrowed", {
            workspaceId: result.workspaceId,
            streamId: result.id,
          })
        }

        if (wantsDescriptionEvent && actorId != null && result.description !== previousDescription) {
          await this.emitDescriptionSet(client, result, actorId, actorType ?? "user")
        }
        return result
      })
    } catch (error) {
      if (streamData.slug && isUniqueViolation(error, "streams_workspace_id_slug_key")) {
        throw new DuplicateSlugError(streamData.slug)
      }
      throw error
    }
  }

  async inviteActor(
    workspaceId: string,
    streamId: string,
    userId: string,
    kind: E2eActorKind,
    actorId?: string
  ): Promise<ActorMutation> {
    return withTransaction(this.pool, async (client) => {
      const { invited, ...result } = await this.inviteActorInTransaction(client, {
        workspaceId,
        streamId,
        userId,
        kind,
        actorId,
      })
      if (!invited) {
        throw new HttpError("This actor is already invited to this stream", {
          status: 409,
          code: "ACTOR_ALREADY_INVITED",
        })
      }
      return result
    })
  }

  async inviteActorInTransaction(
    client: Querier,
    params: { workspaceId: string; streamId: string; userId: string; kind: E2eActorKind; actorId?: string }
  ): Promise<ActorMutation & { invited: boolean }> {
    const { workspaceId, streamId, kind } = params
    const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
    if (!e2e) {
      throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
    }
    if (e2e.ownerUserId !== params.userId) {
      throw new HttpError("Only the stream owner can invite an actor", { status: 403, code: "NOT_STREAM_OWNER" })
    }

    const pinnedActorId = await this.resolvePinnedActorId(client, workspaceId, kind, params.actorId)

    const invited = await E2eStreamActorsRepository.add(client, workspaceId, streamId, kind, pinnedActorId, null)

    const stream = await StreamRepository.findById(client, workspaceId, streamId)
    if (!stream) throw new StreamNotFoundError()
    if (!invited) return { stream, keyRoll: null, invited }

    await OutboxRepository.insert(client, "stream:updated", {
      workspaceId,
      streamId,
      stream,
    })

    if (kind === "bot") {
      await OutboxRepository.insert(client, "bot:e2e_grant", {
        workspaceId,
        botId: pinnedActorId,
        streamId: stream.rootStreamId ?? stream.id,
      })
    }

    const recipients = await this.resolveActorRecipients(client, e2e)
    const keyRoll = recipients.length > 0 ? { nextGeneration: e2e.currentKeyGeneration + 1, recipients } : null

    return { stream, keyRoll, invited }
  }

  async revokeActor(
    workspaceId: string,
    streamId: string,
    userId: string,
    kind: E2eActorKind,
    actorId?: string
  ): Promise<{ stream: Stream; keyRoll: E2eKeyRoll | null }> {
    return withTransaction(this.pool, async (client) => {
      const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      if (!e2e) {
        throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      }
      if (e2e.ownerUserId !== userId) {
        throw new HttpError("Only the stream owner can revoke an actor", { status: 403, code: "NOT_STREAM_OWNER" })
      }

      const pinnedActorId = kind === "enclave" ? E2E_ENCLAVE_ACTOR_ID : actorId
      if (!pinnedActorId) {
        throw new HttpError("A bot id is required to revoke a bot", { status: 400, code: "ACTOR_ID_REQUIRED" })
      }

      const removed = await E2eStreamActorsRepository.removeFromStreamTree(client, {
        workspaceId,
        rootStreamId: streamId,
        kind,
        actorId: pinnedActorId,
      })
      if (removed === 0) {
        throw new HttpError("This actor is not invited to this stream", { status: 404, code: "ACTOR_NOT_INVITED" })
      }

      if (kind === "bot") {
        await StreamE2eKeyWrapsRepository.deleteWrapsExclusiveToBot(client, {
          workspaceId,
          streamId,
          botId: pinnedActorId,
        })
      }

      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      if (!stream) throw new StreamNotFoundError()

      await OutboxRepository.insert(client, "stream:updated", {
        workspaceId,
        streamId,
        stream,
      })

      if (kind === "bot") {
        await OutboxRepository.insert(client, "bot:e2e_revoke", {
          workspaceId,
          botId: pinnedActorId,
          streamId: stream.rootStreamId ?? stream.id,
        })
      }

      const recipients = await this.resolveActorRecipients(client, e2e)
      const keyRoll = recipients.length > 0 ? { nextGeneration: e2e.currentKeyGeneration + 1, recipients } : null

      return { stream, keyRoll }
    })
  }

  private async resolvePinnedActorId(
    db: Querier,
    workspaceId: string,
    kind: E2eActorKind,
    actorId: string | undefined
  ): Promise<string> {
    if (kind === "enclave") return E2E_ENCLAVE_ACTOR_ID
    if (!actorId) {
      throw new HttpError("A bot id is required to invite a bot", { status: 400, code: "ACTOR_ID_REQUIRED" })
    }
    const bot = await BotRepository.findById(db, workspaceId, actorId)
    if (!bot || bot.archivedAt) {
      throw new HttpError("Bot not found", { status: 404, code: "BOT_NOT_FOUND" })
    }
    return actorId
  }

  private async resolveActorRecipients(db: Querier, e2e: E2eStream): Promise<E2eKeyRollRecipient[]> {
    const actors = await E2eStreamActorsRepository.listForStream(db, e2e.workspaceId, e2e.streamId)
    const recipients: E2eKeyRollRecipient[] = []

    let keyStreamId = e2e.streamId
    if (actors.some((actor) => actor.kind === "bot")) {
      const stream = await StreamRepository.findById(db, e2e.workspaceId, e2e.streamId)
      keyStreamId = stream?.rootStreamId ?? e2e.streamId
    }

    for (const actor of actors) {
      if (actor.kind === "enclave") {
        const eiks = await EnclaveRuntimesRepository.listLive(db, ENCLAVE_RUNTIME_STALENESS_MS)
        for (const eik of eiks) {
          recipients.push({
            recipientKeyId: eik.keyId,
            recipientKind: E2eKeyWrapRecipientKinds.ENCLAVE,
            publicKey: Buffer.from(eik.publicKey).toString("base64"),
          })
        }
        continue
      }

      const keys = await RuntimeE2eKeysRepository.listLiveForBot(db, {
        workspaceId: e2e.workspaceId,
        botId: actor.actorId,
        streamId: keyStreamId,
        stalenessMs: BOT_RUNTIME_BIK_STALENESS_MS,
      })
      for (const key of keys) {
        recipients.push({
          recipientKeyId: key.keyId,
          recipientKind: E2eKeyWrapRecipientKinds.BOT,
          publicKey: key.publicKey,
        })
      }
    }

    return recipients
  }

  async rollStreamKey(workspaceId: string, streamId: string, userId: string, input: E2eKeyRollInput): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "e2e_key_roll", workspaceId, streamId)

      const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      if (!e2e) {
        throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      }
      if (e2e.ownerUserId !== userId) {
        throw new HttpError("Only the stream owner can roll the key", { status: 403, code: "NOT_STREAM_OWNER" })
      }
      if (input.keyGeneration !== e2e.currentKeyGeneration + 1) {
        throw new HttpError("Key generation is stale; refetch before rolling", {
          status: 409,
          code: "E2E_STALE_GENERATION",
        })
      }
      const ownerWrapped = input.wraps.some(
        (w) => w.recipientKind === E2eKeyWrapRecipientKinds.USER && w.recipientKeyId === e2e.ownerUserKeyId
      )
      if (!ownerWrapped) {
        throw new HttpError("The roll must include the owner's own key wrap", {
          status: 400,
          code: "E2E_OWNER_WRAP_MISSING",
        })
      }

      const inserted = await StreamE2eKeyWrapsRepository.insertMany(
        client,
        input.wraps.map((w) => ({
          workspaceId,
          streamId,
          keyGeneration: input.keyGeneration,
          recipientKeyId: w.recipientKeyId,
          recipientKind: w.recipientKind,
          wrapEnc: w.wrapEnc,
          wrapCt: w.wrapCt,
        }))
      )

      const bumped = await E2eStreamsRepository.bumpKeyGeneration(client, {
        workspaceId,
        streamId,
        toGeneration: input.keyGeneration,
      })
      if (!bumped) {
        throw new HttpError("Key generation is stale; refetch before rolling", {
          status: 409,
          code: "E2E_STALE_GENERATION",
        })
      }
      await signalTurnsAwaitingKeyGrant(client, { workspaceId, rootStreamId: streamId, insertedWraps: inserted })
    })
  }

  async listE2eKeyWraps(
    workspaceId: string,
    streamId: string
  ): Promise<{
    currentKeyGeneration: number
    wraps: StreamE2eKeyWrap[]
    ownerUserId: string
    liveActorRecipients: E2eKeyRollRecipient[]
  }> {
    return withClient(this.pool, async (client) => {
      const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      if (!e2e) {
        throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      }
      const wraps = await StreamE2eKeyWrapsRepository.listForStream(client, workspaceId, streamId)
      const liveActorRecipients = await this.resolveActorRecipients(client, e2e)
      return {
        currentKeyGeneration: e2e.currentKeyGeneration,
        wraps,
        ownerUserId: e2e.ownerUserId,
        liveActorRecipients,
      }
    })
  }

  async reviveActorKeyWraps(
    workspaceId: string,
    streamId: string,
    userId: string,
    input: E2eActorRewrapInput
  ): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "e2e_key_roll", workspaceId, streamId)

      const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      if (!e2e) {
        throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      }
      if (e2e.ownerUserId !== userId) {
        throw new HttpError("Only the stream owner can revive actor key wraps", {
          status: 403,
          code: "NOT_STREAM_OWNER",
        })
      }
      if (input.keyGeneration !== e2e.currentKeyGeneration) {
        throw new HttpError("Key generation is stale; refetch before re-wrapping", {
          status: 409,
          code: "E2E_STALE_GENERATION",
        })
      }

      const live = await this.resolveActorRecipients(client, e2e)
      const liveByKeyId = new Map(live.map((r) => [r.recipientKeyId, r]))

      const wantsOlderGeneration = input.wraps.some(
        (w) => (w.keyGeneration ?? input.keyGeneration) !== e2e.currentKeyGeneration
      )
      const enclaveHeldGenerations = wantsOlderGeneration
        ? new Set(
            await StreamE2eKeyWrapsRepository.listGenerationsForRecipientKind(
              client,
              workspaceId,
              streamId,
              E2eKeyWrapRecipientKinds.ENCLAVE
            )
          )
        : new Set<number>()

      for (const wrap of input.wraps) {
        const liveRecipient = liveByKeyId.get(wrap.recipientKeyId)
        if (
          wrap.recipientKind === E2eKeyWrapRecipientKinds.USER ||
          !liveRecipient ||
          liveRecipient.recipientKind !== wrap.recipientKind
        ) {
          throw new HttpError("Wrap recipient is not a live key of an invited actor", {
            status: 400,
            code: "E2E_RECIPIENT_NOT_LIVE_ACTOR",
          })
        }
        const generation = wrap.keyGeneration ?? input.keyGeneration
        if (generation === e2e.currentKeyGeneration) continue
        if (
          generation > e2e.currentKeyGeneration ||
          liveRecipient.recipientKind !== E2eKeyWrapRecipientKinds.ENCLAVE ||
          !enclaveHeldGenerations.has(generation)
        ) {
          throw new HttpError("Wrap generation was never granted to this actor", {
            status: 400,
            code: "E2E_GENERATION_NOT_HELD",
          })
        }
      }

      const inserted = await StreamE2eKeyWrapsRepository.insertMany(
        client,
        input.wraps.map((w) => ({
          workspaceId,
          streamId,
          keyGeneration: w.keyGeneration ?? input.keyGeneration,
          recipientKeyId: w.recipientKeyId,
          recipientKind: w.recipientKind,
          wrapEnc: w.wrapEnc,
          wrapCt: w.wrapCt,
        }))
      )
      await signalTurnsAwaitingKeyGrant(client, { workspaceId, rootStreamId: streamId, insertedWraps: inserted })
    })
  }

  async storeOwnerKeyWrap(
    workspaceId: string,
    streamId: string,
    userId: string,
    wrap: { wrapEnc: string; wrapCt: string }
  ): Promise<void> {
    await withClient(this.pool, async (client) => {
      const e2e = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      if (!e2e) {
        throw new HttpError("Stream is not end-to-end encrypted", { status: 400, code: "STREAM_NOT_E2E" })
      }
      if (e2e.ownerUserId !== userId) {
        throw new HttpError("Only the scratchpad owner can store its key wrap", {
          status: 403,
          code: "E2E_NOT_OWNER",
        })
      }
      await StreamE2eKeyWrapsRepository.insertMany(client, [
        {
          workspaceId,
          streamId,
          keyGeneration: 0,
          recipientKeyId: e2e.ownerUserKeyId,
          recipientKind: E2eKeyWrapRecipientKinds.USER,
          wrapEnc: wrap.wrapEnc,
          wrapCt: wrap.wrapCt,
        },
      ])
    })
  }

  async listDirectoryStats(workspaceId: string, userId: string): Promise<StreamDirectoryStats[]> {
    return StreamDirectoryStatsRepository.listForViewer(this.pool, workspaceId, userId)
  }

  async checkSlugAvailable(workspaceId: string, slug: string, excludeStreamId?: string): Promise<boolean> {
    return withClient(this.pool, async (client) => {
      if (excludeStreamId) {
        const current = await StreamRepository.findById(client, workspaceId, excludeStreamId)
        if (current && current.slug === slug) return true
      }
      const exists = await StreamRepository.slugExistsInWorkspace(client, workspaceId, slug)
      return !exists
    })
  }

  async regenerateDisplayName(
    workspaceId: string,
    streamId: string,
    principal: StreamWritePrincipal,
    sealedName?: { ciphertext: string; envelope: unknown }
  ): Promise<{ stream: Stream; deferred: boolean }> {
    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, { workspaceId, streamId, principal, typeReadOnly: "settings" })
      const locked = await StreamRepository.findByIdForUpdateBlocking(client, workspaceId, streamId)
      if (!locked) {
        throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })
      }
      if (
        locked.type !== StreamTypes.SCRATCHPAD &&
        locked.type !== StreamTypes.THREAD &&
        locked.type !== StreamTypes.DOC
      ) {
        throw new HttpError("Stream type cannot regenerate a title", { status: 400, code: "STREAM_TYPE_INVALID" })
      }
      const source = locked.displayNameSource ?? (locked.displayName ? TitleSources.LEGACY : null)
      if (source !== TitleSources.EXPLICIT && source !== TitleSources.LEGACY) {
        throw new HttpError("Only protected titles can be regenerated", {
          status: 409,
          code: "TITLE_REGENERATION_NOT_ALLOWED",
        })
      }
      const e2eConfig = await E2eStreamsRepository.getByStreamId(client, workspaceId, streamId)
      const e2e = e2eConfig !== null
      if (e2e && locked.type !== StreamTypes.SCRATCHPAD) {
        throw new HttpError("Encrypted thread title regeneration is not supported", {
          status: 400,
          code: "STREAM_TYPE_INVALID",
        })
      }
      if (e2e !== (sealedName !== undefined)) {
        throw new HttpError(e2e ? "A sealed title is required" : "Sealed titles require E2E", {
          status: 400,
          code: "TITLE_REGENERATION_SEAL_INVALID",
        })
      }
      if (!e2e && !locked.displayName) {
        throw new HttpError("A current title is required", { status: 409, code: "TITLE_REGENERATION_NOT_ALLOWED" })
      }
      if (sealedName) {
        const envelope = sealedName.envelope as { keyGeneration?: unknown; aad?: unknown }
        const expectedGeneration = e2eConfig!.currentKeyGeneration
        const expectedAad = Buffer.from(`${streamId}|name|${expectedGeneration}`, "utf8").toString("base64")
        if (envelope.keyGeneration !== expectedGeneration || envelope.aad !== expectedAad) {
          throw new HttpError("Sealed title must use the current stream name slot", {
            status: 400,
            code: "TITLE_REGENERATION_SEAL_INVALID",
          })
        }
        const stored = await E2eStreamsRepository.updateSealedName(
          client,
          workspaceId,
          streamId,
          sealedName,
          expectedGeneration
        )
        if (!stored) throw new Error("E2E regeneration target disappeared")
      }
      const updated = await StreamRepository.updateDisplayName(client, {
        workspaceId,
        streamId,
        displayName: e2e ? null : locked.displayName,
        source: TitleSources.GENERATED,
        expectedRevision: locked.displayNameRevision ?? 0,
        expectedSource: source,
      })
      if (!updated) throw new Error("Regeneration title CAS failed under stream lock")
      const targetKind = locked.type === StreamTypes.DOC ? "doc" : "stream"
      const state = await DynamicNamingStateRepository.ensure(client, {
        workspaceId,
        targetKind,
        targetId: streamId,
      })
      const reset = await DynamicNamingStateRepository.resetForRegeneration(client, {
        workspaceId,
        targetKind,
        targetId: streamId,
        expectedVersion: state.version,
      })
      if (!reset) throw new Error("Regeneration state CAS failed")
      const projected = await StreamRepository.findById(client, workspaceId, streamId)
      if (!projected) throw new Error("Regeneration stream disappeared")
      await OutboxRepository.insert(client, "stream:updated", {
        workspaceId,
        streamId,
        stream: projected,
      })
      await OutboxRepository.insert(client, "dynamic_naming:requested", {
        workspaceId,
        targetKind,
        targetId: streamId,
        deferred: e2e,
        ...(principal.kind === "user" ? { initiatingUserId: principal.userId } : {}),
      })
      logger.info({ workspaceId, targetKind, source, e2e }, "Dynamic title regeneration requested")
      return { stream: projected, deferred: e2e }
    })
  }

  async joinPublicChannel(streamId: string, workspaceId: string, memberId: string): Promise<StreamMember> {
    return withTransaction(this.pool, async (client) => {
      const { target: stream } = await lockLifecycleStreams(client, workspaceId, streamId)

      if (stream.workspaceId !== workspaceId) {
        throw new StreamNotFoundError()
      }

      const joinable =
        isChannelLike(stream) &&
        (await usersReadingWithoutMembership(client, workspaceId, stream.visibility, [memberId])).has(memberId)
      if (!joinable) {
        throw new HttpError("Can only join public channels and docs", { status: 403, code: "NOT_PUBLIC_CHANNEL" })
      }

      await StreamMemberRepository.lockMemberships(client, workspaceId, [stream.id], memberId)
      const membership = await StreamMemberRepository.insert(client, workspaceId, streamId, memberId)

      const evtId = eventId()
      const event = await StreamEventRepository.insert(client, {
        id: evtId,
        workspaceId: stream.workspaceId,
        streamId,
        eventType: "member_joined",
        payload: {},
        actorId: memberId,
        actorType: "user",
      })

      await OutboxRepository.insert(client, "stream:member_joined", {
        workspaceId,
        streamId,
        event,
      })

      return membership
    })
  }

  private async addToStream(
    client: Querier,
    stream: Stream,
    memberId: string,
    actorId: string,
    actorType: "user" | "bot" = "user"
  ): Promise<StreamMember> {
    const existing = await StreamMemberRepository.findByStreamAndMember(client, stream.workspaceId, stream.id, memberId)
    if (existing) return existing

    const membership = await StreamMemberRepository.insert(client, stream.workspaceId, stream.id, memberId)

    const evtId = eventId()
    const event = await StreamEventRepository.insert(client, {
      id: evtId,
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      eventType: "member_added",
      payload: { addedBy: actorId, addedByType: actorType },
      actorId: memberId,
      actorType: "user",
    })

    await ReadStateRepository.advance(client, stream.workspaceId, stream.id, memberId, evtId, { holdInInbox: false })

    await OutboxRepository.insert(client, "stream:member_added", {
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      memberId,
      stream,
      event,
    })

    return membership
  }

  async addMember(streamId: string, memberId: string, workspaceId: string, actorId: string): Promise<StreamMember> {
    return withTransaction(this.pool, async (client) => {
      const { target: stream, root } = await lockLifecycleStreams(client, workspaceId, streamId)
      await lockActorAccess(client, workspaceId, root, actorId, memberId)

      if (stream.type === StreamTypes.DM) {
        throw new HttpError("Cannot add members to direct messages", {
          status: 400,
          code: "DM_MEMBERS_IMMUTABLE",
        })
      }

      const member = await UserRepository.findById(client, workspaceId, memberId, {
        viewer: { kind: "user", userId: actorId },
        purpose: PeoplePurposes.TARGETABLE,
      })
      if (!member) {
        throw new HttpError("Member not found in this workspace", { status: 404, code: "MEMBER_NOT_FOUND" })
      }

      if (stream.rootStreamId) {
        const isRootMember = await StreamMemberRepository.isMember(client, workspaceId, stream.rootStreamId, memberId)
        if (!isRootMember) {
          const rootStream = await StreamRepository.findById(client, stream.workspaceId, stream.rootStreamId)
          if (rootStream) await this.addToStream(client, rootStream, memberId, actorId)
        }
      }

      return this.addToStream(client, stream, memberId, actorId)
    })
  }

  async addBotToStream(
    targetStreamId: string,
    botId: string,
    workspaceId: string,
    actorId: string,
    personalOwnerId?: string
  ): Promise<void> {
    return withTransaction(this.pool, (client) =>
      this.addBotToStreamOn(client, targetStreamId, botId, workspaceId, actorId, personalOwnerId)
    )
  }

  async addBotToStreamOn(
    client: Querier,
    targetStreamId: string,
    botId: string,
    workspaceId: string,
    actorId: string,
    personalOwnerId?: string
  ): Promise<void> {
    const {
      target,
      root: grantStream,
      ancestorArchived,
    } = await lockLifecycleStreams(client, workspaceId, targetStreamId)
    if (target.workspaceId !== workspaceId) {
      throw new HttpError("Stream does not belong to this workspace", { status: 403, code: "WRONG_WORKSPACE" })
    }
    if (target.archivedAt || ancestorArchived) throw new StreamNotFoundError()
    if ((await findGuestPolicyClosedDmIds(client, workspaceId, [grantStream])).has(grantStream.id)) {
      throw createStreamReadOnlyError(StreamReadOnlyReasons.GUEST_DM_POLICY)
    }
    const bot = await BotRepository.findByIdForUpdate(client, workspaceId, botId)
    if (!bot || bot.archivedAt) {
      throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
    }
    if (personalOwnerId) {
      const ownerMemberships = await StreamMemberRepository.lockMemberships(
        client,
        workspaceId,
        [grantStream.id],
        personalOwnerId
      )
      if (!ownerMemberships.has(grantStream.id)) {
        throw new HttpError("Forbidden", { status: 403, code: "FORBIDDEN" })
      }
    }
    await BotChannelAccessRepository.lockGrants(client, workspaceId, botId, [grantStream.id])
    const inserted = await BotChannelAccessRepository.grantAccess(client, {
      id: streamId(),
      workspaceId,
      botId,
      streamId: grantStream.id,
      grantedBy: actorId,
    })
    if (!inserted) return

    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId,
      streamId: grantStream.id,
      eventType: "member_added",
      payload: { addedBy: actorId },
      actorId: botId,
      actorType: "bot",
    })

    await OutboxRepository.insert(client, "stream:member_added", {
      workspaceId: grantStream.workspaceId,
      streamId: grantStream.id,
      memberId: botId,
      stream: grantStream,
      event,
      ...(bot ? { bot: serializeBot(bot) } : {}),
    })
  }

  private async removeFromStream(
    client: Querier,
    stream: Stream,
    memberId: string,
    actorType: "user" | "bot" = "user"
  ): Promise<StreamEvent | null> {
    const deleted = await StreamMemberRepository.delete(client, stream.workspaceId, stream.id, memberId)
    if (!deleted) return null

    await SparseReadRepository.deleteAllForStreams(client, stream.workspaceId, memberId, [stream.id])

    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      eventType: "member_left",
      payload: {},
      actorId: memberId,
      actorType,
    })

    await OutboxRepository.insert(client, "stream:member_removed", {
      workspaceId: stream.workspaceId,
      streamId: stream.id,
      memberId,
      event,
    })

    return event
  }

  async removeMember(streamId: string, memberId: string, workspaceId: string, actorId: string): Promise<boolean> {
    return withTransaction(this.pool, async (client) => {
      const { target: stream, root } = await lockLifecycleStreams(client, workspaceId, streamId)
      await lockActorAccess(client, workspaceId, root, actorId, memberId)

      if (stream.type === StreamTypes.DM) {
        throw new HttpError("Cannot remove members from direct messages", {
          status: 400,
          code: "DM_MEMBERS_IMMUTABLE",
        })
      }

      const memberCount = await StreamMemberRepository.countByStreamForUpdate(client, workspaceId, streamId)
      if (memberCount <= 1) {
        throw new HttpError("Cannot remove the only member", { status: 400, code: "LAST_MEMBER" })
      }

      const event = await this.removeFromStream(client, stream, memberId)

      if (event) {
        const removedStreamIds = await StreamMemberRepository.deleteByMemberInDescendants(
          client,
          workspaceId,
          memberId,
          streamId
        )
        await SparseReadRepository.deleteAllForStreams(client, workspaceId, memberId, removedStreamIds)
        for (const removedStreamId of removedStreamIds) {
          const threadEvent = await StreamEventRepository.insert(client, {
            id: eventId(),
            workspaceId: stream.workspaceId,
            streamId: removedStreamId,
            eventType: "member_left",
            payload: {},
            actorId: memberId,
            actorType: "user",
          })
          await OutboxRepository.insert(client, "stream:member_removed", {
            workspaceId: stream.workspaceId,
            streamId: removedStreamId,
            memberId,
            event: threadEvent,
          })
        }
      }

      return event !== null
    })
  }

  async removeBotFromStream(targetStreamId: string, botId: string, workspaceId: string): Promise<void> {
    return withTransaction(this.pool, async (client) => {
      const { target, root: grantStream } = await lockLifecycleStreams(client, workspaceId, targetStreamId)
      if (target.workspaceId !== workspaceId) {
        throw new HttpError("Stream does not belong to this workspace", { status: 403, code: "WRONG_WORKSPACE" })
      }

      await BotChannelAccessRepository.lockGrants(client, workspaceId, botId, [grantStream.id])
      await this.revokeBotGrant(client, grantStream, botId)
    })
  }

  private async revokeBotGrant(client: Querier, grantStream: Stream, botId: string): Promise<void> {
    const { workspaceId } = grantStream
    const deleted = await BotChannelAccessRepository.revokeAccess(client, workspaceId, botId, grantStream.id)
    if (!deleted) return

    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId,
      streamId: grantStream.id,
      eventType: "member_left",
      payload: {},
      actorId: botId,
      actorType: "bot",
    })

    await OutboxRepository.insert(client, "stream:member_removed", {
      workspaceId,
      streamId: grantStream.id,
      memberId: botId,
      event,
    })
  }

  async getMembers(workspaceId: string, streamId: string): Promise<StreamMember[]> {
    return StreamMemberRepository.list(this.pool, workspaceId, { streamId })
  }

  async getBotMemberIds(workspaceId: string, streamId: string): Promise<string[]> {
    return BotChannelAccessRepository.getGrantedBotIds(this.pool, workspaceId, streamId)
  }

  async getMembership(workspaceId: string, streamId: string, memberId: string): Promise<StreamMember | null> {
    return StreamMemberRepository.findByStreamAndMember(this.pool, workspaceId, streamId, memberId)
  }

  async getMembershipsBatch(workspaceId: string, streamIds: string[], memberId: string): Promise<StreamMember[]> {
    return StreamMemberRepository.findByStreamsAndMember(this.pool, workspaceId, streamIds, memberId)
  }

  async listMutedStreamIds(workspaceId: string, streamIds: string[], memberId: string): Promise<string[]> {
    const levels = await resolveNotificationLevelsForMember(this.pool, workspaceId, memberId, streamIds)
    return streamIds.filter((id) => levels.get(id) === NotificationLevels.MUTED)
  }

  async participatesViaRoot(workspaceId: string, streamId: string, memberId: string): Promise<boolean> {
    return withClient(this.pool, async (client) => {
      if (await StreamMemberRepository.isMember(client, workspaceId, streamId, memberId)) return true
      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      return stream?.rootStreamId
        ? StreamMemberRepository.isMember(client, workspaceId, stream.rootStreamId, memberId)
        : false
    })
  }

  async setNotificationLevel(
    workspaceId: string,
    streamId: string,
    memberId: string,
    level: NotificationLevel | null
  ): Promise<StreamMember | null> {
    return withTransaction(this.pool, async (client) => {
      if (level !== null) {
        const stream = await StreamRepository.findById(client, workspaceId, streamId)
        if (!stream) throw new StreamNotFoundError()
        if (!isAllowedLevel(stream.type, level)) {
          throw new HttpError(`Notification level '${level}' is not allowed for ${stream.type} streams`, {
            status: 400,
            code: "INVALID_NOTIFICATION_LEVEL",
          })
        }
      }
      const membership = await StreamMemberRepository.update(client, workspaceId, streamId, memberId, {
        notificationLevel: level,
      })
      if (membership) {
        await OutboxRepository.insert(client, "stream:notification_level_updated", {
          workspaceId,
          authorId: memberId,
          streamId,
          notificationLevel: level,
        })
      }
      return membership
    })
  }

  async markAsRead(
    workspaceId: string,
    streamId: string,
    memberId: string,
    eventId: string
  ): Promise<MarkAsReadResult> {
    return withTransaction(this.pool, (client) =>
      this.markAsReadInTransaction(client, workspaceId, streamId, memberId, eventId)
    )
  }

  async markAsReadInTransaction(
    client: Querier,
    workspaceId: string,
    streamId: string,
    memberId: string,
    eventId: string
  ): Promise<MarkAsReadResult> {
    const position = await StreamEventRepository.getMessageOrdinalForEvent(client, workspaceId, streamId, eventId)
    if (!position) {
      logger.warn({ workspaceId, streamId, memberId, eventId }, "Ignored mark-as-read: event not found in stream")
      return {
        membership: await StreamMemberRepository.findByStreamAndMember(client, workspaceId, streamId, memberId),
        readState: null,
        lastReadOrdinal: null,
        readMessageIds: null,
        inboxHeld: null,
      }
    }

    const membership = await StreamMemberRepository.findByStreamAndMember(client, workspaceId, streamId, memberId)
    const inboxClearMode = await resolveInboxClearMode(client, workspaceId, streamId, memberId)
    const { state: postWrite } = await ReadStateRepository.advance(client, workspaceId, streamId, memberId, eventId, {
      holdInInbox: inboxClearMode !== "read",
    })
    let readEventId = eventId
    let readPosition = position
    if (postWrite?.lastReadEventId && postWrite.lastReadEventId !== eventId) {
      const resolved = await StreamEventRepository.getMessageOrdinalForEvent(
        client,
        workspaceId,
        streamId,
        postWrite.lastReadEventId
      )
      if (resolved) {
        readEventId = postWrite.lastReadEventId
        readPosition = resolved
      }
    }
    await SparseReadRepository.pruneAtOrBelow(client, workspaceId, streamId, memberId, readPosition.sequence)
    const readMessageIds = await SparseReadRepository.listOverlayIds(client, workspaceId, streamId, memberId)
    await OutboxRepository.insert(client, "stream:read", {
      workspaceId,
      authorId: memberId,
      streamId,
      lastReadEventId: readEventId,
      lastReadSequence: readPosition.sequence.toString(),
      lastReadOrdinal: readPosition.messageOrdinal,
      readMessageIds,
      inboxHeld: postWrite?.inboxHeld ?? false,
    })
    return {
      membership,
      readState: {
        lastReadEventId: readEventId,
        lastReadSequence: readPosition.sequence.toString(),
        lastReadAt: postWrite?.lastReadAt?.toISOString() ?? null,
      },
      lastReadOrdinal: readPosition.messageOrdinal,
      readMessageIds,
      inboxHeld: postWrite?.inboxHeld ?? null,
    }
  }

  async markUnread(
    workspaceId: string,
    streamId: string,
    memberId: string,
    messageId: string
  ): Promise<MarkUnreadResult> {
    return withTransaction(this.pool, async (client) => {
      const messageEvent = await StreamEventRepository.findByMessageId(client, workspaceId, streamId, messageId)
      if (!messageEvent) throw new MessageNotFoundError()

      const previous = await StreamEventRepository.findPreviousMessageEvent(
        client,
        workspaceId,
        streamId,
        messageEvent.sequence
      )
      const lastReadEventId = previous?.id ?? null
      const lastReadOrdinal = previous
        ? await StreamEventRepository.countMessagesThrough(client, workspaceId, streamId, previous.sequence)
        : 0

      const membership = await StreamMemberRepository.findByStreamAndMember(client, workspaceId, streamId, memberId)
      const postWrite = await ReadStateRepository.set(client, workspaceId, streamId, memberId, lastReadEventId)
      await SparseReadRepository.deleteAtOrAbove(client, workspaceId, streamId, memberId, messageEvent.sequence)
      if (previous) {
        await SparseReadRepository.pruneAtOrBelow(client, workspaceId, streamId, memberId, previous.sequence)
      }
      const readMessageIds = await SparseReadRepository.listOverlayIds(client, workspaceId, streamId, memberId)
      await OutboxRepository.insert(client, "stream:read_set", {
        workspaceId,
        authorId: memberId,
        streamId,
        lastReadEventId,
        lastReadSequence: (previous?.sequence ?? 0n).toString(),
        lastReadOrdinal,
        readMessageIds,
      })
      return {
        membership,
        readState: {
          lastReadEventId,
          lastReadSequence: previous?.sequence.toString() ?? null,
          lastReadAt: postWrite?.lastReadAt?.toISOString() ?? null,
        },
      }
    })
  }

  private async advanceStreamsToLatest(
    client: Querier,
    workspaceId: string,
    memberId: string,
    streamIds: string[]
  ): Promise<{
    updatedStreamIds: string[]
    frontiers: StreamReadFrontierSnapshot[]
  }> {
    if (streamIds.length === 0) return { updatedStreamIds: [], frontiers: [] }

    const latestEventIds = await StreamEventRepository.getLatestEventIdByStreamBatch(client, workspaceId, streamIds)

    const readStates = await ReadStateRepository.getBatch(client, workspaceId, memberId, streamIds)
    const frontierByStream = new Map(readStates.map((readState) => [readState.streamId, readState.lastReadEventId]))
    const updatesToApply = new Map<string, string>()
    for (const [streamId, latestEventId] of latestEventIds.entries()) {
      if (frontierByStream.get(streamId) !== latestEventId) {
        updatesToApply.set(streamId, latestEventId)
      }
    }

    if (updatesToApply.size === 0) return { updatedStreamIds: [], frontiers: [] }

    const { states: advancedStates } = await ReadStateRepository.batchAdvance(
      client,
      workspaceId,
      memberId,
      updatesToApply
    )

    const updatedStreamIds = advancedStates.map((state) => state.streamId)

    if (updatedStreamIds.length === 0) return { updatedStreamIds: [], frontiers: [] }

    await SparseReadRepository.deleteAllForStreams(client, workspaceId, memberId, updatedStreamIds)
    const watermarkEventIds = advancedStates
      .map((state) => state.lastReadEventId)
      .filter((id): id is string => id !== null)
    const sequencesByEventId = await StreamEventRepository.getSequencesByEventIds(
      client,
      workspaceId,
      watermarkEventIds
    )
    const sequenceByStream = new Map<string, string>()
    for (const state of advancedStates) {
      const sequence = state.lastReadEventId ? sequencesByEventId.get(state.lastReadEventId) : undefined
      if (sequence) sequenceByStream.set(state.streamId, sequence)
    }
    const messageCounts = await StreamEventRepository.countMessagesThroughBatch(client, workspaceId, sequenceByStream)
    const frontiers: StreamReadFrontierSnapshot[] = advancedStates.map((state) => ({
      streamId: state.streamId,
      lastReadEventId: state.lastReadEventId,
      lastReadSequence: state.lastReadEventId ? (sequencesByEventId.get(state.lastReadEventId) ?? null) : null,
      lastReadOrdinal: messageCounts.get(state.streamId) ?? 0,
      lastReadAt: state.lastReadAt ? state.lastReadAt.toISOString() : null,
    }))
    await OutboxRepository.insert(client, "stream:read_all", {
      workspaceId,
      authorId: memberId,
      streamIds: updatedStreamIds,
      reads: updatedStreamIds.map((streamId) => ({
        streamId,
        lastReadOrdinal: messageCounts.get(streamId) ?? 0,
      })),
      frontiers,
    })

    return { updatedStreamIds, frontiers }
  }

  async markAllAsRead(
    workspaceId: string,
    memberId: string
  ): Promise<{ updatedStreamIds: string[]; frontiers: StreamReadFrontierSnapshot[] }> {
    return withTransaction(this.pool, async (client) => {
      const memberships = await StreamMemberRepository.list(client, workspaceId, { memberId })

      const streams = await StreamRepository.list(client, workspaceId)
      const workspaceStreamIds = new Set(streams.map((s) => s.id))

      const workspaceMemberships = memberships.filter((m) => workspaceStreamIds.has(m.streamId))
      if (workspaceMemberships.length === 0) return { updatedStreamIds: [], frontiers: [] }

      const streamIds = workspaceMemberships.map((m) => m.streamId)

      return this.advanceStreamsToLatest(client, workspaceId, memberId, streamIds)
    })
  }

  async clearInboxInTransaction(
    client: Querier,
    workspaceId: string,
    userId: string,
    streamIds: string[]
  ): Promise<{ accessibleStreamIds: string[]; clearedStreamIds: string[]; frontiers: StreamReadFrontierSnapshot[] }> {
    const accessibleStreamIds = [...(await listAccessibleStreamIds(client, workspaceId, userId, streamIds))]
    if (accessibleStreamIds.length === 0) return { accessibleStreamIds, clearedStreamIds: [], frontiers: [] }

    await ReadStateRepository.ensureBatchForUpdate(client, workspaceId, userId, accessibleStreamIds)
    const { frontiers } = await this.advanceStreamsToLatest(client, workspaceId, userId, accessibleStreamIds)

    const clearedStreamIds = await releaseInboxHold(client, workspaceId, userId, accessibleStreamIds)

    return { accessibleStreamIds, clearedStreamIds, frontiers }
  }

  async listInboxHeldStreamIds(workspaceId: string, userId: string): Promise<string[]> {
    const held = await ReadStateRepository.listInboxHeldStreamIds(this.pool, workspaceId, userId)
    if (held.length === 0) return []
    return [...(await listAccessibleStreamIds(this.pool, workspaceId, userId, held))]
  }

  async getInboxArrivedAt(
    workspaceId: string,
    userId: string,
    candidateStreamIds: string[]
  ): Promise<Record<string, Date>> {
    return ReadStateRepository.listInboxArrivals(this.pool, workspaceId, userId, candidateStreamIds)
  }

  async getUnreadCounts(
    workspaceId: string,
    memberships: Array<{ streamId: string; memberId: string; lastReadEventId: string | null }>
  ): Promise<Map<string, { unreadCount: number; totalCount: number }>> {
    return StreamEventRepository.countUnreadByStreamBatch(this.pool, workspaceId, memberships)
  }

  async getEffectiveReadState(
    workspaceId: string,
    userId: string,
    streamIds: string[]
  ): Promise<Map<string, EffectiveReadState>> {
    return getEffectiveReadState(this.pool, workspaceId, userId, streamIds)
  }

  async getEffectiveUnreadSummary(
    workspaceId: string,
    streamId: string,
    userId: string
  ): Promise<{ unreadCount: number; totalCount: number }> {
    const effective = await getEffectiveReadState(this.pool, workspaceId, userId, [streamId])
    const counts = await this.getUnreadCounts(workspaceId, [
      { streamId, memberId: userId, lastReadEventId: effective.get(streamId)?.lastReadEventId ?? null },
    ])
    return counts.get(streamId) ?? { unreadCount: 0, totalCount: 0 }
  }

  async getViewerReadState(workspaceId: string, streamId: string, userId: string): Promise<StreamReadState | null> {
    return ReadStateRepository.get(this.pool, workspaceId, streamId, userId)
  }

  async getReadOverlayForMember(
    workspaceId: string,
    memberId: string,
    streamIds: string[]
  ): Promise<Map<string, string[]>> {
    return SparseReadRepository.listOverlayIdsForMember(this.pool, workspaceId, memberId, streamIds)
  }

  async getSequencesByEventIds(workspaceId: string, eventIds: string[]): Promise<Map<string, string>> {
    return StreamEventRepository.getSequencesByEventIds(this.pool, workspaceId, eventIds)
  }

  async getViewerThreads(
    workspaceId: string,
    stream: Stream,
    viewerId: string,
    anchorIds?: string[]
  ): Promise<{
    threadDataMap: Map<string, { threadId: string; replyCount: number }>
    threadSummaryMap: Map<string, ThreadSummary>
  }> {
    const [threadDataMap, threadSummaryMap] = await Promise.all([
      this.getThreadsWithReplyCounts(workspaceId, stream.id, anchorIds),
      this.getThreadSummaries(workspaceId, stream.id, anchorIds),
    ])
    if (stream.type !== StreamTypes.DOC) return { threadDataMap, threadSummaryMap }

    const readable = await listAccessibleStreamIds(
      this.pool,
      workspaceId,
      viewerId,
      [...threadDataMap.values()].map((thread) => thread.threadId)
    )
    const readableThreads = new Map([...threadDataMap].filter(([, thread]) => readable.has(thread.threadId)))
    return {
      threadDataMap: readableThreads,
      threadSummaryMap: new Map([...threadSummaryMap].filter(([anchorId]) => readableThreads.has(anchorId))),
    }
  }

  async getThreadsWithReplyCounts(
    workspaceId: string,
    streamId: string,
    anchorIds?: string[]
  ): Promise<Map<string, { threadId: string; replyCount: number }>> {
    return StreamRepository.findThreadsWithReplyCounts(this.pool, workspaceId, streamId, anchorIds)
  }

  async getThreadSummaries(
    workspaceId: string,
    streamId: string,
    anchorIds?: string[]
  ): Promise<Map<string, ThreadSummary>> {
    return StreamRepository.findThreadSummaries(this.pool, workspaceId, streamId, anchorIds)
  }
}
