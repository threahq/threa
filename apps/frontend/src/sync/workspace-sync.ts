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

/** Workspace user shape from backend user repository. */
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
  /** On create: the creator's Meet Ariadne scratchpad. */
  onboarding?: true
  /** On archive/unarchive: the live descendants sealed or released with the stream. */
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

// The unread counter payloads carry absolute fields (sync phase 2c): the
// backend always emits them, so clients set counters from
// latestOrdinal − lastReadOrdinal instead of incrementing and replayed or
// duplicated events converge.
interface StreamReadPayload {
  workspaceId: string
  authorId: string
  streamId: string
  lastReadEventId: string
  /** The read event's per-stream sequence (bigint as string). */
  lastReadSequence?: string
  /** Message ordinal of the read position. */
  lastReadOrdinal: number
  /** Post-write sparse overlay for this stream (usually shrunk by compaction).
   *  Absent = not carried (rollout) → leave the client set unchanged; `[]` =
   *  overlay now empty. */
  readMessageIds?: string[]
  /** Post-write inbox_held, server-authoritative. Absent (older backend) →
   *  leave held membership unchanged. */
  inboxHeld?: boolean
}

// The absolute post-write read-state snapshot for one stream from a
// conversation-surface read. readMessageIds
// is the ENTIRE overlay after the write (post-compaction), applied as a SET.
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
  /** Absolute read position per updated stream. */
  reads: Array<{ streamId: string; lastReadOrdinal: number }>
  /**
   * The canonical post-write frontier per updated stream (additive). Absent on
   * legacy events from before the field shipped — the handler leaves existing
   * frontiers untouched and relies on the next bootstrap to reconcile.
   */
  frontiers?: StreamReadFrontierSnapshot[]
}

// Sidebar Inbox hold membership flip — from `clearInbox` or a read/unread that
// crosses the server's inbox_held threshold, this or another session.
interface StreamInboxUpdatedPayload {
  workspaceId: string
  authorId: string
  streamIds: string[]
  held: boolean
}

// Read-pointer SET from an explicit "mark as unread". Unlike stream:read, the
// ordinal is applied as a plain set (not max-merged) so the pointer can move
// backward and unread can rise. lastReadEventId is null when the pointer lands
// before the first message.
interface StreamReadSetPayload {
  workspaceId: string
  authorId: string
  streamId: string
  lastReadEventId: string | null
  lastReadSequence?: string
  lastReadOrdinal: number
  /** Post-write sparse overlay for this stream (deleted ids above the pointer
   *  on a re-unread). Absent = not carried; `[]` = overlay now empty. */
  readMessageIds?: string[]
}

// Author-scoped: the user's own mute/notify choice for one stream, mirrored to
// their other sessions so the badge updates live instead of waiting for a
// reconnect merge.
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
  /** The message event's per-stream sequence (bigint as string). */
  sequence?: string
  /** Count of message_created events with sequence ≤ this one. */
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
  /** The user layer's raw overrides; the client re-resolves against its own workspace layer. */
  overrides: Record<string, string>
}

interface FeatureFlagsWorkspaceUpdatedPayload {
  workspaceId: string
  /** The workspace layer's raw overrides; the client re-resolves against its own user layer. */
  overrides: Record<string, string>
}

/**
 * Update the workspace bootstrap cache, or invalidate if it's not cached yet.
 *
 * Socket events can arrive before the bootstrap queryFn completes (the member
 * room is joined before the fetch finishes). Without this guard, setQueryData
 * sees `old === undefined` and silently drops the update. Invalidating triggers
 * a re-fetch that will include the event's state from the DB.
 *
 * Returns true if the update was applied, false if invalidated instead.
 */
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

/**
 * Decodes an icon's tiles, then says whether this is still the newest icon patch for `key`. A patch that lost the
 * race must not be applied: it would undo the newer one. Without urls (no icon) there is nothing to wait for.
 */
async function decodeIconIfLatest(key: string, urls: string[]): Promise<boolean> {
  const call = (latestIconPatch.get(key) ?? 0) + 1
  latestIconPatch.set(key, call)
  if (urls.length > 0) await decodeImages(urls)
  return latestIconPatch.get(key) === call
}

/**
 * A workspace's new name or icon, written everywhere the client keeps it: the store row the
 * in-workspace UI reads, the bootstrap cache, and the workspace list. Shared by the rename and icon
 * responses and the `workspace:name_updated` / `workspace:icon_updated` broadcasts. A new icon's tiles are
 * decoded first, so every surface swaps old for new in one frame.
 */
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

/**
 * A partner workspace's name and icon, replaced by id (or added) in the persisted workspace metadata's
 * `otherWorkspaces`, the one copy partner identity is read from. A new icon's tile is decoded first, so badges and
 * profiles swap old for new in one frame.
 */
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
  // No metadata row means no bootstrap has landed yet; refetching lists this partner as the server now has it.
  if (!stored) void queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
}

/**
 * Adds or replaces (by id) and removes custom emoji in the cached bootstrap and workspace metadata, in one write.
 */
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

/** The bootstrap's additive `streamReadState` map → IDB/seed rows (read cutover). */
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

/**
 * The in-memory seed mirror of IDB after a bootstrap apply: every local row
 * (nonmember thread lazy state included — the member-only bootstrap map never
 * enumerates it) with the applied server rows winning per stream. Keeps the
 * first synchronous render from dropping frontiers IDB still holds.
 */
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

/** The bootstrap with `mutedStreamIds` re-derived for `changedStreamIds` and the streams inheriting through them. */
function withRefreshedMutes(bootstrap: WorkspaceBootstrap, changedStreamIds: string[]): WorkspaceBootstrap {
  const mutedStreamIds = new Set(bootstrap.mutedStreamIds)
  const refreshed = refreshMutedStreams(
    mutedStreamIds,
    changedStreamIds,
    muteSources(bootstrap.streams, bootstrap.streamMemberships)
  )
  return refreshed.length > 0 ? { ...bootstrap, mutedStreamIds: Array.from(mutedStreamIds) } : bootstrap
}

/**
 * The IDB counterpart of {@link withRefreshedMutes}: `db.unreadState` is the
 * live source the Inbox and badge hooks read. Stamps `mutedTouchedAt` so an
 * in-flight bootstrap's merge keeps these streams' local mute membership
 * without freezing their counter triple.
 */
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
  // Standalone read frontier (read cutover): merged with the same freshness
  // rules as the membership mirror it shadows — server snapshot as the base,
  // local rows winning where they were touched during the fetch window or the
  // stream went stale, deleted for terminal streams. An OMITTED map (old
  // server / payload cached before the field shipped) is not authoritative:
  // the omission is propagated so the downstream stale-sweep never reads a
  // fabricated empty map as "the server says no frontiers" and deletes every
  // standalone IDB row. A present map — explicit `{}` included — IS
  // authoritative and merges normally.
  const readStateOmitted = workspaceBootstrap.streamReadState === undefined
  const readStateByStreamId = new Map<string, StreamReadFrontier>(
    Object.entries(workspaceBootstrap.streamReadState ?? {})
  )
  const localReadStateByStreamId = new Map(localReadStates.map((row) => [row.streamId, row]))
  const unreadCounts = { ...workspaceBootstrap.unreadCounts }
  // The latest message ordinals (sync phase 2c). A stream's ordinal must
  // stay paired with whichever unreadCounts source wins for it — the implied
  // read position is latestOrdinal − unreadCount, so mixing a local unread
  // with the server ordinal (or vice versa) would shift it. Streams whose
  // local unread state wins but that have no local ordinal lose their
  // baseline (handlers re-seed from the next absolute event).
  const messageCounts = { ...workspaceBootstrap.messageCounts }
  // The sparse read overlay is the third
  // leg of the per-stream triple: effective unread = latest − read − |overlay|,
  // so a stream's overlay must stay paired with whichever unread/ordinal source
  // wins for it, exactly as messageCounts does.
  const readMessageIds = { ...workspaceBootstrap.readMessageIds }
  const mutedStreamIds = new Set(workspaceBootstrap.mutedStreamIds)
  // Held membership rides the same touched-set as the counter triple, matching
  // `mergeBootstrapUnreadFields`: a stream keeping its local unread also keeps
  // its local hold, or a stale server snapshot would un-hold it.
  const inboxHeldStreamIds = new Set(workspaceBootstrap.inboxHeldStreamIds ?? [])
  // Arrival rides the same touched-set as the counter/held triple, for the
  // same reason `inboxHeldStreamIds` does above.
  const inboxArrivedAt = new Map(Object.entries(workspaceBootstrap.inboxArrivedAt ?? {}))
  const localStreamById = new Map(localStreams.map((stream) => [stream.id, stream]))
  const localMembershipByStreamId = new Map(localMemberships.map((membership) => [membership.streamId, membership]))

  // One override per stream, shared by the touched loop and the stale loop so
  // the two field lists can't drift apart. Counters and mute membership merge
  // on SEPARATE freshness (counterTouchedAt vs mutedTouchedAt): a mute-only
  // write must not freeze that stream's counter triple against a fresher
  // server snapshot — the stream-scoped recurrence of the row-level bug.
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
      // Archived rows persist in db.streams (they ride bootstrap.archivedStreams),
      // so a fresh _cachedAt no longer implies active — promoting one here would
      // leak it into the active-only streams cache the sidebar seeds from.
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

    // Per-stream: local counter state wins only for streams actually touched
    // during the fetch window (see `counterTouchedAt`). The previous row-level
    // `_cachedAt` check let any one stream's write keep EVERY stream's local
    // count, so a drifted count survived reconnects indefinitely.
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
    // Same archived guard as the locally-fresher loop above: archived rows
    // persist in db.streams now, and this list must stay active-only.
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

    // The per-stream bootstrap carries the viewer's frontier (the field the
    // membership watermark used to ride). A present row overrides; a confirmed
    // absent row (null) is the never-read frontier. Absent field (payloads
    // cached before it shipped) leaves whatever the workspace map holds.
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
    // Activities are user-scoped: the reconnect bootstrap carries the viewer's
    // full unread set, so it is authoritative (no per-stream merge). The count
    // fields derive from it.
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

/**
 * Registers all workspace-level socket event handlers and returns a cleanup
 * function that unregisters them.
 *
 * Lives outside React so the SyncEngine can own handler lifecycle
 * independently of component mount/unmount cycles.
 */
export function registerWorkspaceSocketHandlers(
  socket: SyncEventSource,
  workspaceId: string,
  queryClient: QueryClient,
  refs: {
    getCurrentStreamId: () => string | undefined
    getCurrentUser: () => { id: string } | null
    subscribeStream: (streamId: string) => void
    refreshWorkspace: () => void
    /** Active only during a sync catch-up replay. When present, counter and
     *  preview updates fold into the batch instead of writing per-entry; the
     *  engine flushes the final state once when the window closes, so the badges
     *  and sidebar order never flicker through intermediate replay values.
     *  Absent → live, write-immediately. */
    getCatchUpBatch?: () => CatchUpBatch | null
    /** The engine's live-commit batch: one task's counter and preview writes
     *  fold into one transaction and one cache publication instead of two of
     *  each per event. Absent only for handlers built without an engine. */
    getLiveCommitBatch?: () => LiveCommitBatch | null
  }
): () => void {
  const abortController = new AbortController()

  // The seams every flickering write routes through: fold into the catch-up
  // batch when one is active, else commit immediately (live). Read-pointer
  // mirrors and feed invalidations are not coalesced — they stay on their own
  // immediate paths in the handlers below.
  const liveBatch = (): LiveCommitBatch | null => refs.getLiveCommitBatch?.() ?? null

  // `streamId` names the stream the mutation is about, so a background stream's
  // counter waits for its live write window instead of committing on its own.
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

  // Activity-feed invalidation seam. During catch-up it marks the feed stale on
  // the batch (one invalidation at flush) instead of refetching per replayed
  // entry; the batch path ignores `live` because the per-entry `hadActivity`
  // gate reads the not-yet-committed cache and is unreliable mid-replay — the
  // single flush settles it. Live path keeps the gate to avoid needless fetches.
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

  // The reconnect event gap for saved/scheduled rows (INV-53) is closed by the
  // workspace catch-up cursor, which replays the missed user-scoped sync-log
  // entries through these same handlers — so no blanket `savedKeys`/
  // `scheduledKeys` invalidation is needed here.

  const handleStreamCreated = async (payload: StreamPayload) => {
    if (payload.workspaceId !== workspaceId) return
    // A system-purpose stream (e.g. a persona-editor test scratchpad) is a real,
    // fully-functional stream, but not a sidebar entry: the editor mounts it
    // directly (StreamContent runs its own subscribe+bootstrap), so the workspace
    // layer must neither list it in the sidebar cache nor persist it to IDB. The
    // bootstrap query applies the same exclusion; both must agree (D6 revision).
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
        (payload.stream.type === StreamTypes.DM
          ? isDmParticipant
          : // Private streams (scratchpads, private channels) — only add to sidebar for the creator.
            // Other members are added via stream:member_added; docs take their access from the host.
            !isPrivate || isCreator || hostCached)

      // Ensure members are subscribed immediately for follow-up stream activity.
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

      // Cache to IndexedDB — skip other users' scratchpads to avoid stale
      // entries resurfacing on hydration if the event leaks during a deploy race.
      if (shouldCacheStream) {
        const existingStream = await db.streams.get([workspaceId, payload.stream.id])
        const mergedStream = existingStream ? mergeStreamByRevision(existingStream, cachedStream) : cachedStream
        await db.streams.put({ ...mergedStream, _cachedAt: now })
      }

      // Persist membership to IDB so sidebar correctly filters public channels.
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
    // For DMs the backend sends displayName: null (the name is derived from
    // the peer user on the frontend). Preserve whatever name is already cached.
    const isDmWithNullName = payload.stream.type === StreamTypes.DM && payload.stream.displayName == null

    queryClient.setQueryData<Stream>(streamKeys.detail(workspaceId, payload.stream.id), (old) => {
      if (!old) return payload.stream
      const merged = mergeStreamByRevision(old, payload.stream)
      return isDmWithNullName && old.displayName ? { ...merged, displayName: old.displayName } : merged
    })

    // Update stream bootstrap cache (preserves events, members, etc.)
    const bootstrapKey = streamKeys.bootstrap(workspaceId, payload.stream.id)
    const disconnectedBefore = queryClient.getQueryData<StreamBootstrap>(bootstrapKey)?.stream.disconnectedAt ?? null
    queryClient.setQueryData<StreamBootstrap>(bootstrapKey, (old) => {
      if (!old) return old
      const merged = mergeStreamByRevision(old.stream, payload.stream)
      const stream =
        isDmWithNullName && old.stream.displayName ? { ...merged, displayName: old.stream.displayName } : merged
      return { ...old, stream }
    })
    // A copy's connectedWorkspaces ends and restarts with its share, and only admins hear stream_connection:updated.
    // Stream bootstraps never refetch on mount, so a cached one that is not on screen refetches now too.
    const bootstrap = queryClient.getQueryData<StreamBootstrap>(bootstrapKey)
    if (bootstrap && (bootstrap.stream.disconnectedAt ?? null) !== disconnectedBefore) {
      void queryClient.invalidateQueries({ queryKey: bootstrapKey, refetchType: "all" })
    }

    // Update workspace bootstrap cache (sidebar) - handle visibility changes
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old?.streams) return old
      const exists = old.streams.some((s) => s.id === payload.stream.id)
      if (exists) {
        const isMember = old.streamMemberships?.some((m) => m.streamId === payload.stream.id)
        // Stream went private and user isn't a member — remove from sidebar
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
      // Stream not in list — add if now visible (e.g. became public)
      if (isOpenVisibility(payload.stream.visibility)) {
        return { ...old, streams: [...old.streams, { ...payload.stream, lastMessagePreview: null }] }
      }
      return old
    })

    // Update IndexedDB — use update() (partial merge) instead of put() (full replace)
    // to preserve cached fields not carried by the Stream payload, notably the
    // last-message preview and notification level. For DMs, also preserve the
    // resolved displayName since the backend sends null.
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

  // Both lists come from the server's archival verdict, which covers descendants the cache cannot see.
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
    // A descendant's open timeline reads its sealing ancestor off its own
    // bootstrap when the chain isn't in the stream cache; a nearer archived
    // ancestor already recorded there stays the answer.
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

    // Remove from workspace bootstrap cache (sidebar - sealed streams don't show)
    queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      const bootstrap = old as { streams?: Stream[] }
      if (!bootstrap.streams) return old
      return {
        ...bootstrap,
        streams: bootstrap.streams.filter((s) => !sealedIds.includes(s.id)),
      }
    })

    // The server drops a sealed stream's rows from the feed and the badge
    // counts; the held set follows so the badges fall with the sidebar entry.
    commitCounter((state) => sealedIds.reduce(dropActivitiesForStream, state))
    invalidateActivityFeed(true)
    invalidateArchivalLists()

    // Upsert IndexedDB — partial merge preserves lastMessagePreview etc.; a
    // missing row (swept while archived) is restored rather than silently lost.
    await upsertStreamRow(payload.stream)
    // The board gates on each card's own `rootArchived`, so the cards this
    // stream and its sealed descendants cover must carry the new verdict or
    // they keep showing until a refetch.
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
        // Merge to preserve lastMessagePreview.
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

    // Upsert IndexedDB — partial merge preserves lastMessagePreview etc.; a
    // missing row (swept while archived) is restored rather than silently lost.
    await upsertStreamRow(payload.stream)
    // Unarchiving under a still-archived ancestor is inert: the stream and its
    // descendants stay sealed, so the board verdicts and the descendants'
    // sealing-ancestor pointers keep standing.
    if (await hasArchivedAncestorInCache(workspaceId, payload.stream)) return
    // Released rows come back through the feed refetch; the held set has no
    // local copy of them, so badges for the released streams wait on it.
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

  // A guest's roster holds only the people of what they read, so someone who
  // appears later stays unknown until the roster is fetched again.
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
      // Requested ids stay eligible, so the next trigger retries.
      console.warn("Failed to fetch the people roster", error)
      return
    }
    if (abortController.signal.aborted) return
    // A workspace_user event or bootstrap refetch landing in flight is newer than
    // this response, which could resurrect a removed user or undo a newer profile.
    if (cachedRoster() !== before) {
      rosterRerun = true
      return
    }

    const fetchedIds = new Set(users.map((u) => u.id))
    const now = Date.now()
    // IDB commits before any cache sees the roster, so a failed write leaves the
    // requested ids eligible and the caches unchanged.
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

    // Update IndexedDB and the in-memory cache so a freshly-mounted reader's
    // first synchronous render (before useLiveQuery resolves) sees this update.
    const cachedUser = { ...toWorkspaceUser(user), _cachedAt: now }
    await db.workspaceUsers.put(cachedUser)
    upsertWorkspaceUserInCache(workspaceId, cachedUser)
  }

  // Handle stream read (from other sessions of the same user)
  // Backend marks ALL stream activity as read (mentions + message notifications)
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

    // Read frontier (sole source): the payload carries the server's post-write
    // frontier, applied immediately so the unread divider tracks even mid
    // catch-up. Advance semantics — a replayed/stale event never moves it
    // backward. Legacy payloads may omit lastReadSequence: event ids are NOT
    // order-comparable, so a sequence-less event can never be safely merged over
    // an EXISTING frontier — skip the mutation and rely on the next bootstrap to
    // reconcile. Seeding a row where no frontier exists is allowed.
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
      // Same legacy guard as the cache merge above: a sequence-less event never
      // overwrites an EXISTING row — it may only seed one.
      if (!sequenceLess || existingRow === undefined) {
        const rowSeq = advanceFrontier.lastReadSequence != null ? BigInt(advanceFrontier.lastReadSequence) : null
        const storedSeq = existingRow?.lastReadSequence != null ? BigInt(existingRow.lastReadSequence) : null
        if (storedSeq == null || rowSeq == null || rowSeq >= storedSeq) {
          await putReadStateIdb(workspaceId, payload.streamId, advanceFrontier, now)
        }
      }
    })

    invalidateActivityFeed(hadActivity)

    // Dismiss push notification for this stream (fast path when the app is open)
    postClearNotifications(workspaceId, payload.streamId)
  }

  // Handle a read-pointer SET ("mark as unread") — from this or another session
  // of the same user. Mirrors the pointer backward and SETs the unread count;
  // never dismisses notifications (this re-unreads, it doesn't clear).
  const handleStreamReadSet = async (payload: StreamReadSetPayload) => {
    if (payload.workspaceId !== workspaceId) return

    commitCounter((state) =>
      applyStreamReadSet(state, payload.streamId, payload.lastReadOrdinal, payload.readMessageIds)
    )

    // Read frontier (sole source): explicit unread is one of the few authorized
    // downward moves — SET, not max-merge (a null watermark parks before the
    // first message and must beat any stale stored value).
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

  // Handle a sparse-read snapshot (`stream:read_messages`) from a conversation
  // surface — this or another session of the same user. Mirrors the read
  // watermark, SETs the overlay to the absolute post-write snapshot, and
  // dismisses this stream's push notification (the user read here).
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

  // Handle all streams read (from other sessions of the same user)
  const handleStreamReadAll = async (payload: StreamsReadAllPayload) => {
    if (payload.workspaceId !== workspaceId) return

    // Counter fold (absolute read positions + overlay clearing) and the
    // canonical frontier rows persist in ONE transaction: folded into the
    // catch-up batch when one is active (its flush covers every table the
    // replay touched), else committed live through commitReadAll. The additive
    // `frontiers` snapshot carries each updated stream's post-write watermark;
    // legacy payloads omit it — counter behavior only, frontier rows untouched.
    // The live batch takes the same pair, so a read-all and the events before it
    // commit from ONE ordered buffer: routing it around the batch would open its
    // transaction at handler time and drop held rows BEFORE the buffered fold
    // inserts them, resurrecting an already-read mention.
    const batch = refs.getCatchUpBatch?.() ?? liveBatch()
    if (batch) {
      batch.applyCounter((state) => applyStreamsReadAllOrdinals(state, payload.reads))
      batch.applyReadAllFrontiers(payload.frontiers)
    } else {
      await commitReadAll(queryClient, workspaceId, payload.reads, payload.frontiers)
    }

    // Standalone frontier (read cutover): read_all carries ordinals, no event
    // ids, so the frontier VALUES can't move here — but stamp the rows so an
    // in-flight bootstrap's per-stream merge keeps this stream's local row
    // instead of restoring a pre-read_all snapshot (same touched-at rule the
    // counter triple gets via commitCounter). Without the stamp the snapshot
    // regresses the frontier until the next bootstrap re-fetches it.
    await db.transaction("rw", [db.streamReadState], async () => {
      const now = Date.now()
      const rowIds = payload.streamIds.map((streamId) => `${workspaceId}:${streamId}`)
      const rows = (await db.streamReadState.bulkGet(rowIds)).filter((row) => row !== undefined)
      if (rows.length > 0) await db.streamReadState.bulkPut(rows.map((row) => ({ ...row, _cachedAt: now })))
    })

    invalidateActivityFeed(true)

    // Dismiss push notifications for all read streams (fast path when the app is open)
    for (const streamId of payload.streamIds) postClearNotifications(workspaceId, streamId)
  }

  // Handle a sidebar Inbox hold-membership flip (this or another session):
  // `clearInbox`, or the server crossing its own inbox_held threshold on a
  // read. Routes through the same commitCounter seam as every other counter
  // event, so a catch-up replay folds it with the rest instead of writing
  // per-entry.
  const handleStreamInboxUpdated = (payload: StreamInboxUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    commitCounter((state) => applyInboxHeld(state, payload.streamIds, payload.held))
  }

  // Handle a notification-level change made in another session of this user.
  // Keeps the mute/notify badge live across tabs/devices (otherwise it stays
  // stale until the next reconnect merge).
  const handleStreamNotificationLevelUpdated = async (payload: StreamNotificationLevelUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    // The Inbox, unread and mute badges read `unreadState.mutedStreamIds`, a
    // derived set — NOT the membership row's notificationLevel — so the muted
    // set moves alongside the membership caches, for this stream and the
    // threads inheriting its level.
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

    // Stream bootstrap membership mirror — drives the settings dialog's level.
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

    // Persist to IDB so both the membership and the muted set survive a remount
    // without a re-bootstrap; `db.streamMemberships` backs the settings dialog.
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

  // Handle stream activity (when a new message is created in any stream)
  // Always updates the preview; sets unread from the absolute message ordinal
  // (own messages and viewing advance the read position instead of raising it).
  const handleStreamActivity = (payload: StreamActivityPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const stopActivityApply = getPerfCapture().time("stream.activityApply")
    try {
      if (payload.lastMessagePreview.authorType === "user") refreshGuestRosterForUnknown(payload.authorId)
      const isViewingStream = refs.getCurrentStreamId() === payload.streamId

      // If not viewing this stream and it has an active bootstrap observer,
      // invalidate so it refetches. Dormant queries are not touched — IDB
      // already has the latest data via socket writes, so navigation will
      // read from useLiveQuery without a redundant HTTP refetch.
      if (!isViewingStream) {
        queryClient.invalidateQueries({
          queryKey: streamKeys.bootstrap(workspaceId, payload.streamId),
          type: "active",
        })
      }

      // Preview (cache + IDB) drives the activity-ordered sidebar. Coalesced
      // during catch-up so the list re-sorts once on the final order instead of
      // jumping as every replayed message advances a stream's preview time.
      commitPreview(payload.streamId, payload.lastMessagePreview)

      // Counter: membership and author identity resolve from the workspace
      // bootstrap, then the absolute ordinal apply folds through commitCounter.
      // Own messages never raise unread because the server advances the author's
      // pointer in the send transaction. An open route is not evidence that an
      // incoming message crossed the viewport frontier, so other authors always
      // raise unread until the read commit acknowledges it.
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

  // Runs workspace-wide so streams the viewer isn't looking at stay live. Indicators
  // key on the exact stream and on the timeline row the session hangs under, never
  // on the root.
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
      // Progress arrives per step, but only for the stream/parent rooms this viewer
      // has joined (trace-emitter emits to streamRoom + parentRoom, never workspace-
      // wide). Once the session is tracked only the live counts change, so fold them
      // in without paying the IDB lookup per step.
      if (hasAgentSession(workspaceId, payload.sessionId)) {
        updateAgentSessionProgress(workspaceId, payload.sessionId, {
          stepCount: payload.stepCount,
          messageCount: payload.messageCount,
          currentStepType: payload.currentStepType,
        })
        return
      }
      // Same race as `activity_started`: a thread's row can still be missing from
      // IDB here, and the payload's own anchor is the only one we get.
      const anchor = await resolveStreamAnchor(payload.streamId)
      upsertAgentSession(workspaceId, {
        sessionId: payload.sessionId,
        streamId: payload.streamId,
        rootStreamId: anchor?.rootStreamId ?? payload.streamId,
        parentAnchorId: anchor?.parentAnchorId ?? payload.parentMessageId ?? null,
        triggerMessageId: payload.triggerMessageId,
        personaName: payload.personaName,
        // Progress carries no start time; anchor sort order to arrival.
        startedAt: new Date().toISOString(),
        currentStepType: payload.currentStepType,
        stepCount: payload.stepCount,
        messageCount: payload.messageCount,
      })
    })

  const handleAgentActivityStarted = (payload: AgentActivityStartedPayload) =>
    enqueueAgentActivity(async () => {
      // This event is emitted ahead of `stream:created` so the parent timeline can
      // light up immediately — the thread's row is regularly not in IDB yet, so the
      // payload's own ids stand in rather than dropping the only start signal.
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

  // `updatedAt` of the substep currently applied per session. Decrypts run outside
  // the queue and therefore race each other, so this stamp — not arrival order —
  // decides: an older-or-equal stamp is dropped rather than applied.
  const appliedSubstepAt = new Map<string, string>()

  const applySubstepText = (sessionId: string, text: string, updatedAt: string): void => {
    const applied = appliedSubstepAt.get(sessionId)
    if (applied !== undefined && updatedAt <= applied) return
    appliedSubstepAt.set(sessionId, updatedAt)
    updateAgentSessionProgress(workspaceId, sessionId, { substep: text })
  }

  // Ephemeral phase text for the current step. An E2E session's substep is sealed
  // under the stream key, so decrypt it the same way the trace hook does; a locked
  // session or a failed open just skips (the substep is ephemeral).
  // The decrypt runs OUTSIDE `agentActivityQueue`: a chatty tool loop would
  // otherwise backlog the serial queue and leave a terminal
  // `agent_session:completed` waiting behind pending opens (spinner still lit
  // after the agent finished). Only the synchronous apply is enqueued. An
  // untracked session bails before any crypto.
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

  // agent_session:completed/failed reach this socket in two shapes: the
  // stream-scoped outbox form `{ workspaceId, streamId, event }`, and a flat
  // session-room form `{ sessionId }` (trace-emitter/orphan-cleanup/enclave/
  // public-api) delivered whenever the trace dialog holds the session room open
  // on this same shared socket. Read the id from either and remove by it —
  // removal is stream-agnostic and a no-op for an id this workspace never tracked.
  const handleAgentSessionEndedActivity = (payload: {
    workspaceId?: string
    streamId?: string
    event?: StreamEvent
    sessionId?: string
  }) =>
    enqueueAgentActivity(() => {
      if (payload.workspaceId !== undefined && payload.workspaceId !== workspaceId) return
      const sessionId = (payload.event?.payload as { sessionId?: string } | undefined)?.sessionId ?? payload.sessionId
      if (!sessionId) return
      appliedSubstepAt.delete(sessionId)
      removeAgentSession(workspaceId, sessionId)
    })

  // Handle stream display name updated (from auto-naming service)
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
    // Same exclusion as handleStreamCreated: the creator's own member_added for a
    // system-purpose stream must not add it to the sidebar/IDB either — this was
    // the second add path and the one that leaked the test scratchpad.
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
        // Joining a room the guest reads is new evidence they share it, so an
        // earlier miss no longer stands.
        rosterUnresolved.delete(payload.memberId)
        refreshRosterForUnknown(guestRoster, payload.memberId)
      }
    }

    // A bot joining may be a personal bot the viewer's roster doesn't hold
    // (visibility-scoped) — upsert the carried metadata so the new participant
    // renders with its name/avatar instead of the generic bot fallback.
    if (payload.bot) {
      const bot = payload.bot
      updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
        const exists = old.bots?.some((b) => b.id === bot.id)
        if (exists) return old
        return { ...old, bots: [...(old.bots ?? []), bot] }
      })
      await db.bots.put({ ...bot, _cachedAt: Date.now() })
    }

    // Update stream bootstrap members list (humans) or botMemberIds (bots)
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

    // If the added member is the current user, add to streamMemberships + sidebar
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
    // A host this viewer could not see before arrives without its docs (their stream:created went to the host's
    // room) or the activity hidden while it was unreadable; the bootstrap lists both through the root's access.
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

  // Archived threads live only in IndexedDB and `archivedStreams`, so the active cache alone would miss them.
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
    // The server hides an unreadable stream's rows from the feed and the badge counts.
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
      // The cached bootstrap observers do not fetch; ask the SyncEngine to reload through its canonical owner.
      refs.refreshWorkspace()
      void queryClient.invalidateQueries({ queryKey: docKeys.list(workspaceId) })
      return
    }

    await applyDocMove(queryClient, workspaceId, payload)
  }

  const handleStreamMemberRemoved = async (payload: { workspaceId: string; streamId: string; memberId: string }) => {
    if (payload.workspaceId !== workspaceId) return

    // Update stream bootstrap members list (humans) and botMemberIds (bots)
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

    // If the removed member is the current user, remove from streamMemberships
    // and remove private streams from sidebar (no longer visible)
    const old = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
    if (!old) return
    const currentUser = refs.getCurrentUser()
    const currentMember = currentUser && getWorkspaceUsers(old).find((u) => u.workosUserId === currentUser.id)
    if (!currentMember || payload.memberId !== currentMember.id) return

    const removedStream = old.streams?.find((s) => s.id === payload.streamId)
    // Threads carry no access of their own (INV-62): leaving one revokes nothing.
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
      // Threads carry no access of their own (INV-62): a private root's revocation takes them along.
      ...(shouldRemoveFromSidebar
        ? [pruneUnreadableStreams((s) => s.id === payload.streamId || s.rootStreamId === payload.streamId)]
        : []),
      // The cards this stream contributed are unreadable now — drop them
      // rather than leave them rendering off the cache.
      ...(shouldRemoveFromSidebar ? [removeBoardConversationsForStream(workspaceId, payload.streamId)] : []),
    ])
  }

  // Handle user preferences updated (from other sessions of the same user)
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

  // Handle sidebar config updated (from other sessions of the same user)
  const handleSidebarConfigUpdated = async (payload: SidebarConfigUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    // Normalize at the write boundary so an event from a not-yet-upgraded
    // backend (missing quickLinks) can't seed an incomplete document into the
    // query cache / IDB for any reader that bypasses useSidebarConfig.
    const config = normalizeSidebarConfig(payload.sidebarConfig)

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      return { ...old, sidebarConfig: config }
    })

    // Write to IDB so the IDB-backed sidebar store hook reacts immediately.
    await db.sidebarConfigs.put({
      id: workspaceId,
      workspaceId,
      config,
      _cachedAt: Date.now(),
    })
  }

  // Handle workspace settings updated (an admin changed the workspace default
  // schedule). Workspace-scoped, so every member receives it. Lives only in the
  // bootstrap query cache — no IDB table — matching how it's read.
  const handleWorkspaceSettingsUpdated = (payload: WorkspaceSettingsUpdatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    // Invalidate (forcing a refetch) when the bootstrap isn't cached yet so the
    // event isn't dropped if it lands before the bootstrap fetch settles (INV-53).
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

  // Handle feature flags updated (a platform admin toggled a flag from the
  // backoffice). Two scope-routed events, each patching only its own raw layer
  // and leaving the other intact; the hook re-resolves (INV-53 via the guard).
  // The patched layers are also written back to the persisted metadata row so a
  // warm restart before the next bootstrap repaints the live value, not a stale
  // one — the whole point of persisting layers is first-render correctness.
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

  // An admin committed a persona (built-in agent) config override. Workspace-
  // scoped — every member inherits the built-in — carrying the resolved light
  // persona so display-name/avatar caches update without a refetch. The light
  // payload lacks systemPrompt/tools/etc., so merge its fields onto the existing
  // rows rather than replacing them: the timeline reads name/avatar from
  // `db.personas` via `useWorkspacePersonas`, and the bootstrap cache keeps the
  // list in sync for the next seed. The editor's own config query is refetched
  // so a concurrent admin's change is reflected.
  const handleAgentConfigUpdated = async (payload: {
    workspaceId: string
    agentId: string
    persona: PersonaListItem
  }) => {
    if (payload.workspaceId !== workspaceId) return

    const { id, slug, name, description, avatarEmoji, avatarUrl, model, status } = payload.persona
    // status rides along so an archive/unarchive flips the cached row — the
    // store-backed companion roster filters on it without a refetch.
    const patch = { slug, name, description, avatarEmoji, avatarUrl, model, status }
    // A fork broadcasts a NEW custom/personal row that no existing row covers —
    // upsert it so the roster and actor rendering reflect it live (the list
    // payload lacks the full row, so synthesize the non-display fields; a
    // bootstrap resync fills them in). A personal (`kind: "personal"`) row is
    // workspace-scoped and owned; only its owner ever receives the broadcast.
    const synthesized = cachedPersonaFromListItem(payload.persona, workspaceId)
    updateBootstrapOrInvalidate(queryClient, workspaceId, (old) => {
      const personas = old.personas ?? []
      if (personas.some((persona) => persona.id === id)) {
        return { ...old, personas: personas.map((persona) => (persona.id === id ? { ...persona, ...patch } : persona)) }
      }
      return { ...old, personas: [...personas, synthesized] }
    })
    // Upsert into IDB: update the display fields if present, else insert the synthesized row.
    const existing = await db.personas.get([workspaceId, id])
    if (existing) await db.personas.update([workspaceId, id], { ...patch, _cachedAt: Date.now() })
    else await db.personas.put(synthesized)

    queryClient.invalidateQueries({ queryKey: personaKeys.config(workspaceId, payload.agentId) })
    queryClient.invalidateQueries({ queryKey: personaKeys.list(workspaceId) })
  }

  // Handle activity created (mentions, notification-level activities, reactions, self rows)
  const handleActivityCreated = (payload: ActivityCreatedPayload) => {
    if (payload.workspaceId !== workspaceId) return

    const a = payload.activity
    // Route focus alone cannot dismiss an activity: the viewer may be detached
    // above the tail or have the timeline covered. Hold the row until a concrete
    // viewport frontier produces the coupled read commit.
    // The held set is the source of truth (D3/D4): upsert the row by its stable
    // id so a replayed event (sync-log catch-up, INV-53) updates in place rather
    // than duplicating; the derived counts follow. Self rows are skipped inside
    // upsertActivity. The badge derives from the held rows, never a separately
    // maintained number.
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

    // Invalidate activity feed so it refetches when the page is mounted
    // (coalesced to one invalidation at flush during catch-up).
    invalidateActivityFeed(true)
  }

  // Cross-device activity-read propagation: rows flipped to read in another
  // session (per-row click, stream open, mark-all). Drop by id — idempotent
  // with this device's own optimistic mutations — and always invalidate the
  // feed: a mounted feed page can show rows the 200-cap held set doesn't.
  // Push banners dismiss per distinct stream only when the server populated
  // streamIds (stream/all scope); per-row reads carry none so a grouped
  // banner representing sibling unread rows stays.
  const handleActivityRead = (payload: ActivityReadPayload) => {
    if (payload.workspaceId !== workspaceId) return
    if (payload.activityIds.length === 0) return

    commitCounter((state) => dropActivitiesById(state, payload.activityIds))
    invalidateActivityFeed(true)

    for (const streamId of new Set(payload.streamIds)) postClearNotifications(workspaceId, streamId)
  }

  // GAM memo extraction: surface new memos in the memory explorer without a
  // manual refresh. memo:created is routed to the memo's source root (or its
  // owner, for a user-scoped memo) — never workspace-wide — but registration
  // is per event type on the one workspace socket/gate, so a room-delivered
  // event and its catch-up replay both land here. Registering per stream would
  // only duplicate the invalidation. The in-situ timeline row rides the
  // separate stream:memos_captured event (stream-sync).
  const handleMemoCreated = (payload: { workspaceId: string; memoId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: memoKeys.searches(workspaceId) })
  }

  // Invitation lifecycle (sent / accepted / revoked / link-created /
  // link-claimed): heal the settings → users invitation list for every admin,
  // not just the one who performed the mutation. The five events are
  // permission-scoped to members:write holders (delivery-groups.ts) — logged and
  // emitted to that group only — so registering here both updates an open list
  // live and replays through the sync catch-up cursor on reconnect, the same
  // query a viewer's own send/revoke/resend mutation already invalidates. Every
  // payload carries workspaceId; the differing per-event fields are unused since
  // we only invalidate.
  const handleInvitationChanged = (payload: { workspaceId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: invitationKeys.list(workspaceId) })
  }

  // Shared write path for attachment-state socket events (transcoded,
  // thumbnailed, upload status): apply `transform` to the matching attachment
  // summary in the message's cached `attachments` array, in both IDB and the
  // live bootstrap query. Falls back to an active-bootstrap invalidation when
  // the event row isn't cached yet.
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

    // The message row may still be waiting in a background stream's write window.
    const pending = liveBatch()?.settle(streamId)
    if (pending) await pending
    if (!(await updateMessageEvent(workspaceId, streamId, messageId, updatePayload))) {
      queryClient.invalidateQueries({
        queryKey: streamKeys.bootstrap(workspaceId, streamId),
        type: "active",
      })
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

  // Handle attachment transcoded (video processing completed or failed)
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

  // Image thumbnail ready — patch the attachment's intrinsic dimensions into
  // cached message events so the inline image box reserves the right size even
  // when the message was sent before the thumbnail worker finished.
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

  // Audio processing settled — the card turns playable and picks up its waveform and duration.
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

  // Reserved upload state changed (settled clean/blocked, failed, abandoned) —
  // a message binds an attachment while its bytes are still uploading and the
  // stored content is never revisited, so this event is what flips an
  // already-rendered timeline chip. Settled-safe state is encoded by REMOVING
  // the pending markers, matching the summary wire shape (absence = safe).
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

  // Saved messages — write-through to IDB and invalidate TanStack caches so
  // cross-device saves reflect on every open tab without a refresh.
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

  // Board hide/mute changed on another device — patch the exclusion store so the
  // reactive board re-filters with no refetch.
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
    // The bootstrap's connectedWorkspaces names the channel's partners in its header and mention picker.
    void queryClient.invalidateQueries({
      queryKey: streamKeys.bootstrap(workspaceId, payload.connection.streamId),
      refetchType: "all",
    })
  }

  const handleSavedReminderFired = async (payload: SavedReminderFiredPayload) => {
    if (payload.workspaceId !== workspaceId) return
    // Update the cached row so the badge flips to "reminded" immediately. The
    // persistent surface is the Activity feed (backend emits `activity:created`
    // for the saved_reminder row) — we deliberately don't pop a toast here so
    // there's one canonical notification path.
    await persistSavedRows(workspaceId, [payload.saved])
    queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
  }

  // Saved suggestions — pull-only pile. Any upsert (new suggestion, accept, or
  // dismiss elsewhere) just invalidates the suggested list; the query refetches
  // the authoritative page. No IDB: suggestions are low-volume and never the
  // offline-critical surface.
  const handleSavedSuggestionUpserted = (payload: SavedSuggestionUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    queryClient.invalidateQueries({ queryKey: savedSuggestionKeys.list(workspaceId, "suggested") })
  }

  // Scheduled messages — write-through to IDB and invalidate TanStack lists
  // so the To send / Sent tabs and the per-stream composer popover reflect
  // cross-tab and cross-device state without a refresh.
  const handleScheduledUpserted = async (payload: ScheduledMessageUpsertedPayload) => {
    if (payload.workspaceId !== workspaceId) return
    // If the row carries a clientMessageId, sweep any optimistic placeholder
    // sharing that key — the operation queue's `replaceLocalScheduledRow`
    // already does this when the POST returns, but a socket event can race
    // ahead of the executor and we don't want both rows visible briefly.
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
    // Persist the (now status='sent') row so the Sent tab picks it up; the
    // live message itself has already been broadcast through the standard
    // message:created path so the in-stream timeline updates separately.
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

  // Labels — every label is owner-scoped, so these arrive only in the owning
  // actor's user room. The receiving client just writes the row.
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
      // Backend archive drops assignments in the same transaction without
      // per-row unassign events (see label service) — mirror that here so a
      // deleted label's chips disappear immediately.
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

  // Assignments are owner-scoped — they reach only the applying actor's user
  // room. Generic over resourceType: the
  // handler never special-cases what kind of resource was labeled.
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

  // Drafts (Stage 3) — user-scoped, so these arrive only in the author's own
  // room. Apply is drift-aware (splits locally on a collision with unpushed
  // edits); see draft-sync.ts. The store layer (IDB + draft-store cache), not
  // the TanStack workspace bootstrap, is the draft read model.
  const handleDraftUpserted = async (payload: DraftUpsertedPayload) => {
    await applyDraftUpserted(payload, workspaceId)
  }

  const handleDraftDeleted = async (payload: DraftDeletedPayload) => {
    await applyDraftDeleted(payload, workspaceId)
  }

  // Conversation events feed the board's IDB store, the board's read authority
  // (it reads reactively from it, like the timeline reads `events`). The
  // created/updated events carry the conversation aggregate for every touched
  // conversation, so merging them re-sorts the board in place on
  // `lastActivityAt` without a refetch — the live half of the board's rails.
  // A card we don't have cached can't be rendered from the aggregate alone (the
  // message bodies aren't in the event), so refresh the board head to hydrate it.
  // Mark every matching board-list query stale (so a closed board refetches on
  // reopen) but only refetch the ones with active observers now. The viewer's own
  // sends are already reflected optimistically, and reconcile when their echo
  // merges here.
  const handleConversationUpserted = async (payload: {
    workspaceId: string
    conversation: ConversationWithStaleness
    settlingMessageIds?: string[]
  }) => {
    if (payload.workspaceId !== workspaceId) return
    await mergeBoardConversation(
      workspaceId,
      payload.conversation.id,
      payload.conversation,
      payload.settlingMessageIds
    ).then((merged) => {
      if (merged) return
      queryClient.invalidateQueries({
        queryKey: [...conversationKeys.all, "workspaceList", workspaceId],
        refetchType: "active",
      })
      // A post fetched by id (deep link, search, in-stream list, past the board
      // cursor) has no IDB row, so the merge above reached nothing and the
      // panel would sit on its 60s-stale copy — the settling mark would never
      // appear or fade. Patch the by-id cache in place when it holds the row
      // (no refetch, panel stays live); otherwise mark it stale.
      const boardPostKey = conversationKeys.boardPost(workspaceId, payload.conversation.id)
      const cached = queryClient.getQueryData<BoardPost>(boardPostKey)
      // A patched post must stay internally consistent, like
      // mergeBoardConversation: prune rendered rows to the new membership, and
      // if the OPENER left the membership the post's shape can't be patched —
      // refetch instead of rendering a non-member opening.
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

  // A conversation can span its root + the root's threads (one root).
  // When a reply lands in a stream the card's snapshot
  // didn't list (a convert-to-thread, or a cross-stream continuation), record
  // that stream on the board row so the card subscribes to its rail and draws the
  // member live — no board refetch. The aggregate `conversation:updated` re-sorts
  // the card; this only widens its stream set.
  // Incoming DM call ring (user-scoped: lands in the account's user room, so it
  // reaches every device this user has open). One attempt id = one ring across
  // devices; the store drops a ring already past its deadline (stale replay).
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

  // Ring settled anywhere (accept on another device, decline, cancel, expire) →
  // drop the overlay on this device too.
  const handleCallInvitationSettled = (payload: { workspaceId: string; attemptId: string }) => {
    if (payload.workspaceId !== workspaceId) return
    settleIncomingCall(payload.attemptId)
  }

  // Live-call presence for the sidebar dot (roadmap 1.4). These reach the
  // workspace room (public channels) or the viewer's user room (private/DM),
  // which the sidebar renders from even when the stream room isn't joined. Calls
  // live only on non-thread roots today, so rootStreamId equals streamId.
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
    // Do NOT leave workspace room here. Multiple hooks perform ws joins and Socket.io
    // rooms are not reference-counted; one leave can drop member-scoped delivery.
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

/**
 * Shred a WorkspaceBootstrap response into individual IDB tables.
 *
 * For workspace-scoped entities (streams, users, memberships, etc.), this
 * is a REPLACE: entities not in the bootstrap snapshot are deleted if they
 * were written before this bootstrap (`_cachedAt < now`). Entities written
 * concurrently by socket handlers (`_cachedAt >= now`) are preserved.
 *
 * This prevents stale data from accumulating across environments or DB resets.
 */
/**
 * Upsert a stream row into IDB. Partial-merges onto an existing row so the
 * socket payload doesn't clobber fields it never carries (lastMessagePreview,
 * membership). When no row exists — an archived root swept before it was
 * unarchived live — a fully-mapped row is put instead, so a live
 * archive/unarchive can't silently drop the local row (INV-11: no silent loss).
 */
/**
 * Whether a cached stream above `stream` along `parentStreamId` is archived.
 * Reads the whole workspace's stream rows once (one indexed query) rather than
 * one `get` per hop. A missing link resolves as not archived: the server sent
 * the unarchive, so absent contrary evidence the release is applied.
 */
async function hasArchivedAncestorInCache(workspaceId: string, stream: Stream): Promise<boolean> {
  if (!stream.parentStreamId) return false
  const rows = await db.streams.where("workspaceId").equals(workspaceId).toArray()
  const byId = new Map(rows.map((row) => [row.id, row]))
  return findArchivedAncestor(stream, (id) => byId.get(id)).sealedBy !== null
}

/**
 * Merge a stream change into every cache that holds the stream, by revision. `incoming` may derive the change from
 * the cached row, for a change that depends on the stream's type.
 */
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
  /** The companion every moved thread takes; absent when only the doc itself is known to have moved. */
  threadCompanion?: { companionMode: CompanionMode; companionPersonaId: string | null }
}

/**
 * Re-home a moved doc and its subtree in every stream cache: the doc takes the server's row, the streams below it the
 * new root's access settings. Idempotent, so the mover's own response and the later socket event apply alike.
 */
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

/**
 * Map slim archived-root `Stream` rows (bootstrap.archivedStreams — no preview
 * or membership joins) to `CachedStream` rows, merging onto any existing row so
 * a live-archived row's `lastMessagePreview`/membership/`contextBag` survive a
 * reload's bootstrap apply. When no local row exists, the result is just the
 * plain stream fields stamped with `_cachedAt`.
 */
export interface AppliedWorkspaceBootstrap {
  bootstrap: WorkspaceBootstrap
  /** True when the apply wrote at least one row (or singleton) to IDB. */
  anyChanged: boolean
}

// The top-level `WorkspaceBootstrap` fields the 14-table row diff DOES cover:
// `anyChanged` already answers for them, and comparing them below would
// re-introduce the deep walk this gate exists to avoid. That delegation is
// sound only while every writer that mutates these rows in IDB also patches
// the bootstrap query cache — an IDB-only writer would leave the query cache
// permanently stale behind an anyChanged=false apply.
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

// A new `WorkspaceBootstrap` field must be classified: either add it to
// BootstrapRowCoveredField or list it above, or this assignment fails to compile.
type UnclassifiedBootstrapField = Exclude<BootstrapNonRowField, (typeof BOOTSTRAP_NON_ROW_FIELDS)[number]>
const _bootstrapFieldsExhaustive: UnclassifiedBootstrapField extends never ? true : false = true
void _bootstrapFieldsExhaustive

/**
 * Whether two bootstraps agree on every field the row diff cannot speak for.
 * `workspaceSettings` carries server-synthesized stamps like the preferences
 * row, so it compares under the same ignore set.
 */
export function bootstrapNonRowFieldsEqual(a: WorkspaceBootstrap, b: WorkspaceBootstrap): boolean {
  return BOOTSTRAP_NON_ROW_FIELDS.every((field) =>
    field === "workspaceSettings"
      ? semanticEqual(a[field], b[field], SERVER_STAMP_IGNORED_KEYS)
      : semanticEqual(a[field], b[field])
  )
}

/**
 * The seed array for a table: the array the in-memory cache already holds when
 * the diff wrote nothing for that table, so the store can skip the `set` and
 * every downstream memo keeps its input identity (D11). The length guard covers
 * the one zero-write shape that still changes the list: a row the payload
 * dropped is merged away without any write, and the sweep's per-table deleted
 * count covers the case where a socket add and a sweep delete balance lengths.
 * A socket write landing between the merge and this seed still drifts the reused
 * array; that window is bounded by the next liveQuery emission.
 */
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

  // Build membership lookup for O(1) access when merging onto streams
  const membershipByStream = new Map(bootstrap.streamMemberships.map((sm) => [sm.streamId, sm]))

  // Effective sidebar config for the in-memory seed below. If a newer
  // `sidebar_config:updated` landed during the fetch window we keep the local
  // row (the IDB write is skipped) and must seed that value, not the older
  // snapshot, so the in-memory cache doesn't briefly regress to the old preset.
  let effectiveSidebarConfig = bootstrap.sidebarConfig

  // The merged (server ⊕ fresh-local) counter fields, assigned inside the
  // transaction; seeded into the in-memory cache and returned so the query
  // cache carries the same values as IDB.
  let effectiveUnread = mergeBootstrapUnreadFields(bootstrap, undefined, fetchStartedAt)

  // The standalone read-frontier map the caller writes to the query cache and
  // the in-memory seed rows — assigned inside the transaction so a frontier
  // touched during the fetch window is preserved in ALL three surfaces (IDB,
  // cache, seed) instead of regressing to the snapshot. `undefined` until the
  // bootstrap carries a map; an omitted map leaves every surface untouched.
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

  // Per-table write counts, so the in-memory seed can hand back the array the
  // cache already holds for every table that wrote nothing (D11).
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

  // One transaction over every table so they commit together and each table's
  // `useLiveQuery` fires once — one settle, not a per-table trickle. Parallel
  // independent writes (the previous shape) commit a micro-transaction each, so
  // the sidebar / badges / memberships re-render table-by-table; that is visible
  // on a reconnect-collapse that lands here with no apply window held (and on a
  // cold first connect). Mirrors applyReconnectBootstrapBatch. The conditional
  // unread/prefs/sidebar writes are inlined (read→check→write stays atomic,
  // INV-20) rather than nested transactions.
  // Stale-entity deletes ride the same transaction as the upserts so a rename
  // and an archive land in one commit, never as two visible states.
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
        // Archived roots ship slim (no preview/membership) but must persist so
        // every `useWorkspaceStreams` consumer (drafts, name resolution) keeps
        // seeing them across a reload. Not added to the TanStack bootstrap
        // `streams` cache — that list stays active-only.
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
      // Meet Ariadne never un-happens: a snapshot fetched before the click must not clear it.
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

      // Per-stream merge with concurrent socket writes (INV-20): the server
      // snapshot wins except for streams whose local counter state was touched
      // during the fetch window. The previous row-level `_cachedAt` skip let
      // one busy stream veto the whole server snapshot, so a drifted local
      // count never healed.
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

      // Standalone read frontier (read cutover), same per-stream freshness rule
      // as the counter triple above: the server snapshot wins except for
      // streams whose local row was touched during the fetch window (a live
      // read/read_set/read_messages/read_all or an optimistic mutation stamped
      // its `_cachedAt`). Restoring the snapshot there could regress a frontier
      // the snapshot predates — INCLUDING an explicit unread, a sanctioned
      // downward move no max(sequence) rule can represent, so freshness (not
      // sequence) decides. The map enumerates member streams only; rows it
      // omits (nonmember thread lazy state) are never touched here — upsert,
      // no sweep. Absent map (pre-cutover payload) → no write at all; frontier
      // readers fall back to the membership mirror.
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
            // Touched during the fetch window: preserve the local cache+IDB row
            // exactly, and carry its frontier into the returned map so the
            // query cache the caller writes doesn't regress either.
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

      // Rows absent from the bootstrap and written before the fetch started
      // are stale; rows socket handlers wrote during the fetch survive. With
      // no fetchStartedAt nothing is swept.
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

  // Populate in-memory cache so useLiveQuery hooks return real data on first
  // synchronous render (the default value). Without this, every component sees
  // empty arrays for one render cycle until the async IDB read resolves.
  const stopSeed = capture.time("bootstrap.seed")
  const anyChanged = rowsWritten > 0 || deletions.total > 0
  const previousTables = getCachedWorkspaceTables(workspaceId)
  seedWorkspaceCache(
    workspaceId,
    {
      workspace: mergedWorkspace,
      users: reuseIfUnchanged(previousTables.users, mergedUsers, writeCounts.users, deletions.users),
      // Archived roots must be in the synchronous seed too, or the first paint
      // can't tell a stream is archived until the IDB read resolves — a
      // one-frame flash of archived-root drafts (INV-21-adjacent).
      streams: reuseIfUnchanged(previousTables.streams, mergedStreams, writeCounts.streams, deletions.streams),
      memberships: reuseIfUnchanged(
        previousTables.memberships,
        mergedMemberships,
        writeCounts.memberships,
        deletions.memberships
      ),
      // An omitted map leaves the in-memory rows in place (nothing was written);
      // a present map seeds IDB's effective contents — server rows plus every
      // local row the member-only map omits (nonmember thread lazy state) and
      // every frontier preserved as touched during the fetch window.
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
        _cachedAt: now,
      },
    },
    { publish: anyChanged }
  )
  stopSeed()
  if (anyChanged) capture.mark("bootstrap.storePublish", 1)

  // Seed the sidebar agent-activity store so a session already running on cold
  // load paints its stream row without waiting for a live event.
  seedAgentActivity(workspaceId, bootstrap.activeAgentSessions ?? [])
  // Same for the sidebar live-call dot (roadmap 1.4).
  seedActiveCalls(workspaceId, bootstrap.activeCalls ?? [])

  // The caller writes the returned bootstrap to the query cache — reflect the
  // merged counter fields and the preserved frontiers so cache and IDB never
  // disagree on unread state.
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

  // See applyWorkspaceBootstrap: preserve a sidebar config written by a
  // `sidebar_config:updated` event during the fetch window rather than seeding
  // (and returning) the older snapshot.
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
        // Preserve fields workspace-bootstrap doesn't carry but
        // stream-bootstrap mirrors locally (`contextBag` is the
        // canonical example — see `applyStreamBootstrap`).
        contextBag: local?.contextBag,
        connectedWorkspaceIds: local?.connectedWorkspaceIds,
        _cachedAt: now,
      }
    }),
    // Persist archived roots on reconnect too (mirrors applyWorkspaceBootstrap).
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
      // Meet Ariadne never un-happens: a snapshot fetched before the click must not clear it.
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
        // Carry the fetch window so a per-stream envelope's stale `readState`
        // never clobbers a frontier touched during the reconnect (same rule
        // the workspace map merge above applies).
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

  // Per-stream bootstraps and terminal deletes write `db.streams` inside the
  // same transaction without going through the workspace diff, so either one
  // means the cached arrays can no longer be assumed current.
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
      // Archived roots ride the seed (mirrors applyWorkspaceBootstrap) so the
      // first paint after reconnect knows they're archived (no draft flash) —
      // they are already deduped into the merged streams list.
      streams: reuseIfUnchanged(previousTables.streams, mergedStreams, writeCounts.streams, deletions.streams),
      memberships: reuseIfUnchanged(
        previousTables.memberships,
        mergedMemberships,
        writeCounts.memberships,
        deletions.memberships
      ),
      // A present map seeds IDB's effective contents: the merged map's rows win
      // per stream, but local rows the member-only map omits (nonmember thread
      // lazy state) stay seeded — the apply upserts, it never sweeps. Terminal
      // streams' rows are bulkDeleted in this same transaction, so they must not
      // be re-seeded from the pre-transaction snapshot.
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
        _cachedAt: now,
      },
    },
    { publish: anyChanged }
  )
  stopSeed()
  if (anyChanged) capture.mark("bootstrap.storePublish", 1)

  // The returned bootstrap is written to the bootstrap query cache by the
  // caller; reflect the preserved local config so it doesn't carry the stale
  // snapshot value.
  finalBootstrap.sidebarConfig = effectiveSidebarConfig
  // ...and the revision-merged stream rows, so a stale snapshot can't roll the
  // query cache back past a newer title or count IDB kept.
  const mergedStreamById = byId(mergedStreams)
  finalBootstrap.streams = finalBootstrap.streams.map((stream) => {
    const merged = mergedStreamById.get(stream.id)
    return merged ? { ...merged, lastMessagePreview: stream.lastMessagePreview } : stream
  })

  // Re-seed the sidebar agent-activity store with the reconnect's running set —
  // the authority that drops any entry whose end signal was missed (INV-53).
  seedAgentActivity(workspaceId, finalBootstrap.activeAgentSessions ?? [])
  for (const bootstrap of streamBootstraps.values()) {
    reconcileAgentActivityFromStreamEvents(workspaceId, agentActivityStreamContext(bootstrap.stream), bootstrap.events)
  }
  // Same authoritative re-seed for the sidebar live-call dot (INV-53).
  seedActiveCalls(workspaceId, finalBootstrap.activeCalls ?? [])

  return { workspaceBootstrap: finalBootstrap, streamBootstraps }
}

// Every keep-set below derives from the BOOTSTRAP PAYLOAD, never from the set of
// rows the apply actually wrote: a row present in the
// payload can be skipped and keep an old `_cachedAt` — narrowing these sets to
// "the ids we wrote" would sweep exactly those rows. Presence in the payload is
// the protection; `_cachedAt >= now` only shields rows the payload never
// enumerated (concurrent socket writes during the fetch window).
async function cleanupStaleEntities(
  workspaceId: string,
  bootstrap: WorkspaceBootstrap,
  now: number,
  database: ThreaDatabase = getActiveDb()
): Promise<TableDeletions> {
  const db = database
  // Archived roots ride in bootstrap.archivedStreams (absent from .streams);
  // keep them so the absence-sweep doesn't delete rows every consumer still
  // needs (drafts hiding, name resolution) across a reload.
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

  // Derive the stream ids the absence-sweep will remove BEFORE deleting, then
  // drop their slot rows too. Slots are keyed per stream, and the workspace
  // bootstrap enumerates streams — not each stream's valid slot keys — so they
  // can't ride the generic deleteStale (Amendment A4).
  const staleStreamIds = await staleEntityIds(db.streams, "workspaceId", workspaceId, bootstrapStreamIds, now)
  const staleUserIds = await staleEntityIds(db.workspaceUsers, "workspaceId", workspaceId, bootstrapUserIds, now)
  const stalePersonaIds = await staleEntityIds(db.personas, "workspaceId", workspaceId, bootstrapPersonaIds, now)
  // A bootstrap from a server older than actor copies omits them; that is no
  // authority to delete the copies a newer server already sent.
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
      // NO streamReadState sweep: the bootstrap map enumerates MEMBER streams
      // only, so a row omitted from it is usually a nonmember thread's lazy
      // frontier — not stale data. Neither an omitted map (old server / cached
      // pre-cutover payload) nor a present one (explicit `{}` included) is a
      // deletion authority over rows it never enumerated. Standalone rows are
      // deleted only by explicit lifecycle cleanup: terminal-stream deletes in
      // applyReconnectBootstrapBatch, stream removal, and account DB teardown.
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
