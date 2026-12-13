import { OutboxRepository as BaseOutboxRepository, type Querier } from "@threahq/backend-common"
import { z } from "zod"
import { BOT_INVOCATION_CANCELLATION_REASONS, DECISION_REQUEST_STATUSES } from "@threahq/types"
import type { Stream } from "../../features/streams"
import type { StreamEvent } from "../../features/streams"
import type { User } from "../../features/workspaces"
import type { MemoryOutboxPayloadMap } from "@threahq/memory"
import { e2eEnvelopeV2Schema, type HydratedSharedMessage } from "../../features/messaging"
import type { DynamicNamingTargetKind } from "../queue/dynamic-naming-contract"
import type {
  MemoEmbedSummary,
  StreamEvent as WireStreamEvent,
  UserPreferences,
  SidebarConfig,
  WorkspaceSettings,
  LastMessagePreview,
  ActorCopy,
  Bot as WireBot,
  BotRuntimeNoticeEventPayload,
  BotInvocationCapability,
  Label,
  LabelAssignment,
  LabelableResourceType,
  SavedMessageView,
  SavedSuggestionView,
  ScheduledMessageView,
  Draft as WireDraft,
  WorkspaceInvitableRole,
  InvitationStatus,
  AuthorType,
  Visibility,
  NotificationLevel,
  AttachmentSafetyStatus,
  AttachmentUploadStatus,
  AttachmentAudioSummary,
  PersonaListItem,
  StreamReadFrontierSnapshot,
  CallTransferPhase,
  StreamConnectionUpdatedPayload,
  ConnectedWorkspace,
  DocUpdatedPayload,
  CompanionMode,
  EmojiCreatedPayload,
  EmojiDeletedPayload,
  EmojiImportedPayload,
  EmojiImportUpdatedPayload,
} from "@threahq/types"

export type OutboxEventType =
  | "message:created"
  | "message:edited"
  | "message:deleted"
  | "message:shares_granted"
  | "messages:moved"
  | "thread:updated"
  | "reaction:added"
  | "reaction:removed"
  | "stream:created"
  | "stream:updated"
  | "stream:archived"
  | "stream:unarchived"
  | "stream:display_name_updated"
  | "stream:read"
  | "stream:read_set"
  | "stream:read_all"
  | "stream:read_messages"
  | "stream:inbox_updated"
  | "stream:notification_level_updated"
  | "stream:activity"
  | "stream:message_count"
  | "attachment:uploaded"
  | "attachment:extraction_completed"
  | "workspace_user:added"
  | "workspace_user:removed"
  | "workspace_user:updated"
  | "conversation:created"
  | "conversation:updated"
  | "conversation:message_assigned"
  | "conversation:message_reassigned"
  | "dynamic_naming:requested"
  | "board:conversation_hide_changed"
  | "board:stream_mute_changed"
  | "memo:created"
  | "memo:updated"
  | "memo:shared_changed"
  | "command:dispatched"
  | "command:completed"
  | "command:failed"
  | "command:progress"
  | "stream:aside_anchored"
  | "stream:doc_created"
  | "stream:doc_activity"
  | "stream:doc_moved"
  | "doc:updated"
  | "agent_session:started"
  | "agent_session:completed"
  | "agent_session:failed"
  | "agent_session:interrupted"
  | "agent_session:deleted"
  | "user_preferences:updated"
  | "sidebar_config:updated"
  | "workspace_settings:updated"
  | "workspace:name_updated"
  | "workspace:icon_updated"
  | "workspace:other_workspace_updated"
  | "feature_flags:updated"
  | "feature_flags:workspace_updated"
  | "agent_config:updated"
  | "budget:alert"
  | "stream:member_joined"
  | "stream:member_added"
  | "stream:member_removed"
  | "stream:memos_captured"
  | "stream:description_set"
  | "stream:agent_follow_up_scheduled"
  | "stream:agent_follow_up_cancelled"
  | "stream:brief_updated"
  | "stream:delegation_created"
  | "stream:delegation_status_changed"
  | "stream:subagent_created"
  | "stream:subagent_status_changed"
  | "stream:bot_access_requested"
  | "stream:bot_access_status_changed"
  | "stream:decision_requested"
  | "stream:decision_resolved"
  | "bot_decision:resolved"
  | "bot_decision:cancelled"
  | "invitation:sent"
  | "invitation:link-created"
  | "invitation:link-claimed"
  | "invitation:accepted"
  | "invitation:revoked"
  | "activity:created"
  | "activity:read"
  | "saved:upserted"
  | "saved:deleted"
  | "saved_reminder:fired"
  | "saved_suggestion:upserted"
  | "scheduled_message:upserted"
  | "scheduled_message:sent"
  | "scheduled_message:cancelled"
  | "draft:upserted"
  | "draft:deleted"
  | "bot:created"
  | "bot:updated"
  | "actor_copy:upserted"
  | "link_preview:ready"
  | "link_preview:dismissed"
  | "link_favicon:ready"
  | "attachment:transcoded"
  | "attachment:thumbnailed"
  | "attachment:audio_processed"
  | "attachment:upload_status_changed"
  | "bot_invocation:available"
  | "bot_invocation:claimed"
  | "bot_invocation:input_updated"
  | "bot_invocation:cancelled"
  | "bot:active_actor_changed"
  | "bot:resync"
  | "bot:session_archived"
  | "bot:session_restored"
  | "bot:e2e_grant"
  | "bot:e2e_revoke"
  | "bot_runtime:notice"
  | "label:created"
  | "label:updated"
  | "label:deleted"
  | "label:assigned"
  | "label:unassigned"
  | "e2e:rewrap_needed"
  | "e2e:rewrap_nudge"
  | "github_route:register"
  | "github_route:unregister"
  | "access:narrowed"
  | "call:invitation_created"
  | "call:invitation_settled"
  | "stream:call_started"
  | "stream:call_ended"
  | "call:participants_changed"
  | "call:transport_transfer_changed"
  | "stream_connection:updated"
  | "emoji:created"
  | "emoji:deleted"
  | "emoji:imported"
  | "emoji_import:updated"

export type StreamScopedEventType =
  | "memo:created"
  | "memo:updated"
  | "message:created"
  | "message:edited"
  | "message:deleted"
  | "message:shares_granted"
  | "messages:moved"
  | "thread:updated"
  | "reaction:added"
  | "reaction:removed"
  | "stream:display_name_updated"
  | "stream:member_joined"
  | "stream:member_added"
  | "stream:member_removed"
  | "stream:memos_captured"
  | "stream:description_set"
  | "stream:agent_follow_up_scheduled"
  | "stream:agent_follow_up_cancelled"
  | "stream:brief_updated"
  | "stream:delegation_created"
  | "stream:delegation_status_changed"
  | "stream:subagent_created"
  | "stream:subagent_status_changed"
  | "stream:bot_access_requested"
  | "stream:bot_access_status_changed"
  | "stream:decision_requested"
  | "stream:decision_resolved"
  | "stream:doc_created"
  | "stream:doc_activity"
  | "stream:doc_moved"
  | "doc:updated"
  | "stream:call_started"
  | "stream:call_ended"
  | "call:participants_changed"
  | "call:transport_transfer_changed"
  | "stream:activity"
  | "stream:message_count"
  | "conversation:created"
  | "conversation:updated"
  | "conversation:message_assigned"
  | "conversation:message_reassigned"
  | "agent_session:started"
  | "agent_session:completed"
  | "agent_session:failed"
  | "agent_session:interrupted"
  | "agent_session:deleted"
  | "link_preview:ready"
  | "link_favicon:ready"
  | "command:dispatched"
  | "command:completed"
  | "command:failed"
  | "command:progress"

interface StreamScopedPayload {
  workspaceId: string
  streamId: string
}

interface WorkspaceScopedPayload {
  workspaceId: string
}

export interface MessageCreatedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  slots?: Record<string, HydratedSharedMessage>
  sharedMessages?: Record<string, HydratedSharedMessage>
}

export interface MessageEditedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  slots?: Record<string, HydratedSharedMessage>
  sharedMessages?: Record<string, HydratedSharedMessage>
}

export interface MessageDeletedOutboxPayload extends StreamScopedPayload {
  messageId: string
  deletedAt: string
}

export interface MessageSharesGrantedOutboxPayload extends StreamScopedPayload {
  messageId: string
  sourceMessageIds: string[]
}

export interface MessagesMovedOutboxPayload extends StreamScopedPayload {
  sourceStreamId: string
  destinationStreamId: string
  targetMessageId: string
  movedMessageIds: string[]
  thread: Stream
  events: WireStreamEvent[]
  removedEventIds: string[]
  sourceTombstoneEvent: WireStreamEvent
  parentReplyCount: number
  parentThreadSummary: import("@threahq/types").ThreadSummary | null
  sourceMessageOrdinal: number
  slots?: Record<string, HydratedSharedMessage>
  sharedMessages?: Record<string, HydratedSharedMessage>
}

export interface ThreadUpdatedOutboxPayload extends StreamScopedPayload {
  parentStreamId: string
  anchorId: string
  threadId: string
  replyCount?: number
  threadSummary?: import("@threahq/types").ThreadSummary | null
}

export interface StreamMessageCountOutboxPayload extends StreamScopedPayload {
  rootStreamId: string | null
  streamVisibility: Visibility
  messageCount: number
  messageCountRevision: number
}

export interface ReactionOutboxPayload extends StreamScopedPayload {
  messageId: string
  emoji: string
  userId: string
  actorType?: AuthorType
  sequence?: string
}

export interface StreamDisplayNameUpdatedPayload extends StreamScopedPayload {
  displayName: string
  visibility: string
  streamType: import("@threahq/types").StreamType
  source: import("@threahq/types").TitleSource
  revision: number
}

export interface StreamMemberJoinedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamMemberAddedOutboxPayload extends StreamScopedPayload {
  memberId: string
  stream: Stream
  event: StreamEvent
  bot?: WireBot
}

export interface StreamMemberRemovedOutboxPayload extends StreamScopedPayload {
  memberId: string
  event: StreamEvent
}

export interface StreamMemosCapturedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDescriptionSetOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamAgentFollowUpScheduledOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamAgentFollowUpCancelledOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamBriefUpdatedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDelegationCreatedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDelegationStatusChangedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamSubagentCreatedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamSubagentStatusChangedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamBotAccessRequestedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamBotAccessStatusChangedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDecisionRequestedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDecisionResolvedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamCreatedOutboxPayload extends WorkspaceScopedPayload {
  streamId: string
  stream: Stream
  dmUserIds?: [string, string]
  onboarding?: true
}

export interface StreamUpdatedOutboxPayload extends WorkspaceScopedPayload {
  streamId: string
  stream: Stream
}

export interface StreamArchivedOutboxPayload extends WorkspaceScopedPayload {
  streamId: string
  stream: Stream
  event: StreamEvent
  threadStreamIds?: string[]
}

export interface StreamUnarchivedOutboxPayload extends WorkspaceScopedPayload {
  streamId: string
  stream: Stream
  event: StreamEvent
  threadStreamIds?: string[]
}

export interface AttachmentUploadedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
}

export interface AttachmentTranscodedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  processingStatus: string
  streamId?: string
  messageId?: string
}

export interface AttachmentThumbnailedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  width: number
  height: number
  streamId?: string
  messageId?: string
}

export interface AttachmentAudioProcessedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  audio: AttachmentAudioSummary
  streamId?: string
  messageId?: string
}

export interface AttachmentUploadStatusChangedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  uploadStatus: AttachmentUploadStatus
  safetyStatus: AttachmentSafetyStatus
  streamId: string
  messageId: string
}

export interface AttachmentExtractionCompletedOutboxPayload extends WorkspaceScopedPayload {
  attachmentId: string
  contentType: import("@threahq/types").ExtractionContentType
}

export interface WorkspaceUserAddedOutboxPayload extends WorkspaceScopedPayload {
  user: User
}

export interface WorkspaceUserRemovedOutboxPayload extends WorkspaceScopedPayload {
  removedUserId: string
}

export interface WorkspaceUserUpdatedOutboxPayload extends WorkspaceScopedPayload {
  user: User
}

export interface StreamActivityOutboxPayload extends StreamScopedPayload {
  authorId: string
  sequence: string
  messageOrdinal: number
  lastMessagePreview: LastMessagePreview
}

export interface MemoUpdatedOutboxPayload extends StreamScopedPayload {
  memoId: string
  summary: MemoEmbedSummary
}

export interface CommandDispatchedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  authorId: string
}

export interface CommandCompletedOutboxPayload extends StreamScopedPayload {
  authorId: string
  event: StreamEvent
}

export interface CommandFailedOutboxPayload extends StreamScopedPayload {
  authorId: string
  event: StreamEvent
}

export interface CommandProgressOutboxPayload extends StreamScopedPayload {
  authorId: string
  event: StreamEvent
}

export interface StreamAsideAnchoredOutboxPayload extends StreamScopedPayload {
  authorId: string
  event: StreamEvent
}

export interface StreamDocRowOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
}

export interface StreamDocMovedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  doc: Stream
  movedStreamIds: string[]
  threadCompanion: { companionMode: CompanionMode; companionPersonaId: string | null }
}

interface AgentSessionOutboxPayload extends StreamScopedPayload {
  rootStreamId?: string
  event: StreamEvent
}

export type AgentSessionStartedOutboxPayload = AgentSessionOutboxPayload
export type AgentSessionCompletedOutboxPayload = AgentSessionOutboxPayload
export type AgentSessionFailedOutboxPayload = AgentSessionOutboxPayload
export type AgentSessionInterruptedOutboxPayload = AgentSessionOutboxPayload
export type AgentSessionDeletedOutboxPayload = AgentSessionOutboxPayload

export interface StreamReadOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamId: string
  lastReadEventId: string
  lastReadSequence: string
  lastReadOrdinal: number
  readMessageIds: string[]
  inboxHeld: boolean
}

export interface StreamReadMessagesOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamId: string
  readMessageIds: string[]
  lastReadEventId: string | null
  lastReadSequence: string
  lastReadOrdinal: number
  markedMessageIds?: string[]
}

export interface StreamReadSetOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamId: string
  lastReadEventId: string | null
  lastReadSequence: string
  lastReadOrdinal: number
  readMessageIds: string[]
}

export interface StreamNotificationLevelUpdatedOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamId: string
  notificationLevel: NotificationLevel | null
}

export interface StreamsReadAllOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamIds: string[]
  reads: Array<{ streamId: string; lastReadOrdinal: number }>
  frontiers?: StreamReadFrontierSnapshot[]
}

export interface StreamInboxUpdatedOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  streamIds: string[]
  held: boolean
}

export interface UserPreferencesUpdatedOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  preferences: UserPreferences
}

export interface SidebarConfigUpdatedOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  sidebarConfig: SidebarConfig
}

export interface WorkspaceSettingsUpdatedOutboxPayload extends WorkspaceScopedPayload {
  settings: WorkspaceSettings
}

export interface WorkspaceNameUpdatedOutboxPayload extends WorkspaceScopedPayload {
  name: string
}

export interface WorkspaceIconUpdatedOutboxPayload extends WorkspaceScopedPayload {
  iconKey: string | null
}

export interface OtherWorkspaceUpdatedOutboxPayload extends WorkspaceScopedPayload {
  otherWorkspace: ConnectedWorkspace
}

export interface AgentConfigUpdatedOutboxPayload extends WorkspaceScopedPayload {
  agentId: string
  persona: PersonaListItem
}

export interface FeatureFlagsUpdatedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  overrides: Record<string, string>
}

export interface FeatureFlagsWorkspaceUpdatedOutboxPayload extends WorkspaceScopedPayload {
  overrides: Record<string, string>
}

export interface InvitationSentOutboxPayload extends WorkspaceScopedPayload {
  invitationId: string
  email: string
  role: WorkspaceInvitableRole
  inviterWorkosUserId?: string
}

export interface InvitationLinkStateOutboxPayload {
  expiresAt: string | null
  maxUses: number | null
  useCount: number
  revision: number
  status: InvitationStatus
}

export interface InvitationLinkCreatedOutboxPayload extends WorkspaceScopedPayload, InvitationLinkStateOutboxPayload {
  invitationId: string
  parentInvitationId: string
  tokenHash: string
  role: WorkspaceInvitableRole
}

export interface InvitationLinkClaimedOutboxPayload
  extends WorkspaceScopedPayload, Partial<Omit<InvitationLinkStateOutboxPayload, "status">> {
  invitationId: string
  email: string
  role: WorkspaceInvitableRole
  inviterWorkosUserId?: string
  parentInvitationId?: string
}

export interface InvitationAcceptedOutboxPayload
  extends WorkspaceScopedPayload, Partial<InvitationLinkStateOutboxPayload> {
  invitationId: string
  email: string
  workosUserId: string
  userName: string
  parentInvitationId?: string
}

export interface InvitationRevokedOutboxPayload
  extends WorkspaceScopedPayload, Partial<InvitationLinkStateOutboxPayload> {
  invitationId: string
  parentInvitationId?: string
}

export interface ActivityCreatedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  activity: {
    id: string
    activityType: string
    streamId: string | null
    messageId: string | null
    actorId: string
    actorType: string
    context: Record<string, unknown>
    createdAt: string
    isSelf: boolean
    emoji: string | null
  }
}

export interface ActivityReadOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  activityIds: string[]
  streamIds: string[]
}

export interface SavedUpsertedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  saved: SavedMessageView
}

export interface SavedDeletedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  savedId: string
  messageId: string | null
}

export interface SavedReminderFiredOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  savedId: string
  messageId: string | null
  streamId: string | null
  saved: SavedMessageView
  reminderGeneration?: number
}

export interface SavedSuggestionUpsertedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  suggestion: SavedSuggestionView
}

export interface ScheduledMessageUpsertedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  scheduled: ScheduledMessageView
}

export interface ScheduledMessageSentOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  scheduledId: string
  sentMessageId: string
  streamId: string
  scheduled: ScheduledMessageView
}

export interface ScheduledMessageCancelledOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  scheduledId: string
}

export interface DraftUpsertedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  draft: WireDraft
}

export interface DraftDeletedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  draftId: string
}

export interface BoardConversationHideChangedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  conversationId: string
  active: boolean
  hiddenAt?: string
}

export interface BoardStreamMuteChangedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  streamId: string
  active: boolean
}

export interface BotRuntimeNoticeOutboxPayload extends BotRuntimeNoticeEventPayload {
  targetUserId: string
}

export interface E2eRewrapNeededOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  rootStreamId: string
}

export interface E2eRewrapNudgeOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  rootStreamId: string
}

export interface GithubRouteRegisterOutboxPayload extends WorkspaceScopedPayload {
  installationId: string
  region: string
}

export interface GithubRouteUnregisterOutboxPayload extends WorkspaceScopedPayload {
  installationId: string
  region: string
}

export type AccessNarrowedOutboxPayload = WorkspaceScopedPayload & ({ docIds: string[] } | { streamId: string })

export interface CallInvitationCreatedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  attemptId: string
  callId: string
  streamId: string
  inviter: { id: string; name: string | null }
  mode: string
  expiresAt: string
  ringedAt: string
}

export interface CallInvitationSettledOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  attemptId: string
  callId: string
  outcome: "accepted" | "declined" | "cancelled" | "expired" | "superseded"
  settledBy?: string
  ringedAt: string
  inviterName?: string | null
}

export interface StreamConnectionUpdatedOutboxPayload extends WorkspaceScopedPayload, StreamConnectionUpdatedPayload {
  streamVisibility: Visibility
  adminMemberUserIds: string[]
}

export interface StreamCallStartedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  callId: string
  streamVisibility: Visibility
  memberUserIds: string[]
}

export interface StreamCallEndedOutboxPayload extends StreamScopedPayload {
  event: StreamEvent
  callId: string
  streamVisibility: Visibility
  memberUserIds: string[]
}

export interface CallParticipantsChangedOutboxPayload extends StreamScopedPayload {
  callId: string
  participantCount: number
  participantUserIds: string[]
}

export interface CallTransportTransferChangedOutboxPayload extends StreamScopedPayload {
  callId: string
  transferId: string
  generation: number
  version: number
  phase: CallTransferPhase
}

export interface BotCreatedOutboxPayload extends WorkspaceScopedPayload {
  bot: WireBot
}

export interface BotUpdatedOutboxPayload extends WorkspaceScopedPayload {
  bot: WireBot
}

export interface ActorCopyUpsertedOutboxPayload extends WorkspaceScopedPayload {
  actorCopy: ActorCopy
}

export interface BotInvocationAvailableOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  invocationId: string
  requiredCapability: BotInvocationCapability
  targetInstanceId: string | null
  targetRuntimeSessionId: string | null
  sessionControlCommand: string | null
  createdAt: string
}

export const botInvocationControlPayloadSchema = z.object({
  workspaceId: z.string().min(1),
  botId: z.string().min(1),
  invocationId: z.string().min(1),
  sourceRevision: z.number().int().min(0),
  targetInstanceId: z.string().nullable(),
  targetRuntimeSessionId: z.string().nullable(),
})
export const botInvocationCancelledPayloadSchema = botInvocationControlPayloadSchema.extend({
  reason: z.enum(BOT_INVOCATION_CANCELLATION_REASONS),
})

export const botDecisionPayloadSchema = z.object({
  workspaceId: z.string().min(1),
  botId: z.string().min(1),
  streamId: z.string().min(1),
  runtimeSessionId: z.string().min(1),
  decisionId: z.string().min(1),
  status: z.enum(DECISION_REQUEST_STATUSES),
  optionId: z.string().nullable(),
  note: z.string().nullable(),
  noteCiphertext: z.string().nullable(),
  noteEnvelope: e2eEnvelopeV2Schema.nullable(),
  decidedBy: z.string().nullable(),
  version: z.number().int().min(1),
})

export type BotDecisionOutboxPayload = z.infer<typeof botDecisionPayloadSchema>

export type BotInvocationControlOutboxPayload = z.infer<typeof botInvocationControlPayloadSchema>
export type BotInvocationCancelledOutboxPayload = z.infer<typeof botInvocationCancelledPayloadSchema>

export interface BotInvocationClaimedOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  invocationId: string
}

export interface BotActiveActorChangedOutboxPayload extends WorkspaceScopedPayload {
  rootStreamId: string
  previousActorType: "bot" | "persona" | null
  previousActorId: string | null
  newActorType: "bot" | "persona" | null
  newActorId: string | null
  affectedBotIds: string[]
}

export interface BotResyncOutboxPayload extends WorkspaceScopedPayload {
  botId: string | null
  instanceId: string | null
  reason: string
}

export interface BotE2eGrantOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  streamId: string
}

export interface BotE2eRevokeOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  streamId: string
}

export interface BotSessionArchivedOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  instanceId: string
  runtimeSessionId: string
  rootStreamId: string
}

export interface BotSessionRestoredOutboxPayload extends WorkspaceScopedPayload {
  botId: string
  instanceId: string
  runtimeSessionId: string
  rootStreamId: string
}

export interface LabelUpsertedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  label: Label
}

export interface LabelDeletedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  labelId: string
}

export interface LabelAssignedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  assignment: LabelAssignment
}

export interface LabelUnassignedOutboxPayload extends WorkspaceScopedPayload {
  targetUserId: string
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
  userId: string
}

export interface LinkPreviewReadyOutboxPayload extends StreamScopedPayload {
  messageId: string
  previews: import("@threahq/types").LinkPreviewSummary[]
}

export interface LinkFaviconReadyOutboxPayload extends StreamScopedPayload {
  host: string
}

export interface LinkPreviewDismissedOutboxPayload extends WorkspaceScopedPayload {
  authorId: string
  messageId: string
  linkPreviewId: string
}

export interface BudgetAlertOutboxPayload extends WorkspaceScopedPayload {
  alertType: string
  thresholdPercent: number
  currentUsageUsd: number
  budgetUsd: number
  percentUsed: number
}

export interface DynamicNamingRequestedOutboxPayload {
  workspaceId: string
  targetKind: DynamicNamingTargetKind
  targetId: string
  deferred: boolean
  initiatingUserId?: string
}

export interface OutboxEventPayloadMap extends MemoryOutboxPayloadMap {
  "message:created": MessageCreatedOutboxPayload
  "message:edited": MessageEditedOutboxPayload
  "message:deleted": MessageDeletedOutboxPayload
  "message:shares_granted": MessageSharesGrantedOutboxPayload
  "messages:moved": MessagesMovedOutboxPayload
  "thread:updated": ThreadUpdatedOutboxPayload
  "stream:message_count": StreamMessageCountOutboxPayload
  "reaction:added": ReactionOutboxPayload
  "reaction:removed": ReactionOutboxPayload
  "stream:created": StreamCreatedOutboxPayload
  "stream:updated": StreamUpdatedOutboxPayload
  "stream:archived": StreamArchivedOutboxPayload
  "stream:unarchived": StreamUnarchivedOutboxPayload
  "stream:display_name_updated": StreamDisplayNameUpdatedPayload
  "stream:member_joined": StreamMemberJoinedOutboxPayload
  "stream:member_added": StreamMemberAddedOutboxPayload
  "stream:member_removed": StreamMemberRemovedOutboxPayload
  "stream:memos_captured": StreamMemosCapturedOutboxPayload
  "stream:description_set": StreamDescriptionSetOutboxPayload
  "stream:agent_follow_up_scheduled": StreamAgentFollowUpScheduledOutboxPayload
  "stream:agent_follow_up_cancelled": StreamAgentFollowUpCancelledOutboxPayload
  "stream:brief_updated": StreamBriefUpdatedOutboxPayload
  "stream:delegation_created": StreamDelegationCreatedOutboxPayload
  "stream:delegation_status_changed": StreamDelegationStatusChangedOutboxPayload
  "stream:subagent_created": StreamSubagentCreatedOutboxPayload
  "stream:subagent_status_changed": StreamSubagentStatusChangedOutboxPayload
  "stream:bot_access_requested": StreamBotAccessRequestedOutboxPayload
  "stream:bot_access_status_changed": StreamBotAccessStatusChangedOutboxPayload
  "stream:decision_requested": StreamDecisionRequestedOutboxPayload
  "stream:decision_resolved": StreamDecisionResolvedOutboxPayload
  "bot_decision:resolved": BotDecisionOutboxPayload
  "bot_decision:cancelled": BotDecisionOutboxPayload
  "stream:read": StreamReadOutboxPayload
  "stream:read_set": StreamReadSetOutboxPayload
  "stream:read_all": StreamsReadAllOutboxPayload
  "stream:read_messages": StreamReadMessagesOutboxPayload
  "stream:inbox_updated": StreamInboxUpdatedOutboxPayload
  "stream:notification_level_updated": StreamNotificationLevelUpdatedOutboxPayload
  "stream:activity": StreamActivityOutboxPayload
  "attachment:uploaded": AttachmentUploadedOutboxPayload
  "workspace_user:added": WorkspaceUserAddedOutboxPayload
  "workspace_user:removed": WorkspaceUserRemovedOutboxPayload
  "workspace_user:updated": WorkspaceUserUpdatedOutboxPayload
  "dynamic_naming:requested": DynamicNamingRequestedOutboxPayload
  "board:conversation_hide_changed": BoardConversationHideChangedOutboxPayload
  "board:stream_mute_changed": BoardStreamMuteChangedOutboxPayload
  "memo:updated": MemoUpdatedOutboxPayload
  "command:dispatched": CommandDispatchedOutboxPayload
  "command:completed": CommandCompletedOutboxPayload
  "command:failed": CommandFailedOutboxPayload
  "command:progress": CommandProgressOutboxPayload
  "stream:aside_anchored": StreamAsideAnchoredOutboxPayload
  "stream:doc_created": StreamDocRowOutboxPayload
  "stream:doc_activity": StreamDocRowOutboxPayload
  "stream:doc_moved": StreamDocMovedOutboxPayload
  "doc:updated": DocUpdatedPayload
  "agent_session:started": AgentSessionStartedOutboxPayload
  "agent_session:completed": AgentSessionCompletedOutboxPayload
  "agent_session:failed": AgentSessionFailedOutboxPayload
  "agent_session:interrupted": AgentSessionInterruptedOutboxPayload
  "agent_session:deleted": AgentSessionDeletedOutboxPayload
  "user_preferences:updated": UserPreferencesUpdatedOutboxPayload
  "sidebar_config:updated": SidebarConfigUpdatedOutboxPayload
  "workspace_settings:updated": WorkspaceSettingsUpdatedOutboxPayload
  "workspace:name_updated": WorkspaceNameUpdatedOutboxPayload
  "workspace:icon_updated": WorkspaceIconUpdatedOutboxPayload
  "workspace:other_workspace_updated": OtherWorkspaceUpdatedOutboxPayload
  "feature_flags:updated": FeatureFlagsUpdatedOutboxPayload
  "feature_flags:workspace_updated": FeatureFlagsWorkspaceUpdatedOutboxPayload
  "agent_config:updated": AgentConfigUpdatedOutboxPayload
  "budget:alert": BudgetAlertOutboxPayload
  "invitation:sent": InvitationSentOutboxPayload
  "invitation:link-created": InvitationLinkCreatedOutboxPayload
  "invitation:link-claimed": InvitationLinkClaimedOutboxPayload
  "invitation:accepted": InvitationAcceptedOutboxPayload
  "invitation:revoked": InvitationRevokedOutboxPayload
  "activity:created": ActivityCreatedOutboxPayload
  "activity:read": ActivityReadOutboxPayload
  "saved:upserted": SavedUpsertedOutboxPayload
  "saved:deleted": SavedDeletedOutboxPayload
  "saved_reminder:fired": SavedReminderFiredOutboxPayload
  "saved_suggestion:upserted": SavedSuggestionUpsertedOutboxPayload
  "scheduled_message:upserted": ScheduledMessageUpsertedOutboxPayload
  "scheduled_message:sent": ScheduledMessageSentOutboxPayload
  "scheduled_message:cancelled": ScheduledMessageCancelledOutboxPayload
  "draft:upserted": DraftUpsertedOutboxPayload
  "draft:deleted": DraftDeletedOutboxPayload
  "bot:created": BotCreatedOutboxPayload
  "bot:updated": BotUpdatedOutboxPayload
  "actor_copy:upserted": ActorCopyUpsertedOutboxPayload
  "link_preview:ready": LinkPreviewReadyOutboxPayload
  "link_preview:dismissed": LinkPreviewDismissedOutboxPayload
  "link_favicon:ready": LinkFaviconReadyOutboxPayload
  "attachment:transcoded": AttachmentTranscodedOutboxPayload
  "attachment:thumbnailed": AttachmentThumbnailedOutboxPayload
  "attachment:audio_processed": AttachmentAudioProcessedOutboxPayload
  "attachment:upload_status_changed": AttachmentUploadStatusChangedOutboxPayload
  "attachment:extraction_completed": AttachmentExtractionCompletedOutboxPayload
  "bot_invocation:available": BotInvocationAvailableOutboxPayload
  "bot_invocation:claimed": BotInvocationClaimedOutboxPayload
  "bot_invocation:input_updated": BotInvocationControlOutboxPayload
  "bot_invocation:cancelled": BotInvocationCancelledOutboxPayload
  "bot:active_actor_changed": BotActiveActorChangedOutboxPayload
  "bot:resync": BotResyncOutboxPayload
  "bot:session_archived": BotSessionArchivedOutboxPayload
  "bot:session_restored": BotSessionRestoredOutboxPayload
  "bot:e2e_grant": BotE2eGrantOutboxPayload
  "bot:e2e_revoke": BotE2eRevokeOutboxPayload
  "bot_runtime:notice": BotRuntimeNoticeOutboxPayload
  "label:created": LabelUpsertedOutboxPayload
  "label:updated": LabelUpsertedOutboxPayload
  "label:deleted": LabelDeletedOutboxPayload
  "label:assigned": LabelAssignedOutboxPayload
  "label:unassigned": LabelUnassignedOutboxPayload
  "e2e:rewrap_needed": E2eRewrapNeededOutboxPayload
  "e2e:rewrap_nudge": E2eRewrapNudgeOutboxPayload
  "github_route:register": GithubRouteRegisterOutboxPayload
  "github_route:unregister": GithubRouteUnregisterOutboxPayload
  "access:narrowed": AccessNarrowedOutboxPayload
  "call:invitation_created": CallInvitationCreatedOutboxPayload
  "call:invitation_settled": CallInvitationSettledOutboxPayload
  "stream:call_started": StreamCallStartedOutboxPayload
  "stream:call_ended": StreamCallEndedOutboxPayload
  "call:participants_changed": CallParticipantsChangedOutboxPayload
  "call:transport_transfer_changed": CallTransportTransferChangedOutboxPayload
  "stream_connection:updated": StreamConnectionUpdatedOutboxPayload
  "emoji:created": EmojiCreatedPayload
  "emoji:deleted": EmojiDeletedPayload
  "emoji:imported": EmojiImportedPayload
  "emoji_import:updated": EmojiImportUpdatedPayload
}

export interface OutboxEvent<T extends OutboxEventType = OutboxEventType> {
  id: bigint
  eventType: T
  payload: OutboxEventPayloadMap[T]
  createdAt: Date
}

export function isOutboxEventType<T extends OutboxEventType>(
  event: OutboxEvent,
  eventType: T
): event is OutboxEvent<T> {
  return event.eventType === eventType
}

export function isOneOfOutboxEventType<T extends OutboxEventType>(
  event: OutboxEvent,
  eventTypes: T[]
): event is OutboxEvent<T> {
  return eventTypes.includes(event.eventType as T)
}

const STREAM_SCOPED_EVENTS: StreamScopedEventType[] = [
  "memo:created",
  "memo:updated",
  "message:created",
  "message:edited",
  "message:deleted",
  "message:shares_granted",
  "messages:moved",
  "thread:updated",
  "reaction:added",
  "reaction:removed",
  "stream:display_name_updated",
  "stream:member_joined",
  "stream:member_added",
  "stream:member_removed",
  "stream:memos_captured",
  "stream:description_set",
  "stream:agent_follow_up_scheduled",
  "stream:agent_follow_up_cancelled",
  "stream:brief_updated",
  "stream:delegation_created",
  "stream:delegation_status_changed",
  "stream:subagent_created",
  "stream:subagent_status_changed",
  "stream:bot_access_requested",
  "stream:bot_access_status_changed",
  "stream:decision_requested",
  "stream:decision_resolved",
  "stream:doc_created",
  "stream:doc_activity",
  "stream:doc_moved",
  "doc:updated",
  "call:participants_changed",
  "call:transport_transfer_changed",
  "stream:activity",
  "stream:message_count",
  "conversation:created",
  "conversation:updated",
  "conversation:message_assigned",
  "conversation:message_reassigned",
  "agent_session:started",
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:interrupted",
  "agent_session:deleted",
  "link_preview:ready",
  "link_favicon:ready",
  "command:dispatched",
  "command:completed",
  "command:failed",
  "command:progress",
]

export const SYNC_LOG_EXCLUDED_EVENT_TYPES: ReadonlySet<OutboxEventType> = new Set<OutboxEventType>([
  "doc:updated",
  "link_favicon:ready",
  "bot_runtime:notice",
])

export function isStreamScopedEvent(event: OutboxEvent): event is OutboxEvent<StreamScopedEventType> {
  return STREAM_SCOPED_EVENTS.includes(event.eventType as StreamScopedEventType)
}

export type AuthorScopedEventType =
  | "stream:read"
  | "stream:read_set"
  | "stream:read_all"
  | "stream:read_messages"
  | "stream:inbox_updated"
  | "stream:notification_level_updated"
  | "user_preferences:updated"
  | "sidebar_config:updated"
  | "link_preview:dismissed"
  | "stream:aside_anchored"
  | "emoji_import:updated"

const AUTHOR_SCOPED_EVENTS: AuthorScopedEventType[] = [
  "stream:aside_anchored",
  "stream:read",
  "stream:read_set",
  "stream:read_all",
  "stream:read_messages",
  "stream:inbox_updated",
  "stream:notification_level_updated",
  "link_preview:dismissed",
  "user_preferences:updated",
  "sidebar_config:updated",
  "emoji_import:updated",
]

export function isAuthorScopedEvent(event: OutboxEvent): event is OutboxEvent<AuthorScopedEventType> {
  return AUTHOR_SCOPED_EVENTS.includes(event.eventType as AuthorScopedEventType)
}

export type UserScopedEventType =
  | "activity:created"
  | "activity:read"
  | "saved:upserted"
  | "saved:deleted"
  | "saved_reminder:fired"
  | "saved_suggestion:upserted"
  | "scheduled_message:upserted"
  | "scheduled_message:sent"
  | "scheduled_message:cancelled"
  | "draft:upserted"
  | "draft:deleted"
  | "board:conversation_hide_changed"
  | "board:stream_mute_changed"
  | "feature_flags:updated"
  | "e2e:rewrap_needed"
  | "bot_runtime:notice"
  | "call:invitation_created"
  | "call:invitation_settled"

const USER_SCOPED_EVENTS: UserScopedEventType[] = [
  "activity:created",
  "activity:read",
  "saved:upserted",
  "saved:deleted",
  "saved_reminder:fired",
  "saved_suggestion:upserted",
  "scheduled_message:upserted",
  "scheduled_message:sent",
  "scheduled_message:cancelled",
  "draft:upserted",
  "draft:deleted",
  "board:conversation_hide_changed",
  "board:stream_mute_changed",
  "feature_flags:updated",
  "e2e:rewrap_needed",
  "bot_runtime:notice",
  "call:invitation_created",
  "call:invitation_settled",
]

export function isUserScopedEvent(event: OutboxEvent): event is OutboxEvent<UserScopedEventType> {
  return USER_SCOPED_EVENTS.includes(event.eventType as UserScopedEventType)
}

export type BotScopedEventType =
  | "bot_invocation:available"
  | "bot_invocation:claimed"
  | "bot_invocation:input_updated"
  | "bot_invocation:cancelled"
  | "bot:active_actor_changed"
  | "bot:resync"
  | "bot:session_archived"
  | "bot:session_restored"
  | "bot_decision:resolved"
  | "bot_decision:cancelled"
  | "bot:e2e_grant"
  | "bot:e2e_revoke"

const BOT_SCOPED_EVENTS: BotScopedEventType[] = [
  "bot_invocation:available",
  "bot_invocation:claimed",
  "bot_invocation:input_updated",
  "bot_invocation:cancelled",
  "bot:active_actor_changed",
  "bot:resync",
  "bot:session_archived",
  "bot:session_restored",
  "bot_decision:resolved",
  "bot_decision:cancelled",
  "bot:e2e_grant",
  "bot:e2e_revoke",
]

export function isBotScopedEvent(event: OutboxEvent): event is OutboxEvent<BotScopedEventType> {
  return BOT_SCOPED_EVENTS.includes(event.eventType as BotScopedEventType)
}

export const OutboxRepository = {
  insert: BaseOutboxRepository.insert as <T extends OutboxEventType>(
    client: Querier,
    eventType: T,
    payload: OutboxEventPayloadMap[T]
  ) => Promise<OutboxEvent<T>>,

  insertMany: BaseOutboxRepository.insertMany as <T extends OutboxEventType>(
    client: Querier,
    entries: Array<{ eventType: T; payload: OutboxEventPayloadMap[T] }>
  ) => Promise<OutboxEvent<T>[]>,

  fetchAfterId: BaseOutboxRepository.fetchAfterId as unknown as (
    client: Querier,
    afterId: bigint,
    limit?: number,
    excludeIds?: bigint[]
  ) => Promise<OutboxEvent[]>,

  getRetentionWatermark: BaseOutboxRepository.getRetentionWatermark,
  deleteRetainedEvents: BaseOutboxRepository.deleteRetainedEvents,
}
