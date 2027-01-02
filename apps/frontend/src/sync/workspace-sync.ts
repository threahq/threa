import {
  db,
  getActiveDb,
  type ThreaDatabase,
  type AccountWriteContext,
  type CachedActorCopy,
  type CachedBot,
  type CachedDmPeer,
  type CachedLabel,
  type CachedLabelAssignment,
  type CachedPersona,
  type CachedStream,
  type CachedStreamMembership,
  type CachedStreamReadState,
  type CachedUnreadState,
  type CachedWorkspace,
  type CachedWorkspaceUser,
} from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { rerunWhileOwnerLost } from "@/db/sqlite-mirror/client"
import { getPerfCapture } from "@/lib/perf/capture"
import { mergeConversationByTitleRevision, mergeStreamByRevision } from "@/lib/title-merge"
import { findArchivedAncestor } from "@/lib/streams"
import {
  diffRows,
  diffSingleton,
  effectiveFreshness,
  recordSkippedRowConfirmations,
  removeRowConfirmations,
  semanticEqual,
  SERVER_STAMP_IGNORED_KEYS,
} from "./bootstrap-diff"
import {
  getCachedWorkspaceTables,
  replaceWorkspaceUsersInCache,
  seedWorkspaceCache,
  upsertWorkspaceUserInCache,
} from "@/stores/workspace-store"
import {
  seedAgentActivity,
  upsertAgentSession,
  clearAgentSession,
  removeAgentSession,
  hasAgentSession,
  updateAgentSessionProgress,
  agentActivityStreamContext,
  reconcileAgentActivityFromStreamEvents,
  type AgentActivityStreamContext,
} from "@/stores/agent-activity-store"
import { seedActiveCalls, upsertActiveCall, removeActiveCall } from "@/stores/active-calls-store"
import { decryptAgentSubstepText } from "@/lib/crypto/agent-substep"
import type { CallStartedEventPayload } from "@threahq/types"
import type { SyncEventSource } from "./socket-event-gate"
import type { QueryClient } from "@tanstack/react-query"
import { postClearNotifications } from "@/lib/sw-messages"
import { decodeImages } from "@/hooks/use-preload-images"
import { OTHER_WORKSPACE_ICON_TILES, OWN_WORKSPACE_ICON_TILES, workspaceIconUrls } from "@/lib/workspace-icons"
import { streamKeys } from "@/hooks/use-streams"
import { workspaceKeys } from "@/hooks/use-workspaces"
import type { WorkspaceListResult } from "@/api/workspaces"
import type {
  WorkspaceNameUpdatedPayload,
  WorkspaceIconUpdatedPayload,
  OtherWorkspaceUpdatedPayload,
  ConnectedWorkspace,
  Workspace,
  ActorCopy,
  Stream,
  StreamWithPreview,
  StreamBootstrap,
  StreamEvent,
  User,
  Bot,
  BotSessionStarter,
  BotSessionStarterEventPayload,
  BotRuntimeNoticeEventPayload,
  WorkspaceBootstrap,
  FeatureFlagLayers,
  StreamMember,
  StreamReadFrontier,
  StreamReadFrontierSnapshot,
  UserPreferences,
  SidebarConfig,
  WorkspaceSettings,
  LastMessagePreview,
  Activity,
  AgentSessionStartedPayload,
  AgentSessionProgressPayload,
  AgentSessionSubstepPayload,
  AgentActivityStartedPayload,
  AgentActivityEndedPayload,
  SessionTerminalPayload,
  ActivityCreatedPayload,
  ActivityReadPayload,
  SavedUpsertedPayload,
  SavedDeletedPayload,
  SavedReminderFiredPayload,
  BoardConversationHideChangedPayload,
  BoardStreamMuteChangedPayload,
  SavedSuggestionUpsertedPayload,
  ScheduledMessageUpsertedPayload,
  ScheduledMessageSentPayload,
  ScheduledMessageCancelledPayload,
  ConversationWithStaleness,
  BoardPost,
  LabelUpsertedPayload,
  LabelDeletedPayload,
  EmojiEntry,
  EmojiCreatedPayload,
  EmojiDeletedPayload,
  EmojiImportedPayload,
  LabelAssignedPayload,
  LabelUnassignedPayload,
  DraftUpsertedPayload,
  DraftDeletedPayload,
  PersonaListItem,
  StreamConnectionUpdatedPayload,
  DocListResponse,
  CompanionMode,
  AttachmentAudioSummary,
} from "@threahq/types"
import { toast } from "sonner"
import { stripMarkdownToInline, truncateInline } from "@/lib/markdown/strip"
import { cachedPersonaFromListItem } from "@/lib/personas"
import { persistSavedRows, removeSavedRow, savedKeys } from "@/hooks/use-saved"
import { conversationKeys } from "@/hooks/use-conversations"
import { addIncomingCall, settleIncomingCall } from "@/stores/incoming-call-store"
import type { CallMode } from "@/calls/config"
import { personaKeys } from "@/hooks/use-personas"
import {
  mergeBoardConversation,
  addBoardConversationStream,
  setBoardRootArchived,
  removeBoardConversationsForStream,
} from "@/stores/board-store"
import { putHidden, deleteHidden, putMuted, deleteMuted } from "@/stores/board-exclusions-store"
import { putStreamConnection } from "@/stores/stream-connections-store"
import { activityKeys } from "@/hooks/use-activity"
import { memoKeys } from "@/hooks/use-memos"
import { invitationKeys } from "@/api/invitations"
import { docKeys } from "@/api/docs"
import { savedSuggestionKeys } from "@/hooks/use-saved-suggestions"
import { persistScheduledRows, removeScheduledRow, scheduledKeys } from "@/hooks/use-scheduled"
import { unsharedReferenceKeys } from "@/hooks/use-unshared-references"
import { assignmentToCached, assignmentId } from "@/hooks/use-labels"
import {
  SHAREABLE_SAFETY_STATUSES,
  SUPERVISOR_HELD_PRESENCE_TTL_MS,
  StreamTypes,
  StreamPurposes,
  Visibilities,
  WORKSPACE_PERMISSION_SCOPES,
  normalizeSidebarConfig,
  isOpenVisibility,
  streamCapabilities,
  streamTypeCapabilities,
} from "@threahq/types"
import { workspacesApi } from "@/api/workspaces"
import { hasPermission } from "@/lib/permissions"
import { createBoardCardLoader } from "./board-card-loader"
import { applyStreamBootstrapInCurrentTransaction, updateMessageEvent } from "./stream-sync"
import { deleteStreamSlots, deleteSlotsForStreams } from "@/stores/slot-store"
import { applyDraftDeleted, applyDraftUpserted } from "./draft-sync"
import { muteSources, refreshMutedStreams } from "./muted-streams"
import {
  applyInboxHeld,
  applyStreamActivityOrdinal,
  applyStreamReadOrdinal,
  applyStreamReadSet,
  applyStreamsReadAllOrdinals,
  bootstrapActivityCacheFields,
  dropActivitiesById,
  dropActivitiesForStream,
  mergeBootstrapUnreadFields,
  pruneCounterTouches,
  upsertActivity,
} from "./unread-counters"
import {
  commitCounterMutation,
  commitStreamPreview,
  type CatchUpBatch,
  type CounterMutator,
  type LiveCommitBatch,
} from "./catch-up-batch"
import {
  commitReadAll,
  commitReadStateSnapshot,
  mergeReadStateIntoBootstrapCache,
  putReadStateIdb,
  toStreamReadFrontier,
} from "./read-state"

interface WorkspaceUserPayload {
  id: string
  workspaceId: string
  workosUserId: string
  role: User["role"]
  slug: string
  name: string
  description: string | null
  avatarUrl: string | null
  timezone: string | null
  locale: string | null
  pronouns: string | null
  phone: string | null
  githubUsername: string | null
  statusEmoji: string | null
  statusText: string | null
  statusExpiresAt: string | null
  statusPausesNotifications: boolean
  notificationsPausedUntil: string | null
  notificationsPausedIndefinitely: boolean
  setupCompleted: boolean
  email: string
  joinedAt: string
}

interface StreamDocMovedPayload extends Required<MovedDocSubtree> {
  workspaceId: string
  streamId: string
}

interface StreamPayload {
  workspaceId: string
  streamId: string
  stream: Stream
  dmUserIds?: [string, string]
  onboarding?: true
  threadStreamIds?: string[]
}

interface WorkspaceUserAddedPayload {
  workspaceId: string
  user: WorkspaceUserPayload
}

interface WorkspaceUserRemovedPayload {
  workspaceId: string
  removedUserId: string
}

interface WorkspaceUserUpdatedPayload {
  workspaceId: string
  user: WorkspaceUserPayload
}

interface StreamReadPayload {
  workspaceId: string
  authorId: string
  streamId: string
  lastReadEventId: string
  lastReadSequence?: string
  lastReadOrdinal: number
  readMessageIds?: string[]
  inboxHeld?: boolean
}

interface StreamReadMessagesPayload {
  workspaceId: string
  authorId: string
  streamId: string
  readMessageIds: string[]
  lastReadEventId: string | null
  lastReadSequence: string
  lastReadOrdinal: number
  markedMessageIds?: string[]
}

interface StreamsReadAllPayload {
  workspaceId: string
  authorId: string
  streamIds: string[]
  reads: Array<{ streamId: string; lastReadOrdinal: number }>
  frontiers?: StreamReadFrontierSnapshot[]
}

interface StreamInboxUpdatedPayload {
  workspaceId: string
  authorId: string
  streamIds: string[]
  held: boolean
}

interface StreamReadSetPayload {
  workspaceId: string
  authorId: string
  streamId: string
  lastReadEventId: string | null
  lastReadSequence?: string
  lastReadOrdinal: number
  readMessageIds?: string[]
}

interface StreamNotificationLevelUpdatedPayload {
  workspaceId: string
  authorId: string
  streamId: string
  notificationLevel: StreamMember["notificationLevel"]
}

interface StreamActivityPayload {
  workspaceId: string
  streamId: string
  authorId: string
  sequence?: string
  messageOrdinal: number
  lastMessagePreview: LastMessagePreview
}

interface StreamDisplayNameUpdatedPayload {
  workspaceId: string
  streamId: string
  displayName: string
  source?: Stream["displayNameSource"]
  revision?: number
}

interface StreamMessageCountPayload {
  workspaceId: string
  streamId: string
  messageCount: number
  messageCountRevision: number
}

interface UserPreferencesUpdatedPayload {
  workspaceId: string
  authorId: string
  preferences: UserPreferences
}

interface SidebarConfigUpdatedPayload {
  workspaceId: string
  authorId: string
  sidebarConfig: SidebarConfig
}

interface WorkspaceSettingsUpdatedPayload {
  workspaceId: string
  settings: WorkspaceSettings
}

interface FeatureFlagsUpdatedPayload {
  workspaceId: string
  targetUserId: string
  overrides: Record<string, string>
}

interface FeatureFlagsWorkspaceUpdatedPayload {
  workspaceId: string
  overrides: Record<string, string>
}

function updateBootstrapOrInvalidate(
  queryClient: QueryClient,
  workspaceId: string,
  updater: (old: WorkspaceBootstrap) => WorkspaceBootstrap
): boolean {
  const key = workspaceKeys.bootstrap(workspaceId)
  if (!queryClient.getQueryData(key)) {
    queryClient.invalidateQueries({ queryKey: key })
    return false
  }
  queryClient.setQueryData<WorkspaceBootstrap>(key, (old) => {
    if (!old) return old
    return updater(old)
  })
  return true
}

const latestIconPatch = new Map<string, number>()

async function decodeIconIfLatest(key: string, urls: string[]): Promise<boolean> {
  const call = (latestIconPatch.get(key) ?? 0) + 1
  latestIconPatch.set(key, call)
  if (urls.length > 0) await decodeImages(urls)
  return latestIconPatch.get(key) === call
}

export async function applyWorkspaceIdentity(
  queryClient: QueryClient,
  workspaceId: string,
  patch: Partial<Pick<Workspace, "name" | "iconKey">>
): Promise<void> {
  if (patch.iconKey !== undefined) {
    const urls = workspaceIconUrls([{ workspaceId, iconKey: patch.iconKey }], OWN_WORKSPACE_ICON_TILES)
    if (!(await decodeIconIfLatest(workspaceId, urls))) return
  }
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
    old ? { ...old, workspace: { ...old.workspace, ...patch } } : old
  )
  queryClient.setQueryData<WorkspaceListResult>(workspaceKeys.list(), (old) =>
    old
      ? {
          ...old,
          workspaces: old.workspaces.map((workspace) =>
            workspace.id === workspaceId ? { ...workspace, ...patch } : workspace
          ),
        }
      : old
  )
  await db.workspaces.update(workspaceId, patch)
}

export async function applyOtherWorkspace(
  queryClient: QueryClient,
  workspaceId: string,
  otherWorkspace: ConnectedWorkspace
): Promise<void> {
  const urls = workspaceIconUrls(
    [{ workspaceId: otherWorkspace.id, iconKey: otherWorkspace.iconKey }],
    OTHER_WORKSPACE_ICON_TILES
  )
  if (!(await decodeIconIfLatest(`${workspaceId}/${otherWorkspace.id}`, urls))) return
  const upsert = (workspaces: ConnectedWorkspace[] = []) =>
    workspaces.some((workspace) => workspace.id === otherWorkspace.id)
      ? workspaces.map((workspace) => (workspace.id === otherWorkspace.id ? otherWorkspace : workspace))
      : [...workspaces, otherWorkspace]
  const stored = await db.transaction("rw", db.workspaceMetadata, async () => {
    const row = await db.workspaceMetadata.get(workspaceId)
    if (!row) return false
    await db.workspaceMetadata.update(workspaceId, { otherWorkspaces: upsert(row.otherWorkspaces) })
    return true
  })
  if (!stored) void queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
}

export async function changeCachedCustomEmojis(
  queryClient: QueryClient,
  workspaceId: string,
  { added = [], removedIds = [] }: { added?: EmojiEntry[]; removedIds?: string[] }
): Promise<void> {
  const dropped = new Set([...added.map((emoji) => emoji.id), ...removedIds])
  const patch = (emojis: EmojiEntry[]) => [...emojis.filter((e) => !e.id || !dropped.has(e.id)), ...added]
  updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => ({ ...old, emojis: patch(old.emojis) }))
  await db.transaction("rw", db.workspaceMetadata, async () => {
    const row = await db.workspaceMetadata.get(workspaceId)
    if (!row) return
    await db.workspaceMetadata.update(workspaceId, { emojis: patch(row.emojis as EmojiEntry[]) })
  })
}

function getWorkspaceUsers(bootstrap: WorkspaceBootstrap): User[] {
  return bootstrap.users
}

function withWorkspaceUsers(bootstrap: WorkspaceBootstrap, users: User[]): WorkspaceBootstrap {
  return {
    ...bootstrap,
    users,
  }
}

function toWorkspaceUser(user: WorkspaceUserPayload): User {
  return { ...user }
}
function toWorkspaceBootstrapStream(stream: CachedStream): WorkspaceBootstrap["streams"][number] {
  return {
    id: stream.id,
    workspaceId: stream.workspaceId,
    type: stream.type,
    displayName: stream.displayName,
    slug: stream.slug,
    description: stream.description,
    descriptionJson: stream.descriptionJson,
    visibility: stream.visibility,
    parentStreamId: stream.parentStreamId,
    parentAnchorId: stream.parentAnchorId ?? stream.parentMessageId,
    rootStreamId: stream.rootStreamId,
    replyCount: stream.replyCount,
    lastReplyAt: stream.lastReplyAt,
    companionMode: stream.companionMode,
    companionPersonaId: stream.companionPersonaId,
    memoryMode: stream.memoryMode,
    createdBy: stream.createdBy,
    createdAt: stream.createdAt,
    updatedAt: stream.updatedAt,
    archivedAt: stream.archivedAt,
    originWorkspaceId: stream.originWorkspaceId,
    disconnectedAt: stream.disconnectedAt,
    lastMessagePreview: stream.lastMessagePreview ?? null,
  }
}

function toWorkspaceBootstrapMembership(membership: CachedStreamMembership): StreamMember {
  return {
    streamId: membership.streamId,
    memberId: membership.memberId,
    notificationLevel: membership.notificationLevel,
    joinedAt: membership.joinedAt,
  }
}

function toCachedReadStates(
  workspaceId: string,
  streamReadState: WorkspaceBootstrap["streamReadState"],
  now: number
): CachedStreamReadState[] {
  if (!streamReadState) return []
  return Object.entries(streamReadState).map(([streamId, frontier]) => ({
    id: `${workspaceId}:${streamId}`,
    workspaceId,
    streamId,
    lastReadEventId: frontier.lastReadEventId,
    lastReadSequence: frontier.lastReadSequence,
    lastReadAt: frontier.lastReadAt,
    _cachedAt: now,
  }))
}

function mergeLocalAndServerReadStates(
  localReadStates: CachedStreamReadState[],
  serverRows: CachedStreamReadState[]
): CachedStreamReadState[] {
  const byStreamId = new Map(localReadStates.map((row) => [row.streamId, row]))
  for (const row of serverRows) byStreamId.set(row.streamId, row)
  return Array.from(byStreamId.values())
}

function mergeSidebarStream(
  current: WorkspaceBootstrap["streams"][number] | undefined,
  nextStream: Stream
): WorkspaceBootstrap["streams"][number] {
  const displayName =
    nextStream.type === StreamTypes.DM && nextStream.displayName == null
      ? (current?.displayName ?? null)
      : nextStream.displayName

  return {
    ...(current ?? { lastMessagePreview: null }),
    ...nextStream,
    displayName,
    lastMessagePreview: current?.lastMessagePreview ?? null,
  }
}

function withRefreshedMutes(bootstrap: WorkspaceBootstrap, changedStreamIds: string[]): WorkspaceBootstrap {
  const mutedStreamIds = new Set(bootstrap.mutedStreamIds)
  const refreshed = refreshMutedStreams(
    mutedStreamIds,
    changedStreamIds,
    muteSources(bootstrap.streams, bootstrap.streamMemberships)
  )
  return refreshed.length > 0 ? { ...bootstrap, mutedStreamIds: Array.from(mutedStreamIds) } : bootstrap
}

async function persistRefreshedMutes(workspaceId: string, changedStreamIds: string[]): Promise<void> {
  await db.transaction("rw", [db.streams, db.streamMemberships, db.unreadState], async () => {
    const unread = await db.unreadState.get(workspaceId)
    if (!unread) return
    const [streams, memberships] = await Promise.all([
      db.streams.where("workspaceId").equals(workspaceId).toArray(),
      db.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
    ])
    const mutedStreamIds = new Set(unread.mutedStreamIds)
    const refreshed = refreshMutedStreams(mutedStreamIds, changedStreamIds, muteSources(streams, memberships))
    if (refreshed.length === 0) return
    const now = Date.now()
    await db.unreadState.put({
      ...unread,
      mutedStreamIds: Array.from(mutedStreamIds),
      mutedTouchedAt: { ...unread.mutedTouchedAt, ...Object.fromEntries(refreshed.map((id) => [id, now])) },
      _cachedAt: now,
    })
  })
}

interface ReconnectWorkspaceMergeParams {
  workspaceBootstrap: WorkspaceBootstrap
  successfulStreamBootstraps: Map<string, StreamBootstrap>
  staleStreamIds: Set<string>
  terminalStreamIds: Set<string>
  localStreams: CachedStream[]
  localMemberships: CachedStreamMembership[]
  localReadStates: CachedStreamReadState[]
  localUnreadState?: CachedUnreadState
  fetchStartedAt?: number
}

export function mergeReconnectWorkspaceBootstrap({
  workspaceBootstrap,
  successfulStreamBootstraps,
  staleStreamIds,
  terminalStreamIds,
  localStreams,
  localMemberships,
  localReadStates,
  localUnreadState,
  fetchStartedAt,
}: ReconnectWorkspaceMergeParams): WorkspaceBootstrap {
  const successfulStreamIds = new Set(successfulStreamBootstraps.keys())
  const streamsById = new Map(workspaceBootstrap.streams.map((stream) => [stream.id, stream]))
  const membershipsByStreamId = new Map(
    workspaceBootstrap.streamMemberships.map((membership) => [membership.streamId, membership])
  )
  const readStateOmitted = workspaceBootstrap.streamReadState === undefined
  const readStateByStreamId = new Map<string, StreamReadFrontier>(
    Object.entries(workspaceBootstrap.streamReadState ?? {})
  )
  const localReadStateByStreamId = new Map(localReadStates.map((row) => [row.streamId, row]))
  const unreadCounts = { ...workspaceBootstrap.unreadCounts }
  const messageCounts = { ...workspaceBootstrap.messageCounts }
  const readMessageIds = { ...workspaceBootstrap.readMessageIds }
  const mutedStreamIds = new Set(workspaceBootstrap.mutedStreamIds)
  const inboxHeldStreamIds = new Set(workspaceBootstrap.inboxHeldStreamIds ?? [])
  const inboxArrivedAt = new Map(Object.entries(workspaceBootstrap.inboxArrivedAt ?? {}))
  const localStreamById = new Map(localStreams.map((stream) => [stream.id, stream]))
  const localMembershipByStreamId = new Map(localMemberships.map((membership) => [membership.streamId, membership]))

  const applyLocalCounterOverride = (streamId: string): void => {
    if (!localUnreadState) return
    unreadCounts[streamId] = localUnreadState.unreadCounts[streamId] ?? 0
    const localOrdinal = localUnreadState.latestOrdinals?.[streamId]
    if (localOrdinal !== undefined) {
      messageCounts[streamId] = localOrdinal
    } else {
      delete messageCounts[streamId]
    }
    const localOverlay = localUnreadState.readMessageIds?.[streamId]
    if (localOverlay !== undefined) {
      readMessageIds[streamId] = localOverlay
    } else {
      delete readMessageIds[streamId]
    }
    if (localUnreadState.inboxHeldStreamIds?.includes(streamId)) {
      inboxHeldStreamIds.add(streamId)
    } else {
      inboxHeldStreamIds.delete(streamId)
    }
    const localArrival = localUnreadState.inboxArrivedAt?.[streamId]
    if (localArrival !== undefined) {
      inboxArrivedAt.set(streamId, localArrival)
    } else {
      inboxArrivedAt.delete(streamId)
    }
  }
  const applyLocalMuteOverride = (streamId: string): void => {
    if (!localUnreadState) return
    if (localUnreadState.mutedStreamIds.includes(streamId)) {
      mutedStreamIds.add(streamId)
    } else {
      mutedStreamIds.delete(streamId)
    }
  }

  if (fetchStartedAt !== undefined) {
    const mergeWorkspaceId = workspaceBootstrap.workspace.id
    for (const stream of localStreams) {
      if (effectiveFreshness(mergeWorkspaceId, "streams", stream.id, stream._cachedAt) < fetchStartedAt) continue
      if (successfulStreamIds.has(stream.id)) continue
      if (stream.archivedAt) continue
      streamsById.set(stream.id, toWorkspaceBootstrapStream(stream))
    }

    for (const membership of localMemberships) {
      if (
        effectiveFreshness(mergeWorkspaceId, "streamMemberships", membership.id, membership._cachedAt) < fetchStartedAt
      )
        continue
      if (successfulStreamIds.has(membership.streamId)) continue
      membershipsByStreamId.set(membership.streamId, toWorkspaceBootstrapMembership(membership))
    }

    for (const row of localReadStates) {
      if (effectiveFreshness(mergeWorkspaceId, "streamReadState", row.id, row._cachedAt) < fetchStartedAt) continue
      if (successfulStreamIds.has(row.streamId)) continue
      readStateByStreamId.set(row.streamId, toStreamReadFrontier(row))
    }

    if (localUnreadState) {
      for (const [streamId, touchedAt] of Object.entries(localUnreadState.counterTouchedAt ?? {})) {
        if (touchedAt < fetchStartedAt) continue
        if (successfulStreamIds.has(streamId)) continue
        applyLocalCounterOverride(streamId)
      }
      for (const [streamId, touchedAt] of Object.entries(localUnreadState.mutedTouchedAt ?? {})) {
        if (touchedAt < fetchStartedAt) continue
        if (successfulStreamIds.has(streamId)) continue
        applyLocalMuteOverride(streamId)
      }
    }
  }

  for (const streamId of staleStreamIds) {
    const localStream = localStreamById.get(streamId)
    if (localStream && !localStream.archivedAt) {
      streamsById.set(streamId, toWorkspaceBootstrapStream(localStream))
    }

    const localMembership = localMembershipByStreamId.get(streamId)
    if (localMembership) {
      membershipsByStreamId.set(streamId, toWorkspaceBootstrapMembership(localMembership))
    }

    const localReadState = localReadStateByStreamId.get(streamId)
    if (localReadState) {
      readStateByStreamId.set(streamId, toStreamReadFrontier(localReadState))
    }

    if (localUnreadState) {
      applyLocalCounterOverride(streamId)
      applyLocalMuteOverride(streamId)
    }
  }

  for (const [streamId, bootstrap] of successfulStreamBootstraps) {
    const currentStream = streamsById.get(streamId)
    const localStream = localStreamById.get(streamId)
    streamsById.set(
      streamId,
      mergeSidebarStream(
        currentStream ?? (localStream ? toWorkspaceBootstrapStream(localStream) : undefined),
        bootstrap.stream
      )
    )

    if (bootstrap.membership) {
      membershipsByStreamId.set(streamId, bootstrap.membership)
    } else {
      membershipsByStreamId.delete(streamId)
    }

    if (bootstrap.readState !== undefined) {
      readStateByStreamId.set(
        streamId,
        bootstrap.readState ?? { lastReadEventId: null, lastReadSequence: null, lastReadAt: null }
      )
    }

    unreadCounts[streamId] = bootstrap.unreadCount
    if (bootstrap.messageCount !== undefined) messageCounts[streamId] = bootstrap.messageCount
  }
  refreshMutedStreams(
    mutedStreamIds,
    successfulStreamIds,
    muteSources(streamsById.values(), membershipsByStreamId.values())
  )

  for (const streamId of terminalStreamIds) {
    streamsById.delete(streamId)
    membershipsByStreamId.delete(streamId)
    readStateByStreamId.delete(streamId)
    delete unreadCounts[streamId]
    delete messageCounts[streamId]
    delete readMessageIds[streamId]
    mutedStreamIds.delete(streamId)
    inboxHeldStreamIds.delete(streamId)
    inboxArrivedAt.delete(streamId)
  }

  return {
    ...workspaceBootstrap,
    streams: Array.from(streamsById.values()),
    streamMemberships: Array.from(membershipsByStreamId.values()),
    streamReadState: readStateOmitted ? undefined : Object.fromEntries(readStateByStreamId),
    unreadCounts,
    ...bootstrapActivityCacheFields(workspaceBootstrap),
    messageCounts,
    readMessageIds,
    inboxHeldStreamIds: Array.from(inboxHeldStreamIds),
    inboxArrivedAt: Object.fromEntries(inboxArrivedAt),
    mutedStreamIds: Array.from(mutedStreamIds),
  }
}

function resolveDmPeerUserId(dmUserIds: [string, string] | undefined, currentUserId: string | null): string | null {
  if (!currentUserId || !dmUserIds?.includes(currentUserId)) return null
  return dmUserIds.find((userId) => userId !== currentUserId) ?? null
}

function heartbeatChangesNothingStored(
  stored:
    | (Pick<BotSessionStarter, "runtimeKind" | "lastSeenAt" | "startModel" | "startThinkingLevel"> & {
        modelSuggestions: unknown
        commands: unknown
      })
    | undefined,
  incoming: BotSessionStarter | null
): boolean {
  if (!stored || !incoming) return false
  const sinceStored = Date.parse(incoming.lastSeenAt) - Date.parse(stored.lastSeenAt)
  return (
    sinceStored < SUPERVISOR_HELD_PRESENCE_TTL_MS / 2 &&
    stored.runtimeKind === incoming.runtimeKind &&
    stored.startModel === incoming.startModel &&
    stored.startThinkingLevel === incoming.startThinkingLevel &&
    JSON.stringify(stored.modelSuggestions) === JSON.stringify(incoming.modelSuggestions) &&
    JSON.stringify(stored.commands) === JSON.stringify(incoming.commands)
  )
}

const NOTICE_DETAIL_MAX_CHARS = 280

export function registerWorkspaceSocketHandlers(
  socket: SyncEventSource,
  workspaceId: string,
  queryClient: QueryClient,
  refs: {
    getCurrentStreamId: () => string | undefined
    getCurrentUser: () => { id: string } | null
    subscribeStream: (streamId: string) => void
    refreshWorkspace: () => void
    getCatchUpBatch?: () => CatchUpBatch | null
    getLiveCommitBatch?: () => LiveCommitBatch | null
  }
): () => void {
  const abortController = new AbortController()
  const boardCards = createBoardCardLoader(workspaceId, queryClient, abortController.signal)

  const liveBatch = (): LiveCommitBatch | null => refs.getLiveCommitBatch?.() ?? null

  const commitCounter = (mutate: CounterMutator, streamId?: string): void => {
    const catchUp = refs.getCatchUpBatch?.()
    if (catchUp) {
      catchUp.applyCounter(mutate)
      return
    }
    const live = liveBatch()
    if (live) {
      live.applyCounter(mutate, streamId)
      return
    }
    commitCounterMutation(queryClient, workspaceId, mutate)
  }

  const commitPreview = (streamId: string, preview: LastMessagePreview | null): void => {
    const batch = refs.getCatchUpBatch?.() ?? liveBatch()
    if (batch) {
      batch.setStreamPreview(streamId, preview)
      return
    }
    commitStreamPreview(queryClient, workspaceId, streamId, preview)
  }

  const invalidateActivityFeed = (live: boolean): void => {
    const batch = refs.getCatchUpBatch?.() ?? null
    if (batch) {
      batch.markActivityFeedStale()
      return
    }
    if (live) {
      queryClient.invalidateQueries({ queryKey: activityKeys.list(workspaceId) })
    }
  }

  const handleStreamCreated = async (payload: StreamPayload) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.stream.purpose === StreamPurposes.PERSONA_TEST) return

    let shouldJoinStreamRoom = false
    let shouldCacheStream = payload.stream.visibility !== Visibilities.PRIVATE
    let shouldAddMembership = false
    let shouldAddDmPeer = false
    let currentUserId: string | null = null
    let dmPeerUserId: string | null = null
    let isOwnOnboardingStream = false
    let cachedStream: StreamWithPreview = { ...payload.stream, lastMessagePreview: null }

    const applied = updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const streamExists = old.streams.some((s) => s.id === payload.stream.id)
      const currentUser = refs.getCurrentUser()
      const currentMember = currentUser && getWorkspaceUsers(old).find((u) => u.workosUserId === currentUser.id)
      currentUserId = currentMember?.id ?? null
      const isCreator = Boolean(currentMember && payload.stream.createdBy === currentMember.id)
      isOwnOnboardingStream = Boolean(payload.onboarding && isCreator)
      const isDmParticipant =
        payload.stream.type === StreamTypes.DM &&
        currentUserId !== null &&
        payload.dmUserIds?.includes(currentUserId) === true
      dmPeerUserId = resolveDmPeerUserId(payload.dmUserIds, currentUserId)
      const dmPeerDisplayName =
        dmPeerUserId != null ? (getWorkspaceUsers(old).find((user) => user.id === dmPeerUserId)?.name ?? null) : null
      const incomingCachedStream: StreamWithPreview = {
        ...payload.stream,
        ...(payload.stream.type === StreamTypes.DM && dmPeerDisplayName ? { displayName: dmPeerDisplayName } : {}),
        lastMessagePreview: null,
      }
      const existingStream = old.streams.find((stream) => stream.id === payload.stream.id)
      cachedStream = existingStream ? mergeStreamByRevision(existingStream, incomingCachedStream) : incomingCachedStream
      const hasMembership = old.streamMemberships.some((m: StreamMember) => m.streamId === payload.stream.id)
      shouldAddMembership = Boolean(
        currentUserId &&
        !hasMembership &&
        streamCapabilities(payload.stream).ownMembers &&
        (isCreator || isDmParticipant)
      )
      shouldAddDmPeer = Boolean(
        dmPeerUserId && !old.dmPeers.some((peer) => peer.streamId === payload.stream.id && peer.userId === dmPeerUserId)
      )
      const isPrivate = payload.stream.visibility === Visibilities.PRIVATE
      const hostCached =
        payload.stream.type === StreamTypes.DOC && old.streams.some((s) => s.id === payload.stream.parentStreamId)
      const shouldAddStream =
        !streamExists &&
        (payload.stream.type === StreamTypes.DM ? isDmParticipant : !isPrivate || isCreator || hostCached)

      shouldJoinStreamRoom = hasMembership || shouldAddMembership
      shouldCacheStream =
        payload.stream.type === StreamTypes.DM ? isDmParticipant : !isPrivate || isCreator || hostCached

      const next: WorkspaceBootstrap = {
        ...old,
        streams: shouldAddStream
          ? [...old.streams, { ...cachedStream, lastMessagePreview: null }]
          : old.streams.map((stream) => (stream.id === payload.stream.id ? cachedStream : stream)),
        streamMemberships: shouldAddMembership
          ? [
              ...old.streamMemberships,
              {
                streamId: payload.stream.id,
                memberId: currentUserId!,
                notificationLevel: null,
                joinedAt: payload.stream.createdAt,
              },
            ]
          : old.streamMemberships,
        dmPeers:
          shouldAddDmPeer && dmPeerUserId != null
            ? [...old.dmPeers, { userId: dmPeerUserId, streamId: payload.stream.id }]
            : old.dmPeers,
      }
      return shouldAddMembership ? withRefreshedMutes(next, [payload.stream.id]) : next
    })

    if (applied && shouldJoinStreamRoom) {
      refs.subscribeStream(payload.stream.id)
    }

    await db.transaction("rw", [db.streams, db.streamMemberships, db.dmPeers, db.workspaceMetadata], async () => {
      const now = Date.now()

      if (isOwnOnboardingStream) {
        await db.workspaceMetadata.update(workspaceId, { onboardingStreamId: payload.stream.id })
      }

      if (shouldCacheStream) {
        const existingStream = await db.streams.get([workspaceId, payload.stream.id])
        const mergedStream = existingStream ? mergeStreamByRevision(existingStream, cachedStream) : cachedStream
        await db.streams.put({ ...mergedStream, _cachedAt: now })
      }

      if (shouldAddMembership && currentUserId) {
        await db.streamMemberships.put({
          id: `${workspaceId}:${payload.stream.id}`,
          workspaceId,
          streamId: payload.stream.id,
          memberId: currentUserId,
          notificationLevel: null,
          joinedAt: payload.stream.createdAt,
          _cachedAt: now,
        })
      }

      if (shouldAddDmPeer && dmPeerUserId != null) {
        await db.dmPeers.put({
          id: `${workspaceId}:${payload.stream.id}`,
          workspaceId,
          userId: dmPeerUserId,
          streamId: payload.stream.id,
          _cachedAt: now,
        })
      }
    })
    if (shouldAddMembership) await persistRefreshedMutes(workspaceId, [payload.stream.id])
  }

  const handleStreamUpdated = async (payload: StreamPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const isDmWithNullName = payload.stream.type === StreamTypes.DM && payload.stream.displayName == null

    queryClient.setQueryData<Stream>(streamKeys.detail(workspaceId, payload.stream.id), (old) => {
      if (!old) return payload.stream
      const merged = mergeStreamByRevision(old, payload.stream)
      return isDmWithNullName && old.displayName ? { ...merged, displayName: old.displayName } : merged
    })

    const bootstrapKey = streamKeys.bootstrap(workspaceId, payload.stream.id)
    const disconnectedBefore = queryClient.getQueryData<StreamBootstrap>(bootstrapKey)?.stream.disconnectedAt ?? null
    queryClient.setQueryData<StreamBootstrap>(bootstrapKey, (old) => {
      if (!old) return old
      const merged = mergeStreamByRevision(old.stream, payload.stream)
      const stream =
        isDmWithNullName && old.stream.displayName ? { ...merged, displayName: old.stream.displayName } : merged
      return { ...old, stream }
    })
    const bootstrap = queryClient.getQueryData<StreamBootstrap>(bootstrapKey)
    if (bootstrap && (bootstrap.stream.disconnectedAt ?? null) !== disconnectedBefore) {
      void queryClient.invalidateQueries({ queryKey: bootstrapKey, refetchType: "all" })
    }

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old?.streams) return old
      const exists = old.streams.some((s) => s.id === payload.stream.id)
      if (exists) {
        const isMember = old.streamMemberships?.some((m) => m.streamId === payload.stream.id)
        if (payload.stream.visibility === "private" && !isMember) {
          return { ...old, streams: old.streams.filter((s) => s.id !== payload.stream.id) }
        }
        return {
          ...old,
          streams: old.streams.map((s) =>
            s.id === payload.stream.id
              ? (() => {
                  const merged = mergeStreamByRevision(s, payload.stream)
                  return isDmWithNullName ? { ...merged, displayName: s.displayName } : merged
                })()
              : s
          ),
        }
      }
      if (isOpenVisibility(payload.stream.visibility)) {
        return { ...old, streams: [...old.streams, { ...payload.stream, lastMessagePreview: null }] }
      }
      return old
    })

    await db.transaction("rw", db.streams, async () => {
      const old = await db.streams.get([workspaceId, payload.stream.id])
      if (!old) return
      const merged = mergeStreamByRevision(old, payload.stream)
      await db.streams.put({
        ...merged,
        ...(isDmWithNullName ? { displayName: old.displayName } : {}),
        _cachedAt: Date.now(),
      })
    })
  }

  const invalidateArchivalLists = () => {
    void queryClient.invalidateQueries({ queryKey: docKeys.list(workspaceId) })
    void queryClient.invalidateQueries({ queryKey: streamKeys.archived(workspaceId) })
  }

  const handleStreamArchived = async (payload: StreamPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const descendantIds = payload.threadStreamIds ?? []
    const sealedIds = [payload.stream.id, ...descendantIds]
    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, payload.stream.id), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as StreamBootstrap
      return { ...bootstrap, stream: mergeStreamByRevision(bootstrap.stream, payload.stream) }
    })
    const archivedAt = payload.stream.archivedAt
    if (archivedAt) {
      for (const id of descendantIds) {
        queryClient.setQueryData(streamKeys.bootstrap(workspaceId, id), (old: unknown) => {
          if (!old || typeof old !== "object") return old
          const bootstrap = old as StreamBootstrap
          if (bootstrap.archivedAncestor) return old
          return { ...bootstrap, archivedAncestor: { streamId: payload.stream.id, archivedAt } }
        })
      }
    }

    queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as { streams?: Stream[] }
      if (!bootstrap.streams) return old
      return {
        ...bootstrap,
        streams: bootstrap.streams.filter((s) => !sealedIds.includes(s.id)),
      }
    })

    commitCounter((state) => sealedIds.reduce(dropActivitiesForStream, state))
    invalidateActivityFeed(true)
    invalidateArchivalLists()

    await upsertStreamRow(payload.stream)
    await setBoardRootArchived(workspaceId, sealedIds, true)
  }

  const handleStreamUnarchived = async (payload: StreamPayload) => {
    if (payload.workspaceId !== workspaceId) return
    invalidateArchivalLists()
    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, payload.stream.id), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as StreamBootstrap
      return { ...bootstrap, stream: mergeStreamByRevision(bootstrap.stream, payload.stream) }
    })

    queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as { streams?: Stream[] }
      if (!bootstrap.streams) return old
      if (bootstrap.streams.some((s) => s.id === payload.stream.id)) {
        return {
          ...bootstrap,
          streams: bootstrap.streams.map((s) =>
            s.id === payload.stream.id ? mergeStreamByRevision(s, payload.stream) : s
          ),
        }
      }
      return {
        ...bootstrap,
        streams: [...bootstrap.streams, payload.stream],
      }
    })

    await upsertStreamRow(payload.stream)
    if (await hasArchivedAncestorInCache(workspaceId, payload.stream)) return
    invalidateActivityFeed(true)
    const descendantIds = payload.threadStreamIds ?? []
    for (const id of descendantIds) {
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, id), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as StreamBootstrap
        if (bootstrap.archivedAncestor?.streamId !== payload.stream.id) return old
        return { ...bootstrap, archivedAncestor: null }
      })
    }
    await setBoardRootArchived(workspaceId, [payload.stream.id, ...descendantIds], false)
  }

  let rosterInFlight = false
  let rosterRerun = false
  const rosterWanted = new Set<string>()
  const rosterUnresolved = new Set<string>()

  const cachedRoster = (): User[] | undefined =>
    queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))?.users

  const refreshRosterOnce = async (): Promise<void> => {
    const before = cachedRoster()
    const requested = [...rosterWanted]
    let users: User[]
    try {
      users = await workspacesApi.listUsers(workspaceId)
    } catch (error) {
      console.warn("Failed to fetch the people roster", error)
      return
    }
    if (abortController.signal.aborted) return
    if (cachedRoster() !== before) {
      rosterRerun = true
      return
    }

    const fetchedIds = new Set(users.map((u) => u.id))
    const now = Date.now()
    const merged = await db.transaction("rw", db.workspaceUsers, async () => {
      const existing = await db.workspaceUsers.where("workspaceId").equals(workspaceId).toArray()
      const diff = diffRows(
        byId(existing),
        users.map((user) => ({ ...user, _cachedAt: now }))
      )
      const staleKeys = existing
        .filter((row) => !fetchedIds.has(row.id))
        .map((row): [string, string] => [workspaceId, row.id])
      await db.workspaceUsers.bulkDelete(staleKeys)
      await db.workspaceUsers.bulkPut(diff.toWrite)
      return diff.merged
    })
    if (abortController.signal.aborted) return
    if (cachedRoster() !== before) {
      rosterRerun = true
      return
    }

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => withWorkspaceUsers(old, users))
    replaceWorkspaceUsersInCache(workspaceId, merged)
    for (const id of requested) {
      rosterWanted.delete(id)
      if (!fetchedIds.has(id)) rosterUnresolved.add(id)
    }
  }

  const refreshRoster = async (): Promise<void> => {
    if (abortController.signal.aborted) return
    if (rosterInFlight) {
      rosterRerun = true
      return
    }
    rosterInFlight = true
    try {
      do {
        rosterRerun = false
        await refreshRosterOnce()
      } while (rosterRerun && !abortController.signal.aborted)
    } finally {
      rosterInFlight = false
    }
  }

  const startRosterRefresh = (): void => {
    refreshRoster().catch((error) => console.error("Failed to refresh the people roster", error))
  }

  const getGuestRoster = (): User[] | null => {
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    if (!bootstrap) return null
    if (hasPermission(bootstrap.viewerPermissions, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)) return null
    return getWorkspaceUsers(bootstrap)
  }

  const refreshRosterForUnknown = (roster: User[], userId: string): void => {
    if (rosterUnresolved.has(userId) || roster.some((u) => u.id === userId)) return
    if (rosterInFlight && rosterWanted.has(userId)) return
    rosterWanted.add(userId)
    startRosterRefresh()
  }

  const refreshGuestRosterForUnknown = (userId: string): void => {
    const roster = getGuestRoster()
    if (roster) refreshRosterForUnknown(roster, userId)
  }

  const handleWorkspaceUserAdded = async (payload: WorkspaceUserAddedPayload) => {
    const now = Date.now()
    const { user } = payload

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const users = getWorkspaceUsers(old)
      const incomingUser = toWorkspaceUser(user)
      const updatedUsers = users.some((u) => u.id === user.id) ? users : [...users, incomingUser]

      return withWorkspaceUsers(old, updatedUsers)
    })

    await db.workspaceUsers.put({
      ...toWorkspaceUser(user),
      _cachedAt: now,
    })
  }

  const handleWorkspaceUserRemoved = async (payload: WorkspaceUserRemovedPayload) => {
    queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as WorkspaceBootstrap
      const users = getWorkspaceUsers(bootstrap)
      return withWorkspaceUsers(
        bootstrap,
        users.filter((u) => u.id !== payload.removedUserId)
      )
    })

    await db.workspaceUsers.delete([workspaceId, payload.removedUserId])
  }

  const handleWorkspaceUserUpdated = async (payload: WorkspaceUserUpdatedPayload) => {
    const now = Date.now()
    const { user } = payload

    queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as WorkspaceBootstrap
      const users = getWorkspaceUsers(bootstrap)
      const incomingUser = toWorkspaceUser(user)
      const updatedUsers = users.map((u) => (u.id === user.id ? incomingUser : u))

      return withWorkspaceUsers(bootstrap, updatedUsers)
    })

    const cachedUser = { ...toWorkspaceUser(user), _cachedAt: now }
    await db.workspaceUsers.put(cachedUser)
    upsertWorkspaceUserInCache(workspaceId, cachedUser)
  }

  const handleStreamRead = async (payload: StreamReadPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const current = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    const hadActivity = (current?.activityCounts[payload.streamId] ?? 0) > 0

    commitCounter((state) =>
      applyStreamReadOrdinal(
        state,
        payload.streamId,
        payload.lastReadOrdinal,
        payload.readMessageIds,
        payload.inboxHeld
      )
    )

    const existingFrontier = current?.streamReadState?.[payload.streamId]
    const sequenceLess = payload.lastReadSequence === undefined
    const advanceFrontier = {
      lastReadEventId: payload.lastReadEventId,
      lastReadSequence: payload.lastReadSequence ?? null,
      lastReadAt: new Date().toISOString(),
    }
    if (!sequenceLess || existingFrontier === undefined) {
      const advanceSeq = advanceFrontier.lastReadSequence != null ? BigInt(advanceFrontier.lastReadSequence) : null
      const existingSeq = existingFrontier?.lastReadSequence != null ? BigInt(existingFrontier.lastReadSequence) : null
      if (existingSeq == null || advanceSeq == null || advanceSeq >= existingSeq) {
        mergeReadStateIntoBootstrapCache(queryClient, workspaceId, payload.streamId, advanceFrontier)
        queryClient.setQueryData<import("@threahq/types").StreamBootstrap | undefined>(
          streamKeys.bootstrap(workspaceId, payload.streamId),
          (old) => (old ? { ...old, readState: advanceFrontier } : old)
        )
      }
    }

    await db.transaction("rw", [db.streamReadState], async () => {
      const now = Date.now()
      const existingRow = await db.streamReadState.get(`${workspaceId}:${payload.streamId}`)
      if (!sequenceLess || existingRow === undefined) {
        const rowSeq = advanceFrontier.lastReadSequence != null ? BigInt(advanceFrontier.lastReadSequence) : null
        const storedSeq = existingRow?.lastReadSequence != null ? BigInt(existingRow.lastReadSequence) : null
        if (storedSeq == null || rowSeq == null || rowSeq >= storedSeq) {
          await putReadStateIdb(workspaceId, payload.streamId, advanceFrontier, now)
        }
      }
    })

    invalidateActivityFeed(hadActivity)

    postClearNotifications(workspaceId, payload.streamId)
  }

  const handleStreamReadSet = async (payload: StreamReadSetPayload) => {
    if (payload.workspaceId !== workspaceId) return

    commitCounter((state) =>
      applyStreamReadSet(state, payload.streamId, payload.lastReadOrdinal, payload.readMessageIds)
    )

    const current = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    const existingFrontier = current?.streamReadState?.[payload.streamId]
    const frontier = {
      lastReadEventId: payload.lastReadEventId,
      lastReadSequence: payload.lastReadSequence ?? existingFrontier?.lastReadSequence ?? null,
      lastReadAt: new Date().toISOString(),
    }
    mergeReadStateIntoBootstrapCache(queryClient, workspaceId, payload.streamId, frontier)
    queryClient.setQueryData<import("@threahq/types").StreamBootstrap | undefined>(
      streamKeys.bootstrap(workspaceId, payload.streamId),
      (old) => (old ? { ...old, readState: frontier } : old)
    )

    await db.transaction("rw", [db.streamReadState], async () => {
      const now = Date.now()
      const existingRow = await db.streamReadState.get(`${workspaceId}:${payload.streamId}`)
      await putReadStateIdb(
        workspaceId,
        payload.streamId,
        {
          lastReadEventId: payload.lastReadEventId,
          lastReadSequence: payload.lastReadSequence ?? existingRow?.lastReadSequence ?? null,
          lastReadAt: new Date().toISOString(),
        },
        now
      )
    })
  }

  const handleStreamReadMessages = (payload: StreamReadMessagesPayload) => {
    if (payload.workspaceId !== workspaceId) return

    commitReadStateSnapshot(
      queryClient,
      workspaceId,
      {
        streamId: payload.streamId,
        readMessageIds: payload.readMessageIds,
        lastReadEventId: payload.lastReadEventId,
        lastReadSequence: payload.lastReadSequence,
        lastReadOrdinal: payload.lastReadOrdinal,
        markedMessageIds: payload.markedMessageIds,
      },
      commitCounter
    )

    postClearNotifications(workspaceId, payload.streamId)
  }

  const handleStreamReadAll = async (payload: StreamsReadAllPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const batch = refs.getCatchUpBatch?.() ?? liveBatch()
    if (batch) {
      batch.applyCounter((state) => applyStreamsReadAllOrdinals(state, payload.reads))
      batch.applyReadAllFrontiers(payload.frontiers)
    } else {
      await commitReadAll(queryClient, workspaceId, payload.reads, payload.frontiers)
    }

    await db.transaction("rw", [db.streamReadState], async () => {
      const now = Date.now()
      const rowIds = payload.streamIds.map((streamId) => `${workspaceId}:${streamId}`)
      const rows = (await db.streamReadState.bulkGet(rowIds)).filter((row) => row !== undefined)
      if (rows.length > 0) await db.streamReadState.bulkPut(rows.map((row) => ({ ...row, _cachedAt: now })))
    })

    invalidateActivityFeed(true)

    for (const streamId of payload.streamIds) postClearNotifications(workspaceId, streamId)
  }

  const handleStreamInboxUpdated = (payload: StreamInboxUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    commitCounter((state) => applyInboxHeld(state, payload.streamIds, payload.held))
  }

  const handleStreamNotificationLevelUpdated = async (payload: StreamNotificationLevelUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      return withRefreshedMutes(
        {
          ...old,
          streamMemberships: old.streamMemberships.map((membership) =>
            membership.streamId === payload.streamId
              ? { ...membership, notificationLevel: payload.notificationLevel }
              : membership
          ),
        },
        [payload.streamId]
      )
    })

    queryClient.setQueryData<import("@threahq/types").StreamBootstrap | undefined>(
      streamKeys.bootstrap(workspaceId, payload.streamId),
      (old) => {
        if (!old?.membership) return old
        return {
          ...old,
          membership: { ...old.membership, notificationLevel: payload.notificationLevel },
        }
      }
    )

    await db.transaction("rw", [db.streamMemberships, db.streams, db.unreadState], async () => {
      const membershipId = `${workspaceId}:${payload.streamId}`
      const membership = await db.streamMemberships.get(membershipId)
      if (membership) {
        await db.streamMemberships.put({
          ...membership,
          notificationLevel: payload.notificationLevel,
          _cachedAt: Date.now(),
        })
      }
      await persistRefreshedMutes(workspaceId, [payload.streamId])
    })
  }

  const handleStreamActivity = (payload: StreamActivityPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const stopActivityApply = getPerfCapture().time("stream.activityApply")
    try {
      if (payload.lastMessagePreview.authorType === "user") refreshGuestRosterForUnknown(payload.authorId)
      const isViewingStream = refs.getCurrentStreamId() === payload.streamId

      if (!isViewingStream) {
        queryClient.invalidateQueries({
          queryKey: streamKeys.bootstrap(workspaceId, payload.streamId),
          type: "active",
        })
      }

      commitPreview(payload.streamId, payload.lastMessagePreview)

      const old = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
      if (!old) return
      const isMember = old.streamMemberships.some((m: StreamMember) => m.streamId === payload.streamId)
      if (!isMember && !isViewingStream) return
      const currentUser = refs.getCurrentUser()
      const currentMember = currentUser && getWorkspaceUsers(old).find((u) => u.workosUserId === currentUser.id)
      const isOwnMessage = Boolean(currentMember && payload.authorId === currentMember.id)

      commitCounter(
        (state) =>
          applyStreamActivityOrdinal(state, payload.streamId, payload.messageOrdinal, {
            isOwnMessage,
            createdAt: payload.lastMessagePreview.createdAt,
          }),
        payload.streamId
      )
    } finally {
      stopActivityApply()
    }
  }

  const resolveStreamAnchor = async (streamId: string): Promise<AgentActivityStreamContext | null> => {
    const stream = await db.streams.get([workspaceId, streamId])
    if (!stream) return null
    return agentActivityStreamContext(stream)
  }

  let agentActivityQueue = Promise.resolve()
  const enqueueAgentActivity = (task: () => void | Promise<void>): Promise<void> => {
    const run = agentActivityQueue.then(task)
    agentActivityQueue = run.catch((error) => {
      console.error("Failed to update sidebar agent activity", error)
    })
    return run
  }

  const handleAgentSessionStartedActivity = (payload: { workspaceId: string; streamId: string; event: StreamEvent }) =>
    enqueueAgentActivity(async () => {
      if (payload.workspaceId !== workspaceId) return
      const inner = payload.event.payload as AgentSessionStartedPayload
      const anchor = await resolveStreamAnchor(payload.streamId)
      if (!anchor) return
      upsertAgentSession(workspaceId, {
        sessionId: inner.sessionId,
        streamId: payload.streamId,
        rootStreamId: anchor.rootStreamId,
        parentAnchorId: anchor.parentAnchorId,
        triggerMessageId: inner.triggerMessageId,
        personaName: inner.personaName,
        startedAt: inner.startedAt,
      })
    })

  const handleAgentSessionProgressActivity = (payload: AgentSessionProgressPayload) =>
    enqueueAgentActivity(async () => {
      if (payload.workspaceId !== workspaceId) return
      if (hasAgentSession(workspaceId, payload.sessionId)) {
        updateAgentSessionProgress(workspaceId, payload.sessionId, {
          stepCount: payload.stepCount,
          messageCount: payload.messageCount,
          currentStepType: payload.currentStepType,
        })
        return
      }
      const anchor = await resolveStreamAnchor(payload.streamId)
      upsertAgentSession(workspaceId, {
        sessionId: payload.sessionId,
        streamId: payload.streamId,
        rootStreamId: anchor?.rootStreamId ?? payload.streamId,
        parentAnchorId: anchor?.parentAnchorId ?? payload.parentMessageId ?? null,
        triggerMessageId: payload.triggerMessageId,
        personaName: payload.personaName,
        startedAt: new Date().toISOString(),
        currentStepType: payload.currentStepType,
        stepCount: payload.stepCount,
        messageCount: payload.messageCount,
      })
    })

  const handleAgentActivityStarted = (payload: AgentActivityStartedPayload) =>
    enqueueAgentActivity(async () => {
      const anchor = await resolveStreamAnchor(payload.threadStreamId)
      upsertAgentSession(workspaceId, {
        sessionId: payload.sessionId,
        streamId: payload.threadStreamId,
        rootStreamId: anchor?.rootStreamId ?? payload.threadStreamId,
        parentAnchorId: anchor?.parentAnchorId ?? payload.parentMessageId ?? null,
        triggerMessageId: payload.triggerMessageId,
        personaName: payload.personaName,
        startedAt: new Date().toISOString(),
      })
    })

  const appliedSubstepAt = new Map<string, string>()

  const applySubstepText = (sessionId: string, text: string, updatedAt: string): void => {
    const applied = appliedSubstepAt.get(sessionId)
    if (applied !== undefined && updatedAt <= applied) return
    appliedSubstepAt.set(sessionId, updatedAt)
    updateAgentSessionProgress(workspaceId, sessionId, { substep: text })
  }

  const handleAgentSessionSubstep = async (payload: AgentSessionSubstepPayload): Promise<void> => {
    if (!hasAgentSession(workspaceId, payload.sessionId)) return
    const plaintext = payload.substep
    if (typeof plaintext === "string" && plaintext) {
      await enqueueAgentActivity(() => applySubstepText(payload.sessionId, plaintext, payload.updatedAt))
      return
    }
    if (typeof payload.ciphertext !== "string" || !payload.envelope) return
    const userId = refs.getCurrentUser()?.id
    if (!userId) return
    const text = await decryptAgentSubstepText(
      { streamId: payload.streamId, ciphertext: payload.ciphertext, envelope: payload.envelope },
      { workspaceId, userId }
    )
    if (!text) return
    await enqueueAgentActivity(() => applySubstepText(payload.sessionId, text, payload.updatedAt))
  }

  const handleAgentActivityEnded = (payload: AgentActivityEndedPayload) =>
    enqueueAgentActivity(() => {
      appliedSubstepAt.delete(payload.sessionId)
      clearAgentSession(workspaceId, payload.sessionId)
    })

  const handleAgentSessionEndedActivity = (payload: SessionTerminalPayload) =>
    enqueueAgentActivity(() => {
      if (payload.workspaceId !== workspaceId) return
      const { sessionId } = payload.event.payload
      appliedSubstepAt.delete(sessionId)
      removeAgentSession(workspaceId, sessionId)
    })

  const handleStreamDisplayNameUpdated = async (payload: StreamDisplayNameUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await mergeIntoStreamCaches(queryClient, workspaceId, payload.streamId, {
      displayName: payload.displayName,
      displayNameSource: payload.source,
      displayNameRevision: payload.revision,
    })
  }

  const handleStreamMessageCount = async (payload: StreamMessageCountPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await mergeIntoStreamCaches(
      queryClient,
      workspaceId,
      payload.streamId,
      { messageCount: payload.messageCount, messageCountRevision: payload.messageCountRevision },
      liveBatch()
    )
  }

  const handleStreamMemberAdded = async (payload: {
    workspaceId: string
    streamId: string
    memberId: string
    stream: Stream
    event: StreamEvent
    bot?: Bot
  }) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.stream.purpose === StreamPurposes.PERSONA_TEST) return
    let shouldSubscribeStream = false
    let hostArrived = false
    let addedOwnMembership = false

    const guestRoster = getGuestRoster()
    if (guestRoster) {
      const currentUser = refs.getCurrentUser()
      const currentMember = currentUser && guestRoster.find((u) => u.workosUserId === currentUser.id)
      if (currentMember && payload.memberId === currentMember.id) startRosterRefresh()
      else if (payload.event.actorType !== "bot") {
        rosterUnresolved.delete(payload.memberId)
        refreshRosterForUnknown(guestRoster, payload.memberId)
      }
    }

    if (payload.bot) {
      const bot = payload.bot
      updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
        const exists = old.bots?.some((b) => b.id === bot.id)
        if (exists) return old
        return { ...old, bots: [...(old.bots ?? []), bot] }
      })
      await db.bots.put({ ...bot, _cachedAt: Date.now() })
    }

    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, payload.streamId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as { members?: StreamMember[]; botMemberIds?: string[] }

      if (payload.event.actorType === "bot") {
        const botMemberIds = bootstrap.botMemberIds ?? []
        if (botMemberIds.includes(payload.memberId)) return old
        return { ...bootstrap, botMemberIds: [...botMemberIds, payload.memberId] }
      }

      if (!bootstrap.members) return old
      const exists = bootstrap.members.some((m: StreamMember) => m.memberId === payload.memberId)
      if (exists) return old
      return {
        ...bootstrap,
        members: [
          ...bootstrap.members,
          {
            streamId: payload.streamId,
            memberId: payload.memberId,
            notificationLevel: null,
            joinedAt: new Date().toISOString(),
          },
        ],
      }
    })

    const writes: Promise<unknown>[] = []
    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const currentUser = refs.getCurrentUser()
      const currentMember = currentUser && getWorkspaceUsers(old).find((u) => u.workosUserId === currentUser.id)
      if (!currentMember || payload.memberId !== currentMember.id) return old
      shouldSubscribeStream = true

      const membershipExists = old.streamMemberships.some((m: StreamMember) => m.streamId === payload.streamId)
      const streamExists = old.streams?.some((s) => s.id === payload.streamId)
      hostArrived = !streamExists

      if (!membershipExists) {
        addedOwnMembership = true
        const now = Date.now()
        writes.push(
          db.streamMemberships.put({
            id: `${workspaceId}:${payload.streamId}`,
            workspaceId,
            streamId: payload.streamId,
            memberId: payload.memberId,
            notificationLevel: null,
            joinedAt: new Date().toISOString(),
            _cachedAt: now,
          })
        )
      }
      if (!streamExists) {
        writes.push(db.streams.put({ ...payload.stream, _cachedAt: Date.now() }))
      }

      const next: WorkspaceBootstrap = {
        ...old,
        streamMemberships: membershipExists
          ? old.streamMemberships
          : [
              ...old.streamMemberships,
              {
                streamId: payload.streamId,
                memberId: payload.memberId,
                notificationLevel: null,
                joinedAt: new Date().toISOString(),
              },
            ],
        streams: streamExists ? old.streams : [...(old.streams ?? []), { ...payload.stream, lastMessagePreview: null }],
      }
      return addedOwnMembership ? withRefreshedMutes(next, [payload.streamId]) : next
    })

    if (shouldSubscribeStream) {
      refs.subscribeStream(payload.streamId)
    }
    if (hostArrived && streamTypeCapabilities(payload.stream.type).hostsDocs) {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
      invalidateActivityFeed(true)
    }
    await Promise.all(writes)
    if (addedOwnMembership) await persistRefreshedMutes(workspaceId, [payload.streamId])
  }

  const handleStreamMemberJoined = (payload: { workspaceId: string; streamId: string; event: StreamEvent }) => {
    if (payload.workspaceId !== workspaceId || !payload.event.actorId) return
    rosterUnresolved.delete(payload.event.actorId)
    refreshGuestRosterForUnknown(payload.event.actorId)
  }

  const pruneUnreadableStreams = async (
    isUnreadable: (stream: { id: string; rootStreamId?: string | null }) => boolean
  ) => {
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    const candidates = [
      ...(bootstrap?.streams ?? []),
      ...(bootstrap?.archivedStreams ?? []),
      ...(await db.streams.where("workspaceId").equals(workspaceId).toArray()),
    ]
    const unreadableIds = new Set(candidates.filter(isUnreadable).map((s) => s.id))
    if (unreadableIds.size === 0) return
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (current) =>
      current
        ? {
            ...current,
            streams: current.streams?.filter((s) => !unreadableIds.has(s.id)),
            archivedStreams: current.archivedStreams?.filter((s) => !unreadableIds.has(s.id)),
          }
        : current
    )
    commitCounter((state) => {
      const dropped = [...unreadableIds].reduce(dropActivitiesForStream, state)
      const unreadCounts = Object.fromEntries(
        Object.entries(dropped.unreadCounts).filter(([streamId]) => !unreadableIds.has(streamId))
      )
      return { ...dropped, unreadCounts }
    })
    queryClient.setQueriesData<Activity[]>({ queryKey: activityKeys.list(workspaceId) }, (old) =>
      old?.filter((a) => !a.streamId || !unreadableIds.has(a.streamId))
    )
    invalidateActivityFeed(true)
    await Promise.all(
      [...unreadableIds].flatMap((streamId) => [
        db.streams.delete([workspaceId, streamId]),
        db.streamReadState.delete(`${workspaceId}:${streamId}`),
        deleteStreamSlots(db, workspaceId, streamId),
      ])
    )
  }

  const handleStreamDocMoved = async (payload: StreamDocMovedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const { doc, movedStreamIds } = payload
    const movedIds = new Set(movedStreamIds)
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    if (!bootstrap) return

    if (!bootstrap.streams.some((s) => s.id === doc.rootStreamId)) {
      queryClient.setQueryData<DocListResponse>(docKeys.list(workspaceId), (old) =>
        old ? { ...old, docs: old.docs.filter((item) => !movedIds.has(item.id)) } : old
      )
      await pruneUnreadableStreams((s) => movedIds.has(s.id))
      refs.refreshWorkspace()
      void queryClient.invalidateQueries({ queryKey: docKeys.list(workspaceId) })
      return
    }

    await applyDocMove(queryClient, workspaceId, payload)
  }

  const handleStreamMemberRemoved = async (payload: { workspaceId: string; streamId: string; memberId: string }) => {
    if (payload.workspaceId !== workspaceId) return

    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, payload.streamId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as { members?: StreamMember[]; botMemberIds?: string[] }

      const next: Record<string, unknown> = { ...bootstrap }
      let changed = false

      if (bootstrap.members) {
        const filtered = bootstrap.members.filter((m: StreamMember) => m.memberId !== payload.memberId)
        if (filtered.length !== bootstrap.members.length) {
          next.members = filtered
          changed = true
        }
      }

      if (bootstrap.botMemberIds) {
        const filtered = bootstrap.botMemberIds.filter((id) => id !== payload.memberId)
        if (filtered.length !== bootstrap.botMemberIds.length) {
          next.botMemberIds = filtered
          changed = true
        }
      }

      return changed ? next : old
    })

    const old = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    if (!old) return
    const currentUser = refs.getCurrentUser()
    const currentMember = currentUser && getWorkspaceUsers(old).find((u) => u.workosUserId === currentUser.id)
    if (!currentMember || payload.memberId !== currentMember.id) return

    const removedStream = old.streams?.find((s) => s.id === payload.streamId)
    const shouldRemoveFromSidebar = removedStream?.visibility === "private" && removedStream.type !== StreamTypes.THREAD
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (current) =>
      current
        ? {
            ...current,
            streamMemberships: current.streamMemberships.filter((m: StreamMember) => m.streamId !== payload.streamId),
          }
        : current
    )

    await Promise.all([
      db.streamMemberships.delete(`${workspaceId}:${payload.streamId}`),
      ...(shouldRemoveFromSidebar
        ? [pruneUnreadableStreams((s) => s.id === payload.streamId || s.rootStreamId === payload.streamId)]
        : []),
      ...(shouldRemoveFromSidebar ? [removeBoardConversationsForStream(workspaceId, payload.streamId)] : []),
    ])
  }

  const handleUserPreferencesUpdated = async (payload: UserPreferencesUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      return {
        ...old,
        userPreferences: payload.preferences,
      }
    })

    await db.userPreferences.put({
      ...payload.preferences,
      id: workspaceId,
      workspaceId,
      _cachedAt: Date.now(),
    })
  }

  const handleSidebarConfigUpdated = async (payload: SidebarConfigUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const config = normalizeSidebarConfig(payload.sidebarConfig)

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      return { ...old, sidebarConfig: config }
    })

    await db.sidebarConfigs.put({
      id: workspaceId,
      workspaceId,
      config,
      _cachedAt: Date.now(),
    })
  }

  const handleWorkspaceSettingsUpdated = (payload: WorkspaceSettingsUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => ({ ...old, workspaceSettings: payload.settings }))
  }

  const handleWorkspaceNameUpdated = async (payload: WorkspaceNameUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await applyWorkspaceIdentity(queryClient, workspaceId, { name: payload.name })
  }

  const handleWorkspaceIconUpdated = async (payload: WorkspaceIconUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await applyWorkspaceIdentity(queryClient, workspaceId, { iconKey: payload.iconKey })
  }

  const handleOtherWorkspaceUpdated = async (payload: OtherWorkspaceUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await applyOtherWorkspace(queryClient, workspaceId, payload.otherWorkspace)
  }

  const patchFeatureFlagLayers = async (nextLayers: (old: WorkspaceBootstrap) => FeatureFlagLayers) => {
    const patched = updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => ({
      ...old,
      featureFlags: nextLayers(old),
    }))
    if (!patched) return
    const layers = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))?.featureFlags
    if (layers) await db.workspaceMetadata.update(workspaceId, { featureFlags: layers })
  }

  const handleFeatureFlagsUpdated = async (payload: FeatureFlagsUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await patchFeatureFlagLayers((old) => ({ workspace: old.featureFlags?.workspace ?? {}, user: payload.overrides }))
  }

  const handleFeatureFlagsWorkspaceUpdated = async (payload: FeatureFlagsWorkspaceUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await patchFeatureFlagLayers((old) => ({ workspace: payload.overrides, user: old.featureFlags?.user ?? {} }))
  }

  const handleBotCreated = async (payload: { workspaceId: string; bot: Bot }) => {
    if (payload.workspaceId !== workspaceId) return

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const exists = old.bots?.some((b) => b.id === payload.bot.id)
      if (exists) return old
      return { ...old, bots: [...(old.bots ?? []), payload.bot] }
    })

    await db.bots.put({ ...payload.bot, _cachedAt: Date.now() })
  }

  const handleBotUpdated = async (payload: { workspaceId: string; bot: Bot }) => {
    if (payload.workspaceId !== workspaceId) return

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const exists = old.bots?.some((b) => b.id === payload.bot.id)
      if (exists) {
        return { ...old, bots: (old.bots ?? []).map((b) => (b.id === payload.bot.id ? payload.bot : b)) }
      }
      return { ...old, bots: [...(old.bots ?? []), payload.bot] }
    })

    await db.bots.put({ ...payload.bot, _cachedAt: Date.now() })
  }

  const handleSessionStarter = async (payload: BotSessionStarterEventPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const metadata = await db.workspaceMetadata.get(workspaceId)
    const stored = metadata?.sessionStarters?.find((starter) => starter.botId === payload.botId)
    if (heartbeatChangesNothingStored(stored, payload.starter)) return
    const replaceStarter = (starters: BotSessionStarter[] = []) => {
      const others = starters.filter((starter) => starter.botId !== payload.botId)
      return payload.starter ? [...others, payload.starter] : others
    }
    queryClient.setQueryData<WorkspaceBootstrap>(
      workspaceKeys.bootstrap(workspaceId),
      (old) => old && { ...old, sessionStarters: replaceStarter(old.sessionStarters) }
    )
    await db.workspaceMetadata.update(workspaceId, (row) => {
      row.sessionStarters = replaceStarter(row.sessionStarters)
    })
  }

  const handleBotRuntimeNotice = async (payload: BotRuntimeNoticeEventPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const name = (await db.bots.get(payload.botId))?.name ?? "Your agent"
    const id = `bot-runtime-notice:${payload.streamId}:${payload.notice}`
    if (payload.notice === "missing_session_link") {
      toast.error(`${name} isn't connected here and missed your message. Send it again once it is.`, { id })
      return
    }
    toast.error(`${name} couldn't start. Send your message again to retry.`, {
      id,
      description: payload.detail
        ? truncateInline(stripMarkdownToInline(payload.detail), NOTICE_DETAIL_MAX_CHARS)
        : undefined,
    })
  }

  const handleActorCopyUpserted = async (payload: { workspaceId: string; actorCopy: ActorCopy }) => {
    if (payload.workspaceId !== workspaceId) return

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const copies = old.actorCopies ?? []
      const exists = copies.some((c) => c.id === payload.actorCopy.id)
      return {
        ...old,
        actorCopies: exists
          ? copies.map((c) => (c.id === payload.actorCopy.id ? payload.actorCopy : c))
          : [...copies, payload.actorCopy],
      }
    })

    await db.actorCopies.put({ ...payload.actorCopy, _cachedAt: Date.now() })
  }

  const handleAgentConfigUpdated = async (payload: {
    workspaceId: string
    agentId: string
    persona: PersonaListItem
  }) => {
    if (payload.workspaceId !== workspaceId) return

    const { id, slug, name, description, avatarEmoji, avatarUrl, model, status } = payload.persona
    const patch = { slug, name, description, avatarEmoji, avatarUrl, model, status }
    const synthesized = cachedPersonaFromListItem(payload.persona, workspaceId)
    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const personas = old.personas ?? []
      if (personas.some((persona) => persona.id === id)) {
        return { ...old, personas: personas.map((persona) => (persona.id === id ? { ...persona, ...patch } : persona)) }
      }
      return { ...old, personas: [...personas, synthesized] }
    })
    const existing = await db.personas.get([workspaceId, id])
    if (existing) await db.personas.update([workspaceId, id], { ...patch, _cachedAt: Date.now() })
    else await db.personas.put(synthesized)

    queryClient.invalidateQueries({ queryKey: personaKeys.config(workspaceId, payload.agentId) })
    queryClient.invalidateQueries({ queryKey: personaKeys.list(workspaceId) })
  }

  const handleActivityCreated = (payload: ActivityCreatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const a = payload.activity
    const held: Activity = {
      id: a.id,
      workspaceId: payload.workspaceId,
      userId: payload.targetUserId,
      activityType: a.activityType,
      streamId: a.streamId,
      messageId: a.messageId,
      actorId: a.actorId,
      actorType: a.actorType,
      context: a.context,
      readAt: null,
      createdAt: a.createdAt,
      isSelf: a.isSelf,
      emoji: a.emoji ?? null,
    }
    commitCounter((state) => upsertActivity(state, held), a.streamId)

    invalidateActivityFeed(true)
  }

  const handleActivityRead = (payload: ActivityReadPayload) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.activityIds.length === 0) return

    commitCounter((state) => dropActivitiesById(state, payload.activityIds))
    invalidateActivityFeed(true)

    for (const streamId of new Set(payload.streamIds)) postClearNotifications(workspaceId, streamId)
  }

  const handleMemoCreated = (payload: { workspaceId: string; memoId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: memoKeys.searches(workspaceId) })
  }

  const handleInvitationChanged = (payload: { workspaceId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: invitationKeys.list(workspaceId) })
  }

  const attachmentPatchesAwaitingRefetch = new Map<
    string,
    Array<(payload: Record<string, unknown>) => Record<string, unknown>>
  >()

  const refetchThenReplayAttachmentPatches = async (streamId: string, messageId: string) => {
    await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId), type: "active" })
    const patches = attachmentPatchesAwaitingRefetch.get(messageId) ?? []
    attachmentPatchesAwaitingRefetch.delete(messageId)
    await updateMessageEvent(workspaceId, streamId, messageId, (payload) =>
      patches.reduce((current, patch) => patch(current), payload)
    )
  }

  const patchCachedMessageAttachment = async (
    streamId: string,
    messageId: string,
    attachmentId: string,
    transform: (a: Record<string, unknown>) => Record<string, unknown>
  ) => {
    const updatePayload = (p: Record<string, unknown>) => {
      if (!Array.isArray(p.attachments)) return p
      const attachments = p.attachments as Array<Record<string, unknown>>
      const updatedAttachments = attachments.map((a) => (a.id === attachmentId ? transform(a) : a))
      return { ...p, attachments: updatedAttachments }
    }

    const pending = liveBatch()?.settle(streamId)
    if (pending) await pending
    const queuedBeforeWrite = attachmentPatchesAwaitingRefetch.get(messageId)
    queuedBeforeWrite?.push(updatePayload)
    const patched = await updateMessageEvent(workspaceId, streamId, messageId, updatePayload)
    const queuedDuringWrite = queuedBeforeWrite ? undefined : attachmentPatchesAwaitingRefetch.get(messageId)
    queuedDuringWrite?.push(updatePayload)
    if (!patched && !queuedBeforeWrite && !queuedDuringWrite) {
      attachmentPatchesAwaitingRefetch.set(messageId, [updatePayload])
      void refetchThenReplayAttachmentPatches(streamId, messageId).catch((error) =>
        console.error("Failed to replay attachment updates after a refetch", error)
      )
    }

    queryClient.setQueryData<StreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId), (old) => {
      if (!old) return old
      return {
        ...old,
        events: old.events.map((event) => {
          const eventPayload = event.payload as { messageId?: string } & Record<string, unknown>
          if (event.eventType !== "message_created" || eventPayload.messageId !== messageId) {
            return event
          }
          return { ...event, payload: updatePayload(eventPayload) }
        }),
      }
    })
  }

  const handleAttachmentTranscoded = async (payload: {
    workspaceId: string
    attachmentId: string
    processingStatus: string
    streamId?: string
    messageId?: string
  }) => {
    if (payload.workspaceId !== workspaceId) return
    if (!payload.streamId || !payload.messageId) return
    await patchCachedMessageAttachment(payload.streamId, payload.messageId, payload.attachmentId, (a) => ({
      ...a,
      processingStatus: payload.processingStatus,
    }))
  }

  const handleAttachmentThumbnailed = async (payload: {
    workspaceId: string
    attachmentId: string
    width: number
    height: number
    streamId?: string
    messageId?: string
  }) => {
    if (payload.workspaceId !== workspaceId) return
    if (!payload.streamId || !payload.messageId) return
    await patchCachedMessageAttachment(payload.streamId, payload.messageId, payload.attachmentId, (a) => ({
      ...a,
      width: payload.width,
      height: payload.height,
    }))
  }

  const handleAttachmentAudioProcessed = async (payload: {
    workspaceId: string
    attachmentId: string
    streamId?: string
    messageId?: string
    audio: AttachmentAudioSummary
  }) => {
    if (payload.workspaceId !== workspaceId) return
    if (!payload.streamId || !payload.messageId) return
    await patchCachedMessageAttachment(payload.streamId, payload.messageId, payload.attachmentId, (a) => ({
      ...a,
      audio: payload.audio,
    }))
  }

  const handleAttachmentUploadStatusChanged = async (payload: {
    workspaceId: string
    attachmentId: string
    uploadStatus: string
    safetyStatus: string
    streamId: string
    messageId: string
  }) => {
    if (payload.workspaceId !== workspaceId) return
    if (!payload.streamId || !payload.messageId) return
    const settledSafe = (SHAREABLE_SAFETY_STATUSES as readonly string[]).includes(payload.safetyStatus)
    await patchCachedMessageAttachment(payload.streamId, payload.messageId, payload.attachmentId, (a) => {
      const { safetyStatus: _safety, uploadStatus: _upload, ...rest } = a
      return settledSafe ? rest : { ...rest, safetyStatus: payload.safetyStatus, uploadStatus: payload.uploadStatus }
    })
  }

  const handleSavedUpserted = async (payload: SavedUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await persistSavedRows(workspaceId, [payload.saved])
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "done") })
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "archived") })
  }

  const handleSavedDeleted = async (payload: SavedDeletedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await removeSavedRow(payload.savedId)
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "done") })
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "archived") })
  }

  const handleBoardHideChanged = async (payload: BoardConversationHideChangedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.active)
      await putHidden(workspaceId, payload.conversationId, payload.hiddenAt ? Date.parse(payload.hiddenAt) : Date.now())
    else await deleteHidden(workspaceId, payload.conversationId)
  }

  const handleBoardMuteChanged = async (payload: BoardStreamMuteChangedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.active) await putMuted(workspaceId, payload.streamId)
    else await deleteMuted(workspaceId, payload.streamId)
  }

  const handleStreamConnectionUpdated = async (payload: StreamConnectionUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await putStreamConnection(workspaceId, payload.connection)
    void queryClient.invalidateQueries({
      queryKey: streamKeys.bootstrap(workspaceId, payload.connection.streamId),
      refetchType: "all",
    })
  }

  const handleSavedReminderFired = async (payload: SavedReminderFiredPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await persistSavedRows(workspaceId, [payload.saved])
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
  }

  const handleSavedSuggestionUpserted = (payload: SavedSuggestionUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: savedSuggestionKeys.list(workspaceId, "suggested") })
  }

  const handleScheduledUpserted = async (payload: ScheduledMessageUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const cmid = payload.scheduled.clientMessageId
    if (cmid) {
      const stale = await db.scheduledMessages
        .where("workspaceId")
        .equals(workspaceId)
        .filter((row) => row._localOnly === true && row.id !== payload.scheduled.id && row.clientMessageId === cmid)
        .toArray()
      if (stale.length > 0) {
        await db.scheduledMessages.bulkDelete(stale.map((row) => row.id))
      }
    }
    await persistScheduledRows([payload.scheduled])
    queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
  }

  const handleScheduledSent = async (payload: ScheduledMessageSentPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await persistScheduledRows([payload.scheduled])
    queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
    queryClient.invalidateQueries({ queryKey: unsharedReferenceKeys.list(workspaceId) })
  }

  const handleScheduledCancelled = async (payload: ScheduledMessageCancelledPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await removeScheduledRow(payload.scheduledId)
    queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
  }

  const handleEmojiCreated = async (payload: EmojiCreatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await changeCachedCustomEmojis(queryClient, workspaceId, { added: [payload.emoji] })
  }

  const handleEmojiImported = async (payload: EmojiImportedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await changeCachedCustomEmojis(queryClient, workspaceId, { added: payload.emojis })
  }

  const handleEmojiDeleted = async (payload: EmojiDeletedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    await changeCachedCustomEmojis(queryClient, workspaceId, { removedIds: [payload.emojiId] })
  }

  const handleLabelUpserted = async (payload: LabelUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const { label } = payload
    const now = Date.now()

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const labels = old.labels ?? []
      const exists = labels.some((l) => l.id === label.id)
      return {
        ...old,
        labels: exists ? labels.map((l) => (l.id === label.id ? label : l)) : [...labels, label],
      }
    })

    await db.labels.put({ ...label, _cachedAt: now })
  }

  const handleLabelDeleted = async (payload: LabelDeletedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const { labelId } = payload

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => ({
      ...old,
      labels: (old.labels ?? []).filter((l) => l.id !== labelId),
      labelAssignments: (old.labelAssignments ?? []).filter((a) => a.labelId !== labelId),
    }))

    await db.transaction("rw", [db.labels, db.labelAssignments], async () => {
      await db.labels.delete(labelId)
      const assignmentIds = await db.labelAssignments.where("labelId").equals(labelId).primaryKeys()
      if (assignmentIds.length > 0) {
        await db.labelAssignments.bulkDelete(assignmentIds as string[])
      }
    })
  }

  const sameAssignment = (
    a: { labelId: string; resourceType: string; resourceId: string; userId: string },
    b: { labelId: string; resourceType: string; resourceId: string; userId: string }
  ) =>
    a.labelId === b.labelId &&
    a.resourceType === b.resourceType &&
    a.resourceId === b.resourceId &&
    a.userId === b.userId

  const handleLabelAssigned = async (payload: LabelAssignedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const { assignment } = payload

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const assignments = old.labelAssignments ?? []
      const exists = assignments.some((a) => sameAssignment(a, assignment))
      return {
        ...old,
        labelAssignments: exists
          ? assignments.map((a) => (sameAssignment(a, assignment) ? assignment : a))
          : [...assignments, assignment],
      }
    })

    await db.labelAssignments.put(assignmentToCached(assignment))
  }

  const handleLabelUnassigned = async (payload: LabelUnassignedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    const { labelId, resourceType, resourceId, userId } = payload

    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => ({
      ...old,
      labelAssignments: (old.labelAssignments ?? []).filter(
        (a) => !sameAssignment(a, { labelId, resourceType, resourceId, userId })
      ),
    }))

    await db.labelAssignments.delete(assignmentId(workspaceId, resourceType, resourceId, labelId, userId))
  }

  const handleDraftUpserted = async (payload: DraftUpsertedPayload) => {
    await applyDraftUpserted(payload, workspaceId)
  }

  const handleDraftDeleted = async (payload: DraftDeletedPayload) => {
    await applyDraftDeleted(payload, workspaceId)
  }

  const handleConversationUpserted = async (payload: {
    workspaceId: string
    conversation: ConversationWithStaleness
    settlingMessageIds?: string[]
  }) => {
    if (payload.workspaceId !== workspaceId) return
    boardCards.heard(payload.conversation.id, payload.conversation.updatedAt)
    await mergeBoardConversation(
      workspaceId,
      payload.conversation.id,
      payload.conversation,
      payload.settlingMessageIds
    ).then((merged) => {
      if (merged) return
      boardCards.load(payload.conversation.id, payload.conversation.updatedAt)
      const boardPostKey = conversationKeys.boardPost(workspaceId, payload.conversation.id)
      const cached = queryClient.getQueryData<BoardPost>(boardPostKey)
      const memberIds =
        cached && new Set([...payload.conversation.messageIds, ...payload.conversation.secondaryMessageIds])
      if (cached && memberIds && (!cached.openingMessage || memberIds.has(cached.openingMessage.id))) {
        queryClient.setQueryData<BoardPost>(boardPostKey, (prev) =>
          prev
            ? {
                ...prev,
                conversation: mergeConversationByTitleRevision(prev.conversation, payload.conversation),
                recentMessages: prev.recentMessages.filter((m) => memberIds.has(m.id)),
                settlingMessageIds: payload.settlingMessageIds ?? prev.settlingMessageIds,
              }
            : prev
        )
      } else {
        queryClient.invalidateQueries({ queryKey: boardPostKey })
      }
    })
  }

  const handleCallInvitationCreated = (payload: {
    workspaceId: string
    attemptId: string
    callId: string
    streamId: string
    inviter: { id: string; name: string | null }
    mode: string
    expiresAt: string
  }) => {
    if (payload.workspaceId !== workspaceId) return
    addIncomingCall({
      attemptId: payload.attemptId,
      callId: payload.callId,
      workspaceId: payload.workspaceId,
      streamId: payload.streamId,
      inviterId: payload.inviter.id,
      inviterName: payload.inviter.name,
      mode: payload.mode as CallMode,
      expiresAtMs: Date.parse(payload.expiresAt),
    })
  }

  const handleCallInvitationSettled = (payload: { workspaceId: string; attemptId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    settleIncomingCall(payload.attemptId)
  }

  const handleCallStarted = (payload: {
    workspaceId: string
    streamId: string
    callId: string
    event: StreamEvent
  }) => {
    if (payload.workspaceId !== workspaceId) return
    const inner = payload.event.payload as CallStartedEventPayload
    upsertActiveCall(workspaceId, {
      callId: payload.callId,
      streamId: payload.streamId,
      rootStreamId: payload.streamId,
      mode: inner.mode,
      participantCount: 1,
    })
  }

  const handleCallEnded = (payload: { workspaceId: string; callId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    removeActiveCall(workspaceId, payload.callId)
  }

  const handleConversationMessageAssigned = async (payload: {
    workspaceId: string
    streamId: string
    conversationId: string
  }) => {
    if (payload.workspaceId !== workspaceId) return
    await addBoardConversationStream(workspaceId, payload.conversationId, payload.streamId)
  }

  socket.on("stream:created", handleStreamCreated)
  socket.on("stream:updated", handleStreamUpdated)
  socket.on("stream:archived", handleStreamArchived)
  socket.on("stream:unarchived", handleStreamUnarchived)
  socket.on("workspace_user:added", handleWorkspaceUserAdded)
  socket.on("workspace_user:removed", handleWorkspaceUserRemoved)
  socket.on("workspace_user:updated", handleWorkspaceUserUpdated)
  socket.on("stream:read", handleStreamRead)
  socket.on("stream:read_set", handleStreamReadSet)
  socket.on("stream:read_messages", handleStreamReadMessages)
  socket.on("stream:read_all", handleStreamReadAll)
  socket.on("stream:inbox_updated", handleStreamInboxUpdated)
  socket.on("stream:notification_level_updated", handleStreamNotificationLevelUpdated)
  socket.on("stream:activity", handleStreamActivity)
  socket.on("agent_session:started", handleAgentSessionStartedActivity)
  socket.on("agent_session:progress", handleAgentSessionProgressActivity)
  socket.on("agent_session:activity_started", handleAgentActivityStarted)
  socket.on("agent_session:substep", handleAgentSessionSubstep)
  socket.on("agent_session:activity_ended", handleAgentActivityEnded)
  socket.on("agent_session:completed", handleAgentSessionEndedActivity)
  socket.on("agent_session:failed", handleAgentSessionEndedActivity)
  socket.on("agent_session:deleted", handleAgentSessionEndedActivity)
  socket.on("stream:display_name_updated", handleStreamDisplayNameUpdated)
  socket.on("stream:message_count", handleStreamMessageCount)
  socket.on("stream:member_added", handleStreamMemberAdded)
  socket.on("stream:member_joined", handleStreamMemberJoined)
  socket.on("stream:member_removed", handleStreamMemberRemoved)
  socket.on("stream:doc_moved", handleStreamDocMoved)
  socket.on("user_preferences:updated", handleUserPreferencesUpdated)
  socket.on("sidebar_config:updated", handleSidebarConfigUpdated)
  socket.on("workspace_settings:updated", handleWorkspaceSettingsUpdated)
  socket.on("workspace:name_updated", handleWorkspaceNameUpdated)
  socket.on("workspace:icon_updated", handleWorkspaceIconUpdated)
  socket.on("workspace:other_workspace_updated", handleOtherWorkspaceUpdated)
  socket.on("feature_flags:updated", handleFeatureFlagsUpdated)
  socket.on("feature_flags:workspace_updated", handleFeatureFlagsWorkspaceUpdated)
  socket.on("bot:created", handleBotCreated)
  socket.on("bot:updated", handleBotUpdated)
  socket.on("bot_runtime:session_starter", handleSessionStarter)
  socket.on("bot_runtime:notice", handleBotRuntimeNotice)
  socket.on("actor_copy:upserted", handleActorCopyUpserted)
  socket.on("agent_config:updated", handleAgentConfigUpdated)
  socket.on("activity:created", handleActivityCreated)
  socket.on("activity:read", handleActivityRead)
  socket.on("memo:created", handleMemoCreated)
  socket.on("invitation:sent", handleInvitationChanged)
  socket.on("invitation:accepted", handleInvitationChanged)
  socket.on("invitation:revoked", handleInvitationChanged)
  socket.on("invitation:link-created", handleInvitationChanged)
  socket.on("invitation:link-claimed", handleInvitationChanged)
  socket.on("saved:upserted", handleSavedUpserted)
  socket.on("saved:deleted", handleSavedDeleted)
  socket.on("saved_reminder:fired", handleSavedReminderFired)
  socket.on("board:conversation_hide_changed", handleBoardHideChanged)
  socket.on("board:stream_mute_changed", handleBoardMuteChanged)
  socket.on("stream_connection:updated", handleStreamConnectionUpdated)
  socket.on("saved_suggestion:upserted", handleSavedSuggestionUpserted)
  socket.on("scheduled_message:upserted", handleScheduledUpserted)
  socket.on("scheduled_message:sent", handleScheduledSent)
  socket.on("scheduled_message:cancelled", handleScheduledCancelled)
  socket.on("attachment:transcoded", handleAttachmentTranscoded)
  socket.on("attachment:upload_status_changed", handleAttachmentUploadStatusChanged)
  socket.on("attachment:thumbnailed", handleAttachmentThumbnailed)
  socket.on("attachment:audio_processed", handleAttachmentAudioProcessed)
  socket.on("emoji:created", handleEmojiCreated)
  socket.on("emoji:imported", handleEmojiImported)
  socket.on("emoji:deleted", handleEmojiDeleted)
  socket.on("label:created", handleLabelUpserted)
  socket.on("label:updated", handleLabelUpserted)
  socket.on("label:deleted", handleLabelDeleted)
  socket.on("label:assigned", handleLabelAssigned)
  socket.on("label:unassigned", handleLabelUnassigned)
  socket.on("draft:upserted", handleDraftUpserted)
  socket.on("draft:deleted", handleDraftDeleted)
  socket.on("conversation:created", handleConversationUpserted)
  socket.on("conversation:updated", handleConversationUpserted)
  socket.on("conversation:message_assigned", handleConversationMessageAssigned)
  socket.on("call:invitation_created", handleCallInvitationCreated)
  socket.on("call:invitation_settled", handleCallInvitationSettled)
  socket.on("stream:call_started", handleCallStarted)
  socket.on("stream:call_ended", handleCallEnded)

  return () => {
    abortController.abort()
    socket.off("stream:created", handleStreamCreated)
    socket.off("stream:updated", handleStreamUpdated)
    socket.off("stream:archived", handleStreamArchived)
    socket.off("stream:unarchived", handleStreamUnarchived)
    socket.off("workspace_user:added", handleWorkspaceUserAdded)
    socket.off("workspace_user:removed", handleWorkspaceUserRemoved)
    socket.off("workspace_user:updated", handleWorkspaceUserUpdated)
    socket.off("stream:read", handleStreamRead)
    socket.off("stream:read_set", handleStreamReadSet)
    socket.off("stream:read_messages", handleStreamReadMessages)
    socket.off("stream:read_all", handleStreamReadAll)
    socket.off("stream:inbox_updated", handleStreamInboxUpdated)
    socket.off("stream:notification_level_updated", handleStreamNotificationLevelUpdated)
    socket.off("stream:activity", handleStreamActivity)
    socket.off("agent_session:started", handleAgentSessionStartedActivity)
    socket.off("agent_session:progress", handleAgentSessionProgressActivity)
    socket.off("agent_session:activity_started", handleAgentActivityStarted)
    socket.off("agent_session:substep", handleAgentSessionSubstep)
    socket.off("agent_session:activity_ended", handleAgentActivityEnded)
    socket.off("agent_session:completed", handleAgentSessionEndedActivity)
    socket.off("agent_session:failed", handleAgentSessionEndedActivity)
    socket.off("agent_session:deleted", handleAgentSessionEndedActivity)
    socket.off("stream:display_name_updated", handleStreamDisplayNameUpdated)
    socket.off("stream:message_count", handleStreamMessageCount)
    socket.off("stream:member_added", handleStreamMemberAdded)
    socket.off("stream:member_joined", handleStreamMemberJoined)
    socket.off("stream:member_removed", handleStreamMemberRemoved)
    socket.off("stream:doc_moved", handleStreamDocMoved)
    socket.off("user_preferences:updated", handleUserPreferencesUpdated)
    socket.off("sidebar_config:updated", handleSidebarConfigUpdated)
    socket.off("workspace_settings:updated", handleWorkspaceSettingsUpdated)
    socket.off("workspace:name_updated", handleWorkspaceNameUpdated)
    socket.off("workspace:icon_updated", handleWorkspaceIconUpdated)
    socket.off("workspace:other_workspace_updated", handleOtherWorkspaceUpdated)
    socket.off("feature_flags:updated", handleFeatureFlagsUpdated)
    socket.off("feature_flags:workspace_updated", handleFeatureFlagsWorkspaceUpdated)
    socket.off("bot:created", handleBotCreated)
    socket.off("bot:updated", handleBotUpdated)
    socket.off("bot_runtime:session_starter", handleSessionStarter)
    socket.off("bot_runtime:notice", handleBotRuntimeNotice)
    socket.off("actor_copy:upserted", handleActorCopyUpserted)
    socket.off("agent_config:updated", handleAgentConfigUpdated)
    socket.off("activity:created", handleActivityCreated)
    socket.off("activity:read", handleActivityRead)
    socket.off("memo:created", handleMemoCreated)
    socket.off("invitation:sent", handleInvitationChanged)
    socket.off("invitation:accepted", handleInvitationChanged)
    socket.off("invitation:revoked", handleInvitationChanged)
    socket.off("invitation:link-created", handleInvitationChanged)
    socket.off("invitation:link-claimed", handleInvitationChanged)
    socket.off("saved:upserted", handleSavedUpserted)
    socket.off("saved:deleted", handleSavedDeleted)
    socket.off("saved_reminder:fired", handleSavedReminderFired)
    socket.off("board:conversation_hide_changed", handleBoardHideChanged)
    socket.off("board:stream_mute_changed", handleBoardMuteChanged)
    socket.off("stream_connection:updated", handleStreamConnectionUpdated)
    socket.off("saved_suggestion:upserted", handleSavedSuggestionUpserted)
    socket.off("scheduled_message:upserted", handleScheduledUpserted)
    socket.off("scheduled_message:sent", handleScheduledSent)
    socket.off("scheduled_message:cancelled", handleScheduledCancelled)
    socket.off("attachment:transcoded", handleAttachmentTranscoded)
    socket.off("attachment:upload_status_changed", handleAttachmentUploadStatusChanged)
    socket.off("attachment:thumbnailed", handleAttachmentThumbnailed)
    socket.off("attachment:audio_processed", handleAttachmentAudioProcessed)
    socket.off("emoji:created", handleEmojiCreated)
    socket.off("emoji:imported", handleEmojiImported)
    socket.off("emoji:deleted", handleEmojiDeleted)
    socket.off("label:created", handleLabelUpserted)
    socket.off("label:updated", handleLabelUpserted)
    socket.off("label:deleted", handleLabelDeleted)
    socket.off("label:assigned", handleLabelAssigned)
    socket.off("label:unassigned", handleLabelUnassigned)
    socket.off("draft:upserted", handleDraftUpserted)
    socket.off("draft:deleted", handleDraftDeleted)
    socket.off("conversation:created", handleConversationUpserted)
    socket.off("conversation:updated", handleConversationUpserted)
    socket.off("conversation:message_assigned", handleConversationMessageAssigned)
    socket.off("call:invitation_created", handleCallInvitationCreated)
    socket.off("call:invitation_settled", handleCallInvitationSettled)
    socket.off("stream:call_started", handleCallStarted)
    socket.off("stream:call_ended", handleCallEnded)
  }
}

async function hasArchivedAncestorInCache(workspaceId: string, stream: Stream): Promise<boolean> {
  if (!stream.parentStreamId) return false
  const rows = await db.streams.where("workspaceId").equals(workspaceId).toArray()
  const byId = new Map(rows.map((row) => [row.id, row]))
  return findArchivedAncestor(stream, (id) => byId.get(id)).sealedBy !== null
}

async function mergeIntoStreamCaches(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string,
  incoming: Partial<Stream> | ((cached: Partial<Stream>) => Partial<Stream>),
  liveWrites?: LiveCommitBatch | null
): Promise<void> {
  const merge = <T extends Partial<Stream>>(old: T): T =>
    mergeStreamByRevision(old, typeof incoming === "function" ? incoming(old) : incoming)
  queryClient.setQueryData(streamKeys.detail(workspaceId, streamId), (old: unknown) => {
    if (!old || typeof old !== "object") return old
    return merge(old as Stream)
  })

  queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
    if (!old || typeof old !== "object") return old
    const bootstrap = old as { stream?: Stream }
    if (!bootstrap.stream) return old
    return { ...old, stream: merge(bootstrap.stream) }
  })

  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old?.streams) return old
    const mergeRow = <T extends Partial<Stream>>(s: T): T => (s.id === streamId ? merge(s) : s)
    return { ...old, streams: old.streams.map(mergeRow), archivedStreams: old.archivedStreams?.map(mergeRow) }
  })

  const write = async () => {
    const old = await db.streams.get([workspaceId, streamId])
    if (!old) return
    await db.streams.update([workspaceId, streamId], { ...merge(old), _cachedAt: Date.now() })
  }
  await (liveWrites
    ? liveWrites.persistStreamWrite(streamId, [db.streams], write)
    : db.transaction("rw", [db.streams], write))
}

export interface MovedDocSubtree {
  doc: Stream
  movedStreamIds: string[]
  threadCompanion?: { companionMode: CompanionMode; companionPersonaId: string | null }
}

export async function applyDocMove(
  queryClient: QueryClient,
  workspaceId: string,
  move: MovedDocSubtree
): Promise<void> {
  const { doc, movedStreamIds, threadCompanion } = move
  const rootFields = { rootStreamId: doc.rootStreamId, visibility: doc.visibility, memoryMode: doc.memoryMode }
  const threadFields = { ...rootFields, ...threadCompanion }

  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
    old && !old.streams.some((s) => s.id === doc.id)
      ? { ...old, streams: [...old.streams, { ...doc, lastMessagePreview: null }] }
      : old
  )
  await upsertStreamRow(doc)
  await Promise.all(
    movedStreamIds.map((id) =>
      mergeIntoStreamCaches(queryClient, workspaceId, id, (cached) => {
        if (id === doc.id) return doc
        return cached.type === StreamTypes.THREAD ? threadFields : rootFields
      })
    )
  )
  void queryClient.invalidateQueries({ queryKey: docKeys.list(workspaceId) })
}

async function upsertStreamRow(stream: Stream): Promise<void> {
  await db.transaction("rw", db.streams, async () => {
    const now = Date.now()
    const old = await db.streams.get([stream.workspaceId, stream.id])
    await db.streams.put(
      old
        ? { ...mergeStreamByRevision(old, stream), _cachedAt: now }
        : { ...stream, lastMessagePreview: null, _cachedAt: now }
    )
  })
}

function byId<T extends { id: string }>(rows: T[]): Map<string, T> {
  return new Map(rows.map((row) => [row.id, row]))
}

function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  return Array.from(byId(rows).values())
}

export interface AppliedWorkspaceBootstrap {
  bootstrap: WorkspaceBootstrap
  anyChanged: boolean
}

type BootstrapRowCoveredField =
  | "workspace"
  | "users"
  | "streams"
  | "streamMemberships"
  | "dmPeers"
  | "personas"
  | "bots"
  | "actorCopies"
  | "labels"
  | "labelAssignments"
  | "emojis"
  | "userPreferences"

type BootstrapNonRowField = Exclude<keyof WorkspaceBootstrap, BootstrapRowCoveredField>

const BOOTSTRAP_NON_ROW_FIELDS = [
  "syncHead",
  "archivedStreams",
  "activeAgentSessions",
  "activeCalls",
  "sessionStarters",
  "sessionOnlyBotIds",
  "emojiWeights",
  "commands",
  "configuredToolCategories",
  "featureFlags",
  "sidebarConfig",
  "streamReadState",
  "unreadCounts",
  "unreadActivities",
  "unreadActivityCount",
  "activityCounts",
  "mentionCounts",
  "messageCounts",
  "readMessageIds",
  "inboxHeldStreamIds",
  "inboxArrivedAt",
  "onboardingStreamId",
  "mutedStreamIds",
  "boardViews",
  "invitations",
  "viewerPermissions",
  "viewerIsPlatformAdmin",
  "workspaceSettings",
  "analytics",
  "otherWorkspaces",
] as const satisfies readonly BootstrapNonRowField[]

type UnclassifiedBootstrapField = Exclude<BootstrapNonRowField, (typeof BOOTSTRAP_NON_ROW_FIELDS)[number]>
const _bootstrapFieldsExhaustive: UnclassifiedBootstrapField extends never ? true : false = true
void _bootstrapFieldsExhaustive

export function bootstrapNonRowFieldsEqual(a: WorkspaceBootstrap, b: WorkspaceBootstrap): boolean {
  return BOOTSTRAP_NON_ROW_FIELDS.every((field) =>
    field === "workspaceSettings"
      ? semanticEqual(a[field], b[field], SERVER_STAMP_IGNORED_KEYS)
      : semanticEqual(a[field], b[field])
  )
}

function reuseIfUnchanged<T>(previous: T[] | undefined, merged: T[], writeCount: number, tableDeleted: number): T[] {
  return writeCount === 0 && tableDeleted === 0 && previous !== undefined && previous.length === merged.length
    ? previous
    : merged
}

interface TableDeletions {
  streams: number
  users: number
  memberships: number
  readStates: number
  dmPeers: number
  personas: number
  bots: number
  actorCopies: number
  labels: number
  labelAssignments: number
  total: number
}

const NO_TABLE_DELETIONS: TableDeletions = {
  streams: 0,
  users: 0,
  memberships: 0,
  readStates: 0,
  dmPeers: 0,
  personas: 0,
  bots: 0,
  actorCopies: 0,
  labels: 0,
  labelAssignments: 0,
  total: 0,
}

function mapArchivedStreamRows(
  archivedStreams: Stream[],
  existingByStreamId: Map<string, CachedStream>,
  now: number
): CachedStream[] {
  return archivedStreams.map((s) => {
    const existing = existingByStreamId.get(s.id)
    return { ...(existing ? mergeStreamByRevision(existing, s) : s), _cachedAt: now }
  })
}

export function applyWorkspaceBootstrap(
  workspaceId: string,
  bootstrap: WorkspaceBootstrap,
  fetchStartedAt?: number,
  account: AccountWriteContext = { generation: getAccountGeneration(), database: getActiveDb() }
): Promise<AppliedWorkspaceBootstrap> {
  return rerunWhileOwnerLost(() => applyWorkspaceBootstrapOnce(workspaceId, bootstrap, fetchStartedAt, account))
}

async function applyWorkspaceBootstrapOnce(
  workspaceId: string,
  bootstrap: WorkspaceBootstrap,
  fetchStartedAt: number | undefined,
  account: AccountWriteContext
): Promise<AppliedWorkspaceBootstrap> {
  if (getAccountGeneration() !== account.generation) return { anyChanged: false, bootstrap }
  const db = account.database
  const now = Date.now()
  const capture = getPerfCapture()

  const membershipByStream = new Map(bootstrap.streamMemberships.map((sm) => [sm.streamId, sm]))

  let effectiveSidebarConfig = bootstrap.sidebarConfig

  let effectiveUnread = mergeBootstrapUnreadFields(bootstrap, undefined, fetchStartedAt)

  let effectiveReadStateMap = bootstrap.streamReadState
  let seedReadStates: CachedStreamReadState[] | undefined

  let rowsWritten = 0
  let rowsSkipped = 0

  const workspaceRow = { ...bootstrap.workspace, _cachedAt: now }
  const userRows = bootstrap.users.map((u) => ({ ...u, _cachedAt: now }))
  const membershipRows = bootstrap.streamMemberships.map((sm) => ({
    ...sm,
    id: `${workspaceId}:${sm.streamId}`,
    workspaceId,
    _cachedAt: now,
  }))
  const dmPeerRows = bootstrap.dmPeers.map((dp) => ({
    ...dp,
    id: `${workspaceId}:${dp.streamId}`,
    workspaceId,
    _cachedAt: now,
  }))
  const personaRows = bootstrap.personas.map((p) => ({ ...p, workspaceId, _cachedAt: now }))
  const botRows = bootstrap.bots.map((b) => ({ ...b, workspaceId, _cachedAt: now }))
  const actorCopyRows = (bootstrap.actorCopies ?? []).map((c) => ({ ...c, workspaceId, _cachedAt: now }))
  const labelRows = bootstrap.labels.map((l) => ({ ...l, _cachedAt: now }))
  const labelAssignmentRows = bootstrap.labelAssignments.map(assignmentToCached)
  const metadataRow = {
    id: workspaceId,
    workspaceId,
    emojis: bootstrap.emojis,
    emojiWeights: bootstrap.emojiWeights,
    commands: bootstrap.commands,
    configuredToolCategories: bootstrap.configuredToolCategories,
    featureFlags: bootstrap.featureFlags,
    onboardingStreamId: bootstrap.onboardingStreamId ?? null,
    otherWorkspaces: bootstrap.otherWorkspaces,
    sessionStarters: bootstrap.sessionStarters,
    sessionOnlyBotIds: bootstrap.sessionOnlyBotIds,
    viewerPermissions: bootstrap.viewerPermissions,
    _cachedAt: now,
  }

  let mergedWorkspace: CachedWorkspace = workspaceRow
  let mergedUsers: CachedWorkspaceUser[] = userRows
  let mergedStreams: CachedStream[] = []
  let mergedMemberships: CachedStreamMembership[] = membershipRows
  let mergedDmPeers: CachedDmPeer[] = dmPeerRows
  let mergedPersonas: CachedPersona[] = personaRows
  let mergedBots: CachedBot[] = botRows
  let mergedActorCopies: CachedActorCopy[] = actorCopyRows
  let mergedLabels: CachedLabel[] = labelRows
  let mergedLabelAssignments: CachedLabelAssignment[] = labelAssignmentRows

  const writeCounts = {
    users: 0,
    streams: 0,
    memberships: 0,
    readStates: 0,
    dmPeers: 0,
    personas: 0,
    bots: 0,
    actorCopies: 0,
    labels: 0,
    labelAssignments: 0,
  }

  let deletions = NO_TABLE_DELETIONS
  const stopTx = capture.time("bootstrap.tx")
  await db.transaction(
    "rw",
    [
      db.workspaces,
      db.workspaceUsers,
      db.streams,
      db.streamMemberships,
      db.streamReadState,
      db.dmPeers,
      db.personas,
      db.bots,
      db.actorCopies,
      db.labels,
      db.labelAssignments,
      db.unreadState,
      db.userPreferences,
      db.sidebarConfigs,
      db.workspaceMetadata,
      db.slots,
    ],
    async () => {
      const stopPreRead = capture.time("bootstrap.preRead")
      const existingStreams = await db.streams.where("workspaceId").equals(workspaceId).toArray()
      const existingByStreamId = new Map(existingStreams.map((s) => [s.id, s]))
      const [
        existingWorkspace,
        existingUsers,
        existingMemberships,
        existingDmPeers,
        existingPersonas,
        existingBots,
        existingActorCopies,
        existingLabels,
        existingLabelAssignments,
        existingMetadata,
      ] = await Promise.all([
        db.workspaces.get(workspaceId),
        db.workspaceUsers.where("workspaceId").equals(workspaceId).toArray(),
        db.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
        db.dmPeers.where("workspaceId").equals(workspaceId).toArray(),
        db.personas.where("workspaceId").equals(workspaceId).toArray(),
        db.bots.where("workspaceId").equals(workspaceId).toArray(),
        db.actorCopies.where("workspaceId").equals(workspaceId).toArray(),
        db.labels.where("workspaceId").equals(workspaceId).toArray(),
        db.labelAssignments.where("workspaceId").equals(workspaceId).toArray(),
        db.workspaceMetadata.get(workspaceId),
      ])
      stopPreRead()
      if (getAccountGeneration() !== account.generation) return

      const stopDiff = capture.time("bootstrap.diff")
      const streamCandidates = dedupeById([
        ...bootstrap.streams.map((s) => {
          const membership = membershipByStream.get(s.id)
          const existing = existingByStreamId.get(s.id)
          const incoming = {
            ...s,
            notificationLevel: membership?.notificationLevel,
            contextBag: existing?.contextBag,
            _cachedAt: now,
          }
          return existing ? mergeStreamByRevision(existing, incoming) : incoming
        }),
        ...mapArchivedStreamRows(bootstrap.archivedStreams ?? [], existingByStreamId, now),
      ])

      const workspaceDiff = diffSingleton(existingWorkspace, workspaceRow)
      const usersDiff = diffRows(byId(existingUsers), userRows)
      const streamsDiff = diffRows(existingByStreamId, streamCandidates)
      const membershipsDiff = diffRows(byId(existingMemberships), membershipRows)
      const dmPeersDiff = diffRows(byId(existingDmPeers), dmPeerRows)
      const personasDiff = diffRows(byId(existingPersonas), personaRows)
      const botsDiff = diffRows(byId(existingBots), botRows)
      const actorCopiesDiff = diffRows(byId(existingActorCopies), actorCopyRows)
      const labelsDiff = diffRows(byId(existingLabels), labelRows)
      const labelAssignmentsDiff = diffRows(byId(existingLabelAssignments), labelAssignmentRows)
      metadataRow.onboardingStreamId ??= existingMetadata?.onboardingStreamId ?? null
      const metadataDiff = diffSingleton(existingMetadata, metadataRow)
      stopDiff()

      mergedWorkspace = workspaceDiff.merged
      mergedUsers = usersDiff.merged
      mergedStreams = streamsDiff.merged
      mergedMemberships = membershipsDiff.merged
      mergedDmPeers = dmPeersDiff.merged
      mergedPersonas = personasDiff.merged
      mergedBots = botsDiff.merged
      mergedActorCopies = bootstrap.actorCopies ? actorCopiesDiff.merged : existingActorCopies
      mergedLabels = labelsDiff.merged
      mergedLabelAssignments = labelAssignmentsDiff.merged
      recordSkippedRowConfirmations(workspaceId, "streams", streamsDiff, now)
      recordSkippedRowConfirmations(workspaceId, "streamMemberships", membershipsDiff, now)
      writeCounts.users = usersDiff.toWrite.length
      writeCounts.streams = streamsDiff.toWrite.length
      writeCounts.memberships = membershipsDiff.toWrite.length
      writeCounts.dmPeers = dmPeersDiff.toWrite.length
      writeCounts.personas = personasDiff.toWrite.length
      writeCounts.bots = botsDiff.toWrite.length
      writeCounts.actorCopies = actorCopiesDiff.toWrite.length
      writeCounts.labels = labelsDiff.toWrite.length
      writeCounts.labelAssignments = labelAssignmentsDiff.toWrite.length
      rowsSkipped +=
        usersDiff.skipped +
        streamsDiff.skipped +
        membershipsDiff.skipped +
        dmPeersDiff.skipped +
        personasDiff.skipped +
        botsDiff.skipped +
        actorCopiesDiff.skipped +
        labelsDiff.skipped +
        labelAssignmentsDiff.skipped +
        (workspaceDiff.write ? 0 : 1) +
        (metadataDiff.write ? 0 : 1)
      rowsWritten +=
        usersDiff.toWrite.length +
        streamsDiff.toWrite.length +
        membershipsDiff.toWrite.length +
        dmPeersDiff.toWrite.length +
        personasDiff.toWrite.length +
        botsDiff.toWrite.length +
        actorCopiesDiff.toWrite.length +
        labelsDiff.toWrite.length +
        labelAssignmentsDiff.toWrite.length +
        (workspaceDiff.write ? 1 : 0) +
        (metadataDiff.write ? 1 : 0)

      await Promise.all([
        workspaceDiff.write ? db.workspaces.put(workspaceRow) : Promise.resolve(),
        usersDiff.toWrite.length > 0 ? db.workspaceUsers.bulkPut(usersDiff.toWrite) : Promise.resolve(),
        streamsDiff.toWrite.length > 0 ? db.streams.bulkPut(streamsDiff.toWrite) : Promise.resolve(),
        membershipsDiff.toWrite.length > 0 ? db.streamMemberships.bulkPut(membershipsDiff.toWrite) : Promise.resolve(),
        dmPeersDiff.toWrite.length > 0 ? db.dmPeers.bulkPut(dmPeersDiff.toWrite) : Promise.resolve(),
        personasDiff.toWrite.length > 0 ? db.personas.bulkPut(personasDiff.toWrite) : Promise.resolve(),
        botsDiff.toWrite.length > 0 ? db.bots.bulkPut(botsDiff.toWrite) : Promise.resolve(),
        actorCopiesDiff.toWrite.length > 0 ? db.actorCopies.bulkPut(actorCopiesDiff.toWrite) : Promise.resolve(),
        labelsDiff.toWrite.length > 0 ? db.labels.bulkPut(labelsDiff.toWrite) : Promise.resolve(),
        labelAssignmentsDiff.toWrite.length > 0
          ? db.labelAssignments.bulkPut(labelAssignmentsDiff.toWrite)
          : Promise.resolve(),
        metadataDiff.write ? db.workspaceMetadata.put(metadataRow) : Promise.resolve(),
      ])

      const existingUnread = await db.unreadState.get(workspaceId)
      effectiveUnread = mergeBootstrapUnreadFields(bootstrap, existingUnread, fetchStartedAt)
      const unreadRow = { id: workspaceId, workspaceId, ...effectiveUnread, _cachedAt: now }
      const unreadDiff = diffSingleton(existingUnread, unreadRow)
      if (unreadDiff.write) {
        rowsWritten += 1
        await db.unreadState.put(unreadRow)
      } else {
        rowsSkipped += 1
      }

      if (bootstrap.streamReadState !== undefined) {
        const existingRows = await db.streamReadState.where("workspaceId").equals(workspaceId).toArray()
        const existingByStreamId = new Map(existingRows.map((row) => [row.streamId, row]))
        const serverRows: CachedStreamReadState[] = []
        effectiveReadStateMap = { ...bootstrap.streamReadState }
        for (const [streamId, frontier] of Object.entries(bootstrap.streamReadState)) {
          const local = existingByStreamId.get(streamId)
          if (
            fetchStartedAt !== undefined &&
            local &&
            effectiveFreshness(workspaceId, "streamReadState", local.id, local._cachedAt) >= fetchStartedAt
          ) {
            effectiveReadStateMap[streamId] = toStreamReadFrontier(local)
            continue
          }
          serverRows.push({
            id: `${workspaceId}:${streamId}`,
            workspaceId,
            streamId,
            lastReadEventId: frontier.lastReadEventId,
            lastReadSequence: frontier.lastReadSequence,
            lastReadAt: frontier.lastReadAt,
            _cachedAt: now,
          })
        }
        const readStateDiff = diffRows(new Map(existingRows.map((row) => [row.id, row])), serverRows)
        if (readStateDiff.toWrite.length > 0) {
          await db.streamReadState.bulkPut(readStateDiff.toWrite)
        }
        rowsWritten += readStateDiff.toWrite.length
        rowsSkipped += readStateDiff.skipped
        writeCounts.readStates = readStateDiff.toWrite.length
        recordSkippedRowConfirmations(workspaceId, "streamReadState", readStateDiff, now)
        seedReadStates = mergeLocalAndServerReadStates(existingRows, readStateDiff.merged)
      }

      const existingPrefs = await db.userPreferences.get(workspaceId)
      if (!existingPrefs || !fetchStartedAt || existingPrefs._cachedAt < fetchStartedAt) {
        const prefsRow = {
          ...bootstrap.userPreferences,
          id: workspaceId,
          workspaceId,
          _cachedAt: now,
        }
        if (existingPrefs && semanticEqual(existingPrefs, prefsRow, SERVER_STAMP_IGNORED_KEYS)) {
          rowsSkipped += 1
        } else {
          rowsWritten += 1
          await db.userPreferences.put(prefsRow)
        }
      }

      const existingSidebar = await db.sidebarConfigs.get(workspaceId)
      if (!existingSidebar || !fetchStartedAt || existingSidebar._cachedAt < fetchStartedAt) {
        const sidebarRow = {
          id: workspaceId,
          workspaceId,
          config: bootstrap.sidebarConfig,
          _cachedAt: now,
        }
        if (existingSidebar && semanticEqual(existingSidebar, sidebarRow)) {
          rowsSkipped += 1
        } else {
          rowsWritten += 1
          await db.sidebarConfigs.put(sidebarRow)
        }
      } else {
        effectiveSidebarConfig = existingSidebar.config
      }

      if (fetchStartedAt !== undefined) {
        const stopCleanup = capture.time("bootstrap.cleanup")
        deletions = await cleanupStaleEntities(workspaceId, bootstrap, fetchStartedAt, db)
        stopCleanup()
      }
    }
  )

  stopTx()
  capture.mark("bootstrap.rowsWritten", rowsWritten)
  capture.mark("bootstrap.rowsSkipped", rowsSkipped)

  if (getAccountGeneration() !== account.generation) return { anyChanged: rowsWritten > 0, bootstrap }

  const stopSeed = capture.time("bootstrap.seed")
  const anyChanged = rowsWritten > 0 || deletions.total > 0
  const previousTables = getCachedWorkspaceTables(workspaceId)
  seedWorkspaceCache(
    workspaceId,
    {
      workspace: mergedWorkspace,
      users: reuseIfUnchanged(previousTables.users, mergedUsers, writeCounts.users, deletions.users),
      streams: reuseIfUnchanged(previousTables.streams, mergedStreams, writeCounts.streams, deletions.streams),
      memberships: reuseIfUnchanged(
        previousTables.memberships,
        mergedMemberships,
        writeCounts.memberships,
        deletions.memberships
      ),
      readStates:
        seedReadStates &&
        reuseIfUnchanged(previousTables.readStates, seedReadStates, writeCounts.readStates, deletions.readStates),
      dmPeers: reuseIfUnchanged(previousTables.dmPeers, mergedDmPeers, writeCounts.dmPeers, deletions.dmPeers),
      personas: reuseIfUnchanged(previousTables.personas, mergedPersonas, writeCounts.personas, deletions.personas),
      bots: reuseIfUnchanged(previousTables.bots, mergedBots, writeCounts.bots, deletions.bots),
      actorCopies: reuseIfUnchanged(
        previousTables.actorCopies,
        mergedActorCopies,
        writeCounts.actorCopies,
        deletions.actorCopies
      ),
      labels: reuseIfUnchanged(previousTables.labels, mergedLabels, writeCounts.labels, deletions.labels),
      labelAssignments: reuseIfUnchanged(
        previousTables.labelAssignments,
        mergedLabelAssignments,
        writeCounts.labelAssignments,
        deletions.labelAssignments
      ),
      unreadState: {
        id: workspaceId,
        workspaceId,
        ...effectiveUnread,
        _cachedAt: now,
      },
      userPreferences: {
        ...bootstrap.userPreferences,
        id: workspaceId,
        workspaceId,
        sendMode: bootstrap.userPreferences.messageSendMode,
        _cachedAt: now,
      },
      sidebarConfig: {
        id: workspaceId,
        workspaceId,
        config: effectiveSidebarConfig,
        _cachedAt: now,
      },
      metadata: {
        id: workspaceId,
        workspaceId,
        emojis: bootstrap.emojis,
        emojiWeights: bootstrap.emojiWeights,
        commands: bootstrap.commands,
        configuredToolCategories: bootstrap.configuredToolCategories,
        onboardingStreamId: metadataRow.onboardingStreamId,
        otherWorkspaces: metadataRow.otherWorkspaces,
        viewerPermissions: metadataRow.viewerPermissions,
        _cachedAt: now,
      },
    },
    { publish: anyChanged }
  )
  stopSeed()
  if (anyChanged) capture.mark("bootstrap.storePublish", 1)

  seedAgentActivity(workspaceId, bootstrap.activeAgentSessions ?? [])
  seedActiveCalls(workspaceId, bootstrap.activeCalls ?? [])

  return {
    anyChanged,
    bootstrap: {
      ...bootstrap,
      streams: bootstrap.streams.map((stream) => {
        const merged = mergedStreams.find((candidate) => candidate.id === stream.id)
        return merged ? { ...merged, lastMessagePreview: stream.lastMessagePreview } : stream
      }),
      streamReadState: effectiveReadStateMap,
      unreadCounts: effectiveUnread.unreadCounts,
      unreadActivities: effectiveUnread.unreadActivities,
      activityCounts: effectiveUnread.activityCounts,
      mentionCounts: effectiveUnread.mentionCounts,
      unreadActivityCount: effectiveUnread.unreadActivityCount,
      messageCounts: effectiveUnread.latestOrdinals,
      readMessageIds: effectiveUnread.readMessageIds,
      inboxHeldStreamIds: effectiveUnread.inboxHeldStreamIds,
      inboxArrivedAt: effectiveUnread.inboxArrivedAt,
      mutedStreamIds: effectiveUnread.mutedStreamIds,
    },
  }
}

export async function applyReconnectBootstrapBatch(
  workspaceId: string,
  workspaceBootstrap: WorkspaceBootstrap,
  streamBootstraps: Map<string, StreamBootstrap>,
  staleStreamIds: Set<string>,
  terminalStreamIds: Set<string>,
  fetchStartedAt?: number,
  account: AccountWriteContext = { generation: getAccountGeneration(), database: getActiveDb() }
): Promise<{
  workspaceBootstrap: WorkspaceBootstrap
  streamBootstraps: Map<string, StreamBootstrap>
}> {
  const db = account.database
  const now = Date.now()
  const capture = getPerfCapture()
  let rowsWritten = 0
  let rowsSkipped = 0

  const [localStreams, localMemberships, localReadStates, localUnreadState] = await Promise.all([
    db.streams.where("workspaceId").equals(workspaceId).toArray(),
    db.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
    db.streamReadState.where("workspaceId").equals(workspaceId).toArray(),
    db.unreadState.get(workspaceId),
  ])
  if (getAccountGeneration() !== account.generation) {
    return { workspaceBootstrap, streamBootstraps }
  }

  const finalBootstrap = mergeReconnectWorkspaceBootstrap({
    workspaceBootstrap,
    successfulStreamBootstraps: streamBootstraps,
    staleStreamIds,
    terminalStreamIds,
    localStreams,
    localMemberships,
    localReadStates,
    localUnreadState: localUnreadState ?? undefined,
    fetchStartedAt,
  })

  const membershipByStream = new Map(finalBootstrap.streamMemberships.map((sm) => [sm.streamId, sm]))

  let effectiveSidebarConfig = finalBootstrap.sidebarConfig

  const workspaceRow = { ...finalBootstrap.workspace, _cachedAt: now }
  const userRows = finalBootstrap.users.map((user) => ({ ...user, _cachedAt: now }))
  const localStreamById = byId(localStreams)
  const streamRows = dedupeById<CachedStream>([
    ...finalBootstrap.streams.map((stream) => {
      const membership = membershipByStream.get(stream.id)
      const local = localStreamById.get(stream.id)
      return {
        ...stream,
        notificationLevel: membership?.notificationLevel,
        contextBag: local?.contextBag,
        connectedWorkspaceIds: local?.connectedWorkspaceIds,
        _cachedAt: now,
      }
    }),
    ...mapArchivedStreamRows(finalBootstrap.archivedStreams ?? [], localStreamById, now),
  ])
  const membershipRows = finalBootstrap.streamMemberships.map((membership) => ({
    ...membership,
    id: `${workspaceId}:${membership.streamId}`,
    workspaceId,
    _cachedAt: now,
  }))
  const readStateRows = toCachedReadStates(workspaceId, finalBootstrap.streamReadState, now)
  const dmPeerRows = finalBootstrap.dmPeers.map((dmPeer) => ({
    ...dmPeer,
    id: `${workspaceId}:${dmPeer.streamId}`,
    workspaceId,
    _cachedAt: now,
  }))
  const personaRows = finalBootstrap.personas.map((persona) => ({ ...persona, workspaceId, _cachedAt: now }))
  const botRows = finalBootstrap.bots.map((bot) => ({ ...bot, workspaceId, _cachedAt: now }))
  const actorCopyRows = (finalBootstrap.actorCopies ?? []).map((copy) => ({ ...copy, workspaceId, _cachedAt: now }))
  const labelRows = finalBootstrap.labels.map((label) => ({ ...label, _cachedAt: now }))
  const labelAssignmentRows = finalBootstrap.labelAssignments.map(assignmentToCached)
  const unreadRow = {
    id: workspaceId,
    workspaceId,
    unreadCounts: finalBootstrap.unreadCounts,
    ...bootstrapActivityCacheFields(finalBootstrap),
    latestOrdinals: finalBootstrap.messageCounts,
    readMessageIds: finalBootstrap.readMessageIds,
    inboxHeldStreamIds: finalBootstrap.inboxHeldStreamIds ?? [],
    inboxArrivedAt: finalBootstrap.inboxArrivedAt ?? {},
    mutedStreamIds: finalBootstrap.mutedStreamIds,
    counterTouchedAt: pruneCounterTouches(localUnreadState?.counterTouchedAt, fetchStartedAt),
    mutedTouchedAt: pruneCounterTouches(localUnreadState?.mutedTouchedAt, fetchStartedAt),
    _cachedAt: now,
  }
  const metadataRow = {
    id: workspaceId,
    workspaceId,
    emojis: finalBootstrap.emojis,
    emojiWeights: finalBootstrap.emojiWeights,
    commands: finalBootstrap.commands,
    configuredToolCategories: finalBootstrap.configuredToolCategories,
    featureFlags: finalBootstrap.featureFlags,
    onboardingStreamId: finalBootstrap.onboardingStreamId ?? null,
    otherWorkspaces: finalBootstrap.otherWorkspaces,
    sessionStarters: finalBootstrap.sessionStarters,
    sessionOnlyBotIds: finalBootstrap.sessionOnlyBotIds,
    viewerPermissions: finalBootstrap.viewerPermissions,
    _cachedAt: now,
  }

  let mergedWorkspace: CachedWorkspace = workspaceRow
  let mergedUsers: CachedWorkspaceUser[] = userRows
  let mergedStreams: CachedStream[] = streamRows
  let mergedMemberships: CachedStreamMembership[] = membershipRows
  let mergedDmPeers: CachedDmPeer[] = dmPeerRows
  let mergedPersonas: CachedPersona[] = personaRows
  let mergedBots: CachedBot[] = botRows
  let mergedActorCopies: CachedActorCopy[] = actorCopyRows
  let mergedLabels: CachedLabel[] = labelRows
  let mergedLabelAssignments: CachedLabelAssignment[] = labelAssignmentRows

  const writeCounts = {
    users: 0,
    streams: 0,
    memberships: 0,
    readStates: 0,
    dmPeers: 0,
    personas: 0,
    bots: 0,
    actorCopies: 0,
    labels: 0,
    labelAssignments: 0,
  }

  let swept = NO_TABLE_DELETIONS
  const stopTx = capture.time("bootstrap.tx")
  await db.transaction(
    "rw",
    [
      db.workspaces,
      db.workspaceUsers,
      db.streams,
      db.streamMemberships,
      db.streamReadState,
      db.dmPeers,
      db.personas,
      db.bots,
      db.actorCopies,
      db.labels,
      db.labelAssignments,
      db.unreadState,
      db.userPreferences,
      db.sidebarConfigs,
      db.workspaceMetadata,
      db.events,
      db.pendingMessages,
      db.pendingOperations,
      db.slots,
    ],
    async () => {
      const [
        existingWorkspace,
        existingUsers,
        existingStreams,
        existingMemberships,
        existingReadStates,
        existingDmPeers,
        existingPersonas,
        existingBots,
        existingActorCopies,
        existingLabels,
        existingLabelAssignments,
        existingUnread,
        existingMetadata,
      ] = await Promise.all([
        db.workspaces.get(workspaceId),
        db.workspaceUsers.where("workspaceId").equals(workspaceId).toArray(),
        db.streams.where("workspaceId").equals(workspaceId).toArray(),
        db.streamMemberships.where("workspaceId").equals(workspaceId).toArray(),
        db.streamReadState.where("workspaceId").equals(workspaceId).toArray(),
        db.dmPeers.where("workspaceId").equals(workspaceId).toArray(),
        db.personas.where("workspaceId").equals(workspaceId).toArray(),
        db.bots.where("workspaceId").equals(workspaceId).toArray(),
        db.actorCopies.where("workspaceId").equals(workspaceId).toArray(),
        db.labels.where("workspaceId").equals(workspaceId).toArray(),
        db.labelAssignments.where("workspaceId").equals(workspaceId).toArray(),
        db.unreadState.get(workspaceId),
        db.workspaceMetadata.get(workspaceId),
      ])

      const stopDiff = capture.time("bootstrap.diff")
      const workspaceDiff = diffSingleton(existingWorkspace, workspaceRow)
      const usersDiff = diffRows(byId(existingUsers), userRows)
      const existingByStreamId = byId(existingStreams)
      const mergedStreamRows = streamRows.map((incoming) => {
        const existing = existingByStreamId.get(incoming.id)
        return existing ? mergeStreamByRevision(existing, incoming) : incoming
      })
      const streamsDiff = diffRows(existingByStreamId, mergedStreamRows)
      const membershipsDiff = diffRows(byId(existingMemberships), membershipRows)
      const readStatesDiff = diffRows(byId(existingReadStates), readStateRows)
      const dmPeersDiff = diffRows(byId(existingDmPeers), dmPeerRows)
      const personasDiff = diffRows(byId(existingPersonas), personaRows)
      const botsDiff = diffRows(byId(existingBots), botRows)
      const actorCopiesDiff = diffRows(byId(existingActorCopies), actorCopyRows)
      const labelsDiff = diffRows(byId(existingLabels), labelRows)
      const labelAssignmentsDiff = diffRows(byId(existingLabelAssignments), labelAssignmentRows)
      const unreadDiff = diffSingleton(existingUnread, unreadRow)
      metadataRow.onboardingStreamId ??= existingMetadata?.onboardingStreamId ?? null
      const metadataDiff = diffSingleton(existingMetadata, metadataRow)
      stopDiff()

      mergedWorkspace = workspaceDiff.merged
      mergedUsers = usersDiff.merged
      mergedStreams = streamsDiff.merged
      mergedMemberships = membershipsDiff.merged
      mergedDmPeers = dmPeersDiff.merged
      mergedPersonas = personasDiff.merged
      mergedBots = botsDiff.merged
      mergedActorCopies = finalBootstrap.actorCopies ? actorCopiesDiff.merged : existingActorCopies
      mergedLabels = labelsDiff.merged
      mergedLabelAssignments = labelAssignmentsDiff.merged
      recordSkippedRowConfirmations(workspaceId, "streams", streamsDiff, now)
      recordSkippedRowConfirmations(workspaceId, "streamMemberships", membershipsDiff, now)
      recordSkippedRowConfirmations(workspaceId, "streamReadState", readStatesDiff, now)
      writeCounts.users = usersDiff.toWrite.length
      writeCounts.streams = streamsDiff.toWrite.length
      writeCounts.memberships = membershipsDiff.toWrite.length
      writeCounts.readStates = readStatesDiff.toWrite.length
      writeCounts.dmPeers = dmPeersDiff.toWrite.length
      writeCounts.personas = personasDiff.toWrite.length
      writeCounts.bots = botsDiff.toWrite.length
      writeCounts.actorCopies = actorCopiesDiff.toWrite.length
      writeCounts.labels = labelsDiff.toWrite.length
      writeCounts.labelAssignments = labelAssignmentsDiff.toWrite.length
      rowsSkipped +=
        usersDiff.skipped +
        streamsDiff.skipped +
        membershipsDiff.skipped +
        readStatesDiff.skipped +
        dmPeersDiff.skipped +
        personasDiff.skipped +
        botsDiff.skipped +
        actorCopiesDiff.skipped +
        labelsDiff.skipped +
        labelAssignmentsDiff.skipped +
        (workspaceDiff.write ? 0 : 1) +
        (unreadDiff.write ? 0 : 1) +
        (metadataDiff.write ? 0 : 1)
      rowsWritten +=
        usersDiff.toWrite.length +
        streamsDiff.toWrite.length +
        membershipsDiff.toWrite.length +
        readStatesDiff.toWrite.length +
        dmPeersDiff.toWrite.length +
        personasDiff.toWrite.length +
        botsDiff.toWrite.length +
        actorCopiesDiff.toWrite.length +
        labelsDiff.toWrite.length +
        labelAssignmentsDiff.toWrite.length +
        (workspaceDiff.write ? 1 : 0) +
        (unreadDiff.write ? 1 : 0) +
        (metadataDiff.write ? 1 : 0)

      await Promise.all([
        workspaceDiff.write ? db.workspaces.put(workspaceRow) : Promise.resolve(),
        usersDiff.toWrite.length > 0 ? db.workspaceUsers.bulkPut(usersDiff.toWrite) : Promise.resolve(),
        streamsDiff.toWrite.length > 0 ? db.streams.bulkPut(streamsDiff.toWrite) : Promise.resolve(),
        membershipsDiff.toWrite.length > 0 ? db.streamMemberships.bulkPut(membershipsDiff.toWrite) : Promise.resolve(),
        readStatesDiff.toWrite.length > 0 ? db.streamReadState.bulkPut(readStatesDiff.toWrite) : Promise.resolve(),
        dmPeersDiff.toWrite.length > 0 ? db.dmPeers.bulkPut(dmPeersDiff.toWrite) : Promise.resolve(),
        personasDiff.toWrite.length > 0 ? db.personas.bulkPut(personasDiff.toWrite) : Promise.resolve(),
        botsDiff.toWrite.length > 0 ? db.bots.bulkPut(botsDiff.toWrite) : Promise.resolve(),
        actorCopiesDiff.toWrite.length > 0 ? db.actorCopies.bulkPut(actorCopiesDiff.toWrite) : Promise.resolve(),
        labelsDiff.toWrite.length > 0 ? db.labels.bulkPut(labelsDiff.toWrite) : Promise.resolve(),
        labelAssignmentsDiff.toWrite.length > 0
          ? db.labelAssignments.bulkPut(labelAssignmentsDiff.toWrite)
          : Promise.resolve(),
        unreadDiff.write ? db.unreadState.put(unreadRow) : Promise.resolve(),
        metadataDiff.write ? db.workspaceMetadata.put(metadataRow) : Promise.resolve(),
      ])

      const existingUserPreferences = await db.userPreferences.get(workspaceId)
      if (!existingUserPreferences || !fetchStartedAt || existingUserPreferences._cachedAt < fetchStartedAt) {
        const prefsRow = {
          ...finalBootstrap.userPreferences,
          id: workspaceId,
          workspaceId,
          _cachedAt: now,
        }
        if (!existingUserPreferences || !semanticEqual(existingUserPreferences, prefsRow, SERVER_STAMP_IGNORED_KEYS)) {
          rowsWritten += 1
          await db.userPreferences.put(prefsRow)
        } else {
          rowsSkipped += 1
        }
      }

      const existingSidebarConfig = await db.sidebarConfigs.get(workspaceId)
      if (!existingSidebarConfig || !fetchStartedAt || existingSidebarConfig._cachedAt < fetchStartedAt) {
        const sidebarRow = {
          id: workspaceId,
          workspaceId,
          config: finalBootstrap.sidebarConfig,
          _cachedAt: now,
        }
        if (!existingSidebarConfig || !semanticEqual(existingSidebarConfig, sidebarRow)) {
          rowsWritten += 1
          await db.sidebarConfigs.put(sidebarRow)
        } else {
          rowsSkipped += 1
        }
      } else {
        effectiveSidebarConfig = existingSidebarConfig.config
      }

      for (const [streamId, bootstrap] of streamBootstraps) {
        await applyStreamBootstrapInCurrentTransaction(workspaceId, streamId, bootstrap, now, fetchStartedAt, account)
      }

      if (terminalStreamIds.size > 0) {
        const terminalIds = Array.from(terminalStreamIds)
        const terminalRowIds = terminalIds.map((streamId) => `${workspaceId}:${streamId}`)
        await Promise.all([
          db.streams.bulkDelete(terminalIds.map((streamId) => [workspaceId, streamId])),
          db.streamMemberships.bulkDelete(terminalRowIds),
          db.streamReadState.bulkDelete(terminalRowIds),
          deleteSlotsForStreams(db, workspaceId, terminalIds),
        ])
        removeRowConfirmations(workspaceId, "streams", terminalIds)
        removeRowConfirmations(workspaceId, "streamMemberships", terminalRowIds)
        removeRowConfirmations(workspaceId, "streamReadState", terminalRowIds)
      }

      if (fetchStartedAt !== undefined) {
        swept = await cleanupStaleEntities(workspaceId, finalBootstrap, fetchStartedAt, db)
      }
    }
  )

  stopTx()
  capture.mark("bootstrap.rowsWritten", rowsWritten)
  capture.mark("bootstrap.rowsSkipped", rowsSkipped)

  if (getAccountGeneration() !== account.generation) {
    return { workspaceBootstrap: finalBootstrap, streamBootstraps }
  }

  const terminalCount = terminalStreamIds.size
  const deletions: TableDeletions = {
    ...swept,
    streams: swept.streams + terminalCount,
    memberships: swept.memberships + terminalCount,
    readStates: swept.readStates + terminalCount,
    total: swept.total + terminalCount,
  }

  const anyChanged = rowsWritten > 0 || streamBootstraps.size > 0 || deletions.total > 0
  const stopSeed = capture.time("bootstrap.seed")
  const previousTables = getCachedWorkspaceTables(workspaceId)
  const seedReadStates = finalBootstrap.streamReadState
    ? mergeLocalAndServerReadStates(
        localReadStates.filter((row) => !terminalStreamIds.has(row.streamId)),
        toCachedReadStates(workspaceId, finalBootstrap.streamReadState, now)
      )
    : undefined

  seedWorkspaceCache(
    workspaceId,
    {
      workspace: mergedWorkspace,
      users: reuseIfUnchanged(previousTables.users, mergedUsers, writeCounts.users, deletions.users),
      streams: reuseIfUnchanged(previousTables.streams, mergedStreams, writeCounts.streams, deletions.streams),
      memberships: reuseIfUnchanged(
        previousTables.memberships,
        mergedMemberships,
        writeCounts.memberships,
        deletions.memberships
      ),
      readStates:
        seedReadStates &&
        reuseIfUnchanged(previousTables.readStates, seedReadStates, writeCounts.readStates, deletions.readStates),
      dmPeers: reuseIfUnchanged(previousTables.dmPeers, mergedDmPeers, writeCounts.dmPeers, deletions.dmPeers),
      personas: reuseIfUnchanged(previousTables.personas, mergedPersonas, writeCounts.personas, deletions.personas),
      bots: reuseIfUnchanged(previousTables.bots, mergedBots, writeCounts.bots, deletions.bots),
      actorCopies: reuseIfUnchanged(
        previousTables.actorCopies,
        mergedActorCopies,
        writeCounts.actorCopies,
        deletions.actorCopies
      ),
      labels: reuseIfUnchanged(previousTables.labels, mergedLabels, writeCounts.labels, deletions.labels),
      labelAssignments: reuseIfUnchanged(
        previousTables.labelAssignments,
        mergedLabelAssignments,
        writeCounts.labelAssignments,
        deletions.labelAssignments
      ),
      unreadState: {
        id: workspaceId,
        workspaceId,
        unreadCounts: finalBootstrap.unreadCounts,
        ...bootstrapActivityCacheFields(finalBootstrap),
        latestOrdinals: finalBootstrap.messageCounts,
        readMessageIds: finalBootstrap.readMessageIds,
        inboxHeldStreamIds: finalBootstrap.inboxHeldStreamIds ?? [],
        inboxArrivedAt: finalBootstrap.inboxArrivedAt ?? {},
        mutedStreamIds: finalBootstrap.mutedStreamIds,
        counterTouchedAt: pruneCounterTouches(localUnreadState?.counterTouchedAt, fetchStartedAt),
        mutedTouchedAt: pruneCounterTouches(localUnreadState?.mutedTouchedAt, fetchStartedAt),
        _cachedAt: now,
      },
      userPreferences: {
        ...finalBootstrap.userPreferences,
        id: workspaceId,
        workspaceId,
        sendMode: finalBootstrap.userPreferences.messageSendMode,
        _cachedAt: now,
      },
      sidebarConfig: {
        id: workspaceId,
        workspaceId,
        config: effectiveSidebarConfig,
        _cachedAt: now,
      },
      metadata: {
        id: workspaceId,
        workspaceId,
        emojis: finalBootstrap.emojis,
        emojiWeights: finalBootstrap.emojiWeights,
        commands: finalBootstrap.commands,
        configuredToolCategories: finalBootstrap.configuredToolCategories,
        onboardingStreamId: metadataRow.onboardingStreamId,
        otherWorkspaces: metadataRow.otherWorkspaces,
        viewerPermissions: metadataRow.viewerPermissions,
        _cachedAt: now,
      },
    },
    { publish: anyChanged }
  )
  stopSeed()
  if (anyChanged) capture.mark("bootstrap.storePublish", 1)

  finalBootstrap.sidebarConfig = effectiveSidebarConfig
  const mergedStreamById = byId(mergedStreams)
  finalBootstrap.streams = finalBootstrap.streams.map((stream) => {
    const merged = mergedStreamById.get(stream.id)
    return merged ? { ...merged, lastMessagePreview: stream.lastMessagePreview } : stream
  })

  seedAgentActivity(workspaceId, finalBootstrap.activeAgentSessions ?? [])
  for (const bootstrap of streamBootstraps.values()) {
    reconcileAgentActivityFromStreamEvents(workspaceId, agentActivityStreamContext(bootstrap.stream), bootstrap.events)
  }
  seedActiveCalls(workspaceId, finalBootstrap.activeCalls ?? [])

  return { workspaceBootstrap: finalBootstrap, streamBootstraps }
}

async function cleanupStaleEntities(
  workspaceId: string,
  bootstrap: WorkspaceBootstrap,
  now: number,
  database: ThreaDatabase = getActiveDb()
): Promise<TableDeletions> {
  const db = database
  const bootstrapStreamIds = new Set([
    ...bootstrap.streams.map((s) => s.id),
    ...(bootstrap.archivedStreams ?? []).map((s) => s.id),
  ])
  const bootstrapUserIds = new Set(bootstrap.users.map((u) => u.id))
  const bootstrapMembershipIds = new Set(bootstrap.streamMemberships.map((sm) => `${workspaceId}:${sm.streamId}`))
  const bootstrapDmPeerIds = new Set(bootstrap.dmPeers.map((dp) => `${workspaceId}:${dp.streamId}`))
  const bootstrapPersonaIds = new Set(bootstrap.personas.map((p) => p.id))
  const bootstrapBotIds = new Set(bootstrap.bots.map((b) => b.id))
  const bootstrapLabelIds = new Set(bootstrap.labels.map((l) => l.id))
  const bootstrapLabelAssignmentIds = new Set(
    bootstrap.labelAssignments.map((a) =>
      assignmentId(a.workspaceId, a.resourceType, a.resourceId, a.labelId, a.userId)
    )
  )

  const staleStreamIds = await staleEntityIds(db.streams, "workspaceId", workspaceId, bootstrapStreamIds, now)
  const staleUserIds = await staleEntityIds(db.workspaceUsers, "workspaceId", workspaceId, bootstrapUserIds, now)
  const stalePersonaIds = await staleEntityIds(db.personas, "workspaceId", workspaceId, bootstrapPersonaIds, now)
  const staleActorCopyIds = bootstrap.actorCopies
    ? await staleEntityIds(
        db.actorCopies,
        "workspaceId",
        workspaceId,
        new Set(bootstrap.actorCopies.map((c) => c.id)),
        now
      )
    : []

  const [, , , staleMembershipIds, staleDmPeerIds, , staleBotIds, , staleLabelIds, staleLabelAssignmentIds] =
    await Promise.all([
      staleStreamIds.length > 0
        ? db.streams.bulkDelete(staleStreamIds.map((streamId) => [workspaceId, streamId]))
        : Promise.resolve(),
      deleteSlotsForStreams(db, workspaceId, staleStreamIds),
      staleUserIds.length > 0
        ? db.workspaceUsers.bulkDelete(staleUserIds.map((userId) => [workspaceId, userId]))
        : Promise.resolve(),
      deleteStale(db.streamMemberships, "workspaceId", workspaceId, bootstrapMembershipIds, now),
      deleteStale(db.dmPeers, "workspaceId", workspaceId, bootstrapDmPeerIds, now),
      stalePersonaIds.length > 0
        ? db.personas.bulkDelete(stalePersonaIds.map((personaId) => [workspaceId, personaId]))
        : Promise.resolve(),
      deleteStale(db.bots, "workspaceId", workspaceId, bootstrapBotIds, now),
      staleActorCopyIds.length > 0
        ? db.actorCopies.bulkDelete(staleActorCopyIds.map((copyId) => [workspaceId, copyId]))
        : Promise.resolve(),
      deleteStale(db.labels, "workspaceId", workspaceId, bootstrapLabelIds, now),
      deleteStale(db.labelAssignments, "workspaceId", workspaceId, bootstrapLabelAssignmentIds, now),
    ])

  removeRowConfirmations(workspaceId, "streams", staleStreamIds)
  removeRowConfirmations(workspaceId, "streamMemberships", staleMembershipIds)

  const streams = staleStreamIds.length
  const users = staleUserIds.length
  const memberships = staleMembershipIds.length
  const dmPeers = staleDmPeerIds.length
  const personas = stalePersonaIds.length
  const bots = staleBotIds.length
  const actorCopies = staleActorCopyIds.length
  const labels = staleLabelIds.length
  const labelAssignments = staleLabelAssignmentIds.length
  return {
    streams,
    users,
    memberships,
    readStates: 0,
    dmPeers,
    personas,
    bots,
    actorCopies,
    labels,
    labelAssignments,
    total: streams + users + memberships + dmPeers + personas + bots + actorCopies + labels + labelAssignments,
  }
}

async function staleEntityIds(
  table: {
    where: (field: string) => {
      equals: (value: string) => { toArray: () => Promise<Array<{ id: string; _cachedAt: number }>> }
    }
  },
  scopeField: string,
  scopeValue: string,
  keepIds: Set<string>,
  now: number
): Promise<string[]> {
  const all = await table.where(scopeField).equals(scopeValue).toArray()
  return all.filter((entity) => !keepIds.has(entity.id) && entity._cachedAt < now).map((e) => e.id)
}

async function deleteStale(
  table: {
    where: (field: string) => {
      equals: (value: string) => { toArray: () => Promise<Array<{ id: string; _cachedAt: number }>> }
    }
    bulkDelete: (ids: string[]) => Promise<void>
  },
  scopeField: string,
  scopeValue: string,
  keepIds: Set<string>,
  now: number
): Promise<string[]> {
  const toDelete = await staleEntityIds(table, scopeField, scopeValue, keepIds, now)
  if (toDelete.length > 0) {
    await table.bulkDelete(toDelete)
  }
  return toDelete
}
