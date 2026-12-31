import type { SidebarTypeSection } from "./sidebar"

export const WORKSPACE_TIERS = { FULL: "full", CONNECT: "connect" } as const
export type WorkspaceTier = (typeof WORKSPACE_TIERS)[keyof typeof WORKSPACE_TIERS]
export const WORKSPACE_TIER_VALUES = Object.values(WORKSPACE_TIERS) as [WorkspaceTier, ...WorkspaceTier[]]

export const TITLE_SOURCES = ["generated", "explicit", "legacy"] as const
export type TitleSource = (typeof TITLE_SOURCES)[number]

export const TitleSources = {
  GENERATED: "generated",
  EXPLICIT: "explicit",
  LEGACY: "legacy",
} as const satisfies Record<string, TitleSource>

export const STREAM_TYPES = ["scratchpad", "channel", "dm", "thread", "system", "aside", "doc"] as const
export type StreamType = (typeof STREAM_TYPES)[number]

export const StreamTypes = {
  SCRATCHPAD: "scratchpad",
  CHANNEL: "channel",
  DM: "dm",
  THREAD: "thread",
  SYSTEM: "system",
  ASIDE: "aside",
  DOC: "doc",
} as const satisfies Record<string, StreamType>

export const SHARED_SOURCE_STREAM_KINDS = [
  "scratchpad",
  "channel",
  "dm",
  "thread",
  "system",
] as const satisfies readonly Exclude<StreamType, "aside">[]
export type SharedSourceStreamKind = (typeof SHARED_SOURCE_STREAM_KINDS)[number]

export const DM_PARTICIPANT_COUNT = 2

export const STREAM_READ_ONLY_REASONS = [
  "archived",
  "system_stream",
  "shared_copy",
  "disconnected",
  "not_a_member",
  "guest_dm_policy",
  "doc_stream",
] as const
export type StreamReadOnlyReason = (typeof STREAM_READ_ONLY_REASONS)[number]

export const StreamReadOnlyReasons = {
  ARCHIVED: "archived",
  SYSTEM_STREAM: "system_stream",
  SHARED_COPY: "shared_copy",
  DISCONNECTED: "disconnected",
  NOT_A_MEMBER: "not_a_member",
  GUEST_DM_POLICY: "guest_dm_policy",
  DOC_STREAM: "doc_stream",
} as const satisfies Record<string, StreamReadOnlyReason>

const THREAD_ANCHOR_PREFIXES = ["msg_", "event_"] as const
const DOC_THREAD_ANCHOR_PREFIXES = ["blk_"] as const
type ThreadAnchorPrefix = (typeof THREAD_ANCHOR_PREFIXES)[number] | (typeof DOC_THREAD_ANCHOR_PREFIXES)[number]

export interface StreamPlacementCapabilities {
  listed: boolean
  sidebarSection: SidebarTypeSection | "root" | null
  ownMembers: boolean
  addMembers: boolean
}

export interface StreamTypeCapabilities {
  messagesReadOnly: StreamReadOnlyReason | null
  threadsReadOnly: StreamReadOnlyReason | null
  settingsReadOnly: StreamReadOnlyReason | null
  threadAnchorPrefixes: readonly ThreadAnchorPrefix[]
  hostsAsides: boolean
  hostsDocs: boolean
  root: StreamPlacementCapabilities | null
  nested: StreamPlacementCapabilities | null
}

export type StreamCapabilities = Omit<StreamTypeCapabilities, "root" | "nested"> & StreamPlacementCapabilities

const ROOT_STREAM: StreamPlacementCapabilities = {
  listed: true,
  sidebarSection: null,
  ownMembers: true,
  addMembers: false,
}

export const STREAM_TYPE_CAPABILITIES = {
  scratchpad: {
    messagesReadOnly: null,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: true,
    hostsDocs: true,
    root: { ...ROOT_STREAM, sidebarSection: "scratchpad" },
    nested: null,
  },
  channel: {
    messagesReadOnly: null,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: true,
    hostsDocs: true,
    root: { ...ROOT_STREAM, sidebarSection: "channel", addMembers: true },
    nested: null,
  },
  dm: {
    messagesReadOnly: null,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: true,
    hostsDocs: true,
    root: { ...ROOT_STREAM, sidebarSection: "dm" },
    nested: null,
  },
  thread: {
    messagesReadOnly: null,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: true,
    hostsDocs: false,
    root: null,
    nested: { listed: true, sidebarSection: "root", ownMembers: true, addMembers: true },
  },
  system: {
    messagesReadOnly: StreamReadOnlyReasons.SYSTEM_STREAM,
    threadsReadOnly: StreamReadOnlyReasons.SYSTEM_STREAM,
    settingsReadOnly: StreamReadOnlyReasons.SYSTEM_STREAM,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: false,
    hostsDocs: false,
    root: { ...ROOT_STREAM, sidebarSection: "dm" },
    nested: null,
  },
  aside: {
    messagesReadOnly: null,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: THREAD_ANCHOR_PREFIXES,
    hostsAsides: false,
    hostsDocs: false,
    root: null,
    nested: { listed: false, sidebarSection: "root", ownMembers: true, addMembers: false },
  },
  doc: {
    messagesReadOnly: StreamReadOnlyReasons.DOC_STREAM,
    threadsReadOnly: null,
    settingsReadOnly: null,
    threadAnchorPrefixes: DOC_THREAD_ANCHOR_PREFIXES,
    hostsAsides: false,
    hostsDocs: true,
    root: { listed: true, sidebarSection: "doc", ownMembers: true, addMembers: true },
    nested: { listed: false, sidebarSection: null, ownMembers: false, addMembers: false },
  },
} as const satisfies Record<StreamType, StreamTypeCapabilities>

const UNKNOWN_STREAM_PLACEMENT: StreamPlacementCapabilities = { ...ROOT_STREAM }
const UNKNOWN_STREAM_TYPE_CAPABILITIES: StreamTypeCapabilities = {
  messagesReadOnly: null,
  threadsReadOnly: null,
  settingsReadOnly: null,
  threadAnchorPrefixes: [],
  hostsAsides: false,
  hostsDocs: false,
  root: UNKNOWN_STREAM_PLACEMENT,
  nested: UNKNOWN_STREAM_PLACEMENT,
}

export function streamTypeCapabilities(type: string): StreamTypeCapabilities {
  return Object.hasOwn(STREAM_TYPE_CAPABILITIES, type)
    ? STREAM_TYPE_CAPABILITIES[type as StreamType]
    : UNKNOWN_STREAM_TYPE_CAPABILITIES
}

export function streamCapabilities(stream: { type: string; parentStreamId: string | null }): StreamCapabilities {
  const { root, nested, ...type } = streamTypeCapabilities(stream.type)
  const placement = stream.parentStreamId ? (nested ?? root) : (root ?? nested)
  return { ...type, ...placement! }
}

export function isTopLevelDoc(stream: { type: string; parentStreamId: string | null }): boolean {
  return stream.type === StreamTypes.DOC && stream.parentStreamId === null
}

export function isChannelLike(stream: { type: string; parentStreamId: string | null }): boolean {
  return stream.type === StreamTypes.CHANNEL || isTopLevelDoc(stream)
}

export function isAsideHostType(type: string): boolean {
  return streamTypeCapabilities(type).hostsAsides
}

export const StreamErrorCodes = {
  READ_ONLY: "STREAM_READ_ONLY",
  CHANNEL_MANAGEMENT_FORBIDDEN: "CHANNEL_MANAGEMENT_FORBIDDEN",
} as const

export const DOC_FRAGMENT = "default"

export const DocErrorCodes = {
  HOST_TYPE_INVALID: "DOC_HOST_TYPE_INVALID",
  E2E_HOST_NOT_ALLOWED: "DOC_E2E_HOST_NOT_ALLOWED",
  UPDATE_NOT_APPLICABLE: "DOC_UPDATE_NOT_APPLICABLE",
  UPDATE_INVALID: "DOC_UPDATE_INVALID",
  STATE_VECTOR_INVALID: "DOC_STATE_VECTOR_INVALID",
  SECTION_NOT_FOUND: "DOC_SECTION_NOT_FOUND",
  EDIT_TEXT_NOT_FOUND: "DOC_EDIT_TEXT_NOT_FOUND",
  EDIT_TEXT_AMBIGUOUS: "DOC_EDIT_TEXT_AMBIGUOUS",
  CREATE_INCOMPLETE: "DOC_CREATE_INCOMPLETE",
  MOVE_FORBIDDEN: "DOC_MOVE_FORBIDDEN",
  MOVE_CYCLE: "DOC_MOVE_CYCLE",
  MOVED_CONCURRENTLY: "DOC_MOVED_CONCURRENTLY",
  TOP_LEVEL_REQUIRES_USER: "DOC_TOP_LEVEL_REQUIRES_USER",
  VISIBILITY_INHERITED: "DOC_VISIBILITY_INHERITED",
} as const

export const STREAM_PURPOSES = ["persona_test"] as const
export type StreamPurpose = (typeof STREAM_PURPOSES)[number]

export const StreamPurposes = {
  PERSONA_TEST: "persona_test",
} as const satisfies Record<string, StreamPurpose>

export const STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH = 10_000

export const STREAM_DISPLAY_NAME_MAX_LENGTH = 100

export const STREAM_BRIEF_MAX_CHARS = 4000

export const VISIBILITY_OPTIONS = ["public", "guest_public", "private"] as const
export type Visibility = (typeof VISIBILITY_OPTIONS)[number]

export const Visibilities = {
  PUBLIC: "public",
  GUEST_PUBLIC: "guest_public",
  PRIVATE: "private",
} as const satisfies Record<string, Visibility>

export const OPEN_VISIBILITIES = [Visibilities.PUBLIC, Visibilities.GUEST_PUBLIC] as const

export function isOpenVisibility(visibility: Visibility): boolean {
  return (OPEN_VISIBILITIES as readonly Visibility[]).includes(visibility)
}

export const LABELABLE_RESOURCE_TYPES = ["stream", "message"] as const
export type LabelableResourceType = (typeof LABELABLE_RESOURCE_TYPES)[number]

export const LabelableResourceTypes = {
  STREAM: "stream",
  MESSAGE: "message",
} as const satisfies Record<string, LabelableResourceType>

export const LABEL_ACTOR_TYPES = ["user", "bot"] as const
export type LabelActorType = (typeof LABEL_ACTOR_TYPES)[number]

export const LabelActorTypes = {
  USER: "user",
  BOT: "bot",
} as const satisfies Record<string, LabelActorType>

export const COMPANION_MODES = ["off", "on"] as const
export type CompanionMode = (typeof COMPANION_MODES)[number]

export const CompanionModes = {
  OFF: "off",
  ON: "on",
} as const satisfies Record<string, CompanionMode>

export const MEMORY_MODES = ["auto", "off"] as const
export type MemoryMode = (typeof MEMORY_MODES)[number]

export const MemoryModes = {
  AUTO: "auto",
  OFF: "off",
} as const satisfies Record<string, MemoryMode>

export const MEMBERSHIP_ENDINGS = ["removed", "deactivated"] as const
export type MembershipEnded = (typeof MEMBERSHIP_ENDINGS)[number]

export const MembershipEndings = {
  REMOVED: "removed",
  DEACTIVATED: "deactivated",
} as const satisfies Record<string, MembershipEnded>

export const CONTENT_FORMATS = ["plaintext", "markdown"] as const
export type ContentFormat = (typeof CONTENT_FORMATS)[number]

export const AUTHOR_TYPES = ["user", "persona", "system", "bot"] as const
export type AuthorType = (typeof AUTHOR_TYPES)[number]

export const AuthorTypes = {
  USER: "user",
  PERSONA: "persona",
  SYSTEM: "system",
  BOT: "bot",
} as const satisfies Record<string, AuthorType>

export const EVENT_TYPES = [
  "message_created",
  "message_edited",
  "message_deleted",
  "reaction_added",
  "reaction_removed",
  "member_joined",
  "member_added",
  "member_left",
  "description_set",
  "thread_created",
  "stream_archived",
  "stream_unarchived",
  "companion_response",
  "command_dispatched",
  "command_completed",
  "command_failed",
  "command_progress",
  "agent_session:started",
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:interrupted",
  "agent_session:deleted",
  "messages:moved",
  "memos:captured",
  "agent:follow_up_scheduled",
  "agent:follow_up_cancelled",
  "brief_updated",
  "delegation:created",
  "delegation:status_changed",
  "subagent:created",
  "subagent:status_changed",
  "bot_access:requested",
  "bot_access:status_changed",
  "decision:requested",
  "decision:resolved",
  "call_started",
  "call_ended",
  "aside:anchored",
  "doc:created",
  "doc:edited",
  "doc:activity",
  "doc:moved",
] as const
export type EventType = (typeof EVENT_TYPES)[number]

export const COMMAND_EVENT_TYPES = [
  "command_dispatched",
  "command_progress",
  "command_completed",
  "command_failed",
] as const
export type CommandEventType = (typeof COMMAND_EVENT_TYPES)[number]

export const AUTHOR_SCOPED_EVENT_TYPES = [...COMMAND_EVENT_TYPES, "aside:anchored"] as const
export type AuthorScopedEventType = (typeof AUTHOR_SCOPED_EVENT_TYPES)[number]

export const TIMELINE_BROADCAST_EVENT_TYPES = [
  "message_created",
  "stream_archived",
  "stream_unarchived",
  "member_joined",
  "member_added",
  "member_left",
  "description_set",
  "agent_session:started",
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:interrupted",
  "agent_session:deleted",
  "messages:moved",
  "memos:captured",
  "agent:follow_up_scheduled",
  "brief_updated",
  "delegation:created",
  "subagent:created",
  "bot_access:requested",
  "decision:requested",
  "call_started",
  "doc:created",
  "doc:activity",
  "doc:moved",
] as const
export type TimelineBroadcastEventType = (typeof TIMELINE_BROADCAST_EVENT_TYPES)[number]

export function isTimelineBroadcastEventType(eventType: string): eventType is TimelineBroadcastEventType {
  return (TIMELINE_BROADCAST_EVENT_TYPES as readonly string[]).includes(eventType)
}

export { WORKSPACE_USER_ROLES, type WorkspaceRoleSlug } from "./workspace-permissions"

export const NOTIFICATION_LEVELS = ["everything", "activity", "mentions", "muted"] as const
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number]

export const NotificationLevels = {
  EVERYTHING: "everything",
  ACTIVITY: "activity",
  MENTIONS: "mentions",
  MUTED: "muted",
} as const satisfies Record<string, NotificationLevel>

export interface NotificationConfig {
  defaultLevel: NotificationLevel
  allowedLevels: readonly NotificationLevel[]
}

export const NOTIFICATION_CONFIG: Record<StreamType, NotificationConfig> = {
  scratchpad: { defaultLevel: "everything", allowedLevels: ["everything", "muted"] },
  dm: { defaultLevel: "everything", allowedLevels: ["everything", "muted"] },
  system: { defaultLevel: "everything", allowedLevels: ["everything", "muted"] },
  channel: { defaultLevel: "mentions", allowedLevels: ["everything", "activity", "mentions", "muted"] },
  thread: { defaultLevel: "activity", allowedLevels: ["everything", "activity", "mentions", "muted"] },
  aside: { defaultLevel: "activity", allowedLevels: ["everything", "activity", "mentions", "muted"] },
  doc: { defaultLevel: "muted", allowedLevels: ["muted"] },
}

export const ACTIVITY_TYPES = [
  "mention",
  "message",
  "reaction",
  "saved_reminder",
  "member_added",
  "missed_call",
  "doc_mention",
] as const
export type ActivityType = (typeof ACTIVITY_TYPES)[number]

export const ActivityTypes = {
  MENTION: "mention",
  MESSAGE: "message",
  REACTION: "reaction",
  SAVED_REMINDER: "saved_reminder",
  MEMBER_ADDED: "member_added",
  MISSED_CALL: "missed_call",
  DOC_MENTION: "doc_mention",
} as const satisfies Record<string, ActivityType>

export const MENTION_ACTIVITY_TYPES: readonly ActivityType[] = [ActivityTypes.MENTION, ActivityTypes.DOC_MENTION]

export function isMentionActivityType(activityType: string | undefined): boolean {
  return MENTION_ACTIVITY_TYPES.includes(activityType as ActivityType)
}

export const SAVED_STATUSES = ["saved", "done", "archived"] as const
export type SavedStatus = (typeof SAVED_STATUSES)[number]

export const SavedStatuses = {
  SAVED: "saved",
  DONE: "done",
  ARCHIVED: "archived",
} as const satisfies Record<string, SavedStatus>

export const SAVED_SUGGESTION_STATUSES = ["suggested", "accepted", "dismissed"] as const
export type SavedSuggestionStatus = (typeof SAVED_SUGGESTION_STATUSES)[number]

export const SavedSuggestionStatuses = {
  SUGGESTED: "suggested",
  ACCEPTED: "accepted",
  DISMISSED: "dismissed",
} as const satisfies Record<string, SavedSuggestionStatus>

export const SCHEDULED_MESSAGE_STATUSES = ["pending", "sending", "sent", "cancelled", "failed"] as const
export type ScheduledMessageStatus = (typeof SCHEDULED_MESSAGE_STATUSES)[number]

export const ScheduledMessageStatuses = {
  PENDING: "pending",
  SENDING: "sending",
  SENT: "sent",
  CANCELLED: "cancelled",
  FAILED: "failed",
} as const satisfies Record<string, ScheduledMessageStatus>

export const INVITATION_STATUSES = ["pending", "accepted", "expired", "revoked"] as const
export type InvitationStatus = (typeof INVITATION_STATUSES)[number]

export const InvitationStatuses = {
  PENDING: "pending",
  ACCEPTED: "accepted",
  EXPIRED: "expired",
  REVOKED: "revoked",
} as const satisfies Record<string, InvitationStatus>

export const PERSONA_MANAGED_BY = ["system", "workspace", "user"] as const
export type PersonaManagedBy = (typeof PERSONA_MANAGED_BY)[number]

export const PERSONA_STATUSES = ["pending", "active", "disabled", "archived"] as const
export type PersonaStatus = (typeof PERSONA_STATUSES)[number]

export const TONE_PRESETS = ["warm", "neutral", "direct"] as const
export type TonePreset = (typeof TONE_PRESETS)[number]

export const TonePresets = {
  WARM: "warm",
  NEUTRAL: "neutral",
  DIRECT: "direct",
} as const satisfies Record<string, TonePreset>

export const BREVITY_PRESETS = ["brief", "balanced", "thorough"] as const
export type BrevityPreset = (typeof BREVITY_PRESETS)[number]

export const BrevityPresets = {
  BRIEF: "brief",
  BALANCED: "balanced",
  THOROUGH: "thorough",
} as const satisfies Record<string, BrevityPreset>

export const STORAGE_PROVIDERS = ["s3"] as const
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number]

export const PROCESSING_STATUSES = ["pending", "processing", "completed", "failed", "skipped"] as const
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number]

export const ProcessingStatuses = {
  PENDING: "pending",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
  SKIPPED: "skipped",
} as const satisfies Record<string, ProcessingStatus>

export const ATTACHMENT_SAFETY_STATUSES = [
  "pending_upload",
  "pending_scan",
  "clean",
  "quarantined",
  "e2e_unscanned",
] as const
export type AttachmentSafetyStatus = (typeof ATTACHMENT_SAFETY_STATUSES)[number]

export const AttachmentSafetyStatuses = {
  PENDING_UPLOAD: "pending_upload",
  PENDING_SCAN: "pending_scan",
  CLEAN: "clean",
  QUARANTINED: "quarantined",
  E2E_UNSCANNED: "e2e_unscanned",
} as const satisfies Record<string, AttachmentSafetyStatus>

export const SHAREABLE_SAFETY_STATUSES = [
  AttachmentSafetyStatuses.CLEAN,
  AttachmentSafetyStatuses.E2E_UNSCANNED,
] as const satisfies readonly AttachmentSafetyStatus[]

export const BINDABLE_ATTACHMENT_SAFETY_STATUSES = [
  AttachmentSafetyStatuses.PENDING_UPLOAD,
  AttachmentSafetyStatuses.PENDING_SCAN,
  ...SHAREABLE_SAFETY_STATUSES,
] as const satisfies readonly AttachmentSafetyStatus[]

export const ATTACHMENT_UPLOAD_STATUSES = ["reserved", "uploading", "uploaded", "failed", "abandoned"] as const
export type AttachmentUploadStatus = (typeof ATTACHMENT_UPLOAD_STATUSES)[number]

export const AttachmentUploadStatuses = {
  RESERVED: "reserved",
  UPLOADING: "uploading",
  UPLOADED: "uploaded",
  FAILED: "failed",
  ABANDONED: "abandoned",
} as const satisfies Record<string, AttachmentUploadStatus>

export const VIDEO_TRANSCODE_STATUSES = ["pending", "submitted", "completed", "failed"] as const
export type VideoTranscodeStatus = (typeof VIDEO_TRANSCODE_STATUSES)[number]

export const VideoTranscodeStatuses = {
  PENDING: "pending",
  SUBMITTED: "submitted",
  COMPLETED: "completed",
  FAILED: "failed",
} as const satisfies Record<string, VideoTranscodeStatus>

export const VIDEO_STORYBOARD_STATUSES = ["pending", "unavailable", "ready"] as const
export type VideoStoryboardStatus = (typeof VIDEO_STORYBOARD_STATUSES)[number]

export const VideoStoryboardStatuses = {
  PENDING: "pending",
  UNAVAILABLE: "unavailable",
  READY: "ready",
} as const satisfies Record<string, VideoStoryboardStatus>

export const EXTRACTION_CONTENT_TYPES = [
  "chart",
  "table",
  "diagram",
  "screenshot",
  "photo",
  "document",
  "other",
] as const
export type ExtractionContentType = (typeof EXTRACTION_CONTENT_TYPES)[number]

export const ExtractionContentTypes = {
  CHART: "chart",
  TABLE: "table",
  DIAGRAM: "diagram",
  SCREENSHOT: "screenshot",
  PHOTO: "photo",
  DOCUMENT: "document",
  OTHER: "other",
} as const satisfies Record<string, ExtractionContentType>

export const CONVERSATION_STATUSES = ["active", "stalled", "resolved"] as const
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number]

export const ConversationStatuses = {
  ACTIVE: "active",
  STALLED: "stalled",
  RESOLVED: "resolved",
} as const satisfies Record<string, ConversationStatus>

export const MAX_CONVERSATION_TOPIC_LENGTH = 120

export const MAX_BOARD_VIEW_NAME_LENGTH = 60

export const BOARD_LENSES = ["all", "mine"] as const
export type BoardLens = (typeof BOARD_LENSES)[number]

export const DEFAULT_BOARD_LENS: BoardLens = "all"

export const MAX_BOARD_SCOPE_STREAMS = 50

export const MAX_BOARD_SCOPE_LABELS = 50

export const BOARD_SCOPE_STREAM_TYPES = ["channel", "dm", "scratchpad", "system"] as const
export type BoardScopeStreamType = (typeof BOARD_SCOPE_STREAM_TYPES)[number]

export const BOARD_TAIL_MAX_ROWS = 5

export const CONVERSATION_INTENTS = ["new", "existing", "threadFromMessage", "newSubtopic"] as const
export type ConversationIntent = (typeof CONVERSATION_INTENTS)[number]

export const ConversationIntents = {
  NEW: "new",
  EXISTING: "existing",
  THREAD_FROM_MESSAGE: "threadFromMessage",
  NEW_SUBTOPIC: "newSubtopic",
} as const satisfies Record<string, ConversationIntent>

export const MEMO_TYPES = ["message", "conversation"] as const
export type MemoType = (typeof MEMO_TYPES)[number]

export const MemoTypes = {
  MESSAGE: "message",
  CONVERSATION: "conversation",
} as const satisfies Record<string, MemoType>

export const KNOWLEDGE_TYPES = ["decision", "learning", "procedure", "context", "reference", "action_item"] as const
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number]

export const KnowledgeTypes = {
  DECISION: "decision",
  LEARNING: "learning",
  PROCEDURE: "procedure",
  CONTEXT: "context",
  REFERENCE: "reference",
  ACTION_ITEM: "action_item",
} as const satisfies Record<string, KnowledgeType>

export const MEMO_STATUSES = ["draft", "active", "archived", "superseded"] as const
export type MemoStatus = (typeof MEMO_STATUSES)[number]

export const MemoStatuses = {
  DRAFT: "draft",
  ACTIVE: "active",
  ARCHIVED: "archived",
  SUPERSEDED: "superseded",
} as const satisfies Record<string, MemoStatus>

export const MEMO_TITLE_MAX_CHARS = 100
export const MEMO_ABSTRACT_MAX_CHARS = 2000
export const MEMO_KEY_POINTS_MAX = 20
export const MEMO_TAGS_MAX = 20

export const DELEGATION_TITLE_MAX_CHARS = 200
export const DELEGATION_BRIEF_MAX_CHARS = 20_000
export const DELEGATION_CONTEXT_REFS_MAX = 20

export const AUTHORED_BY_KINDS = ["pipeline", "agent"] as const
export type AuthoredByKind = (typeof AUTHORED_BY_KINDS)[number]

export const AuthoredByKinds = {
  PIPELINE: "pipeline",
  AGENT: "agent",
} as const satisfies Record<string, AuthoredByKind>

export const MEMO_SCOPES = ["user", "stream", "workspace"] as const
export type MemoScope = (typeof MEMO_SCOPES)[number]

export const MemoScopes = {
  USER: "user",
  STREAM: "stream",
  WORKSPACE: "workspace",
} as const satisfies Record<string, MemoScope>

export const MEMO_RECALL_OUTCOMES = [
  "recalled",
  "nothing_relevant",
  "no_candidates",
  "unscored",
  "timeout",
  "failed",
] as const
export type MemoRecallOutcome = (typeof MEMO_RECALL_OUTCOMES)[number]

export const PENDING_ITEM_TYPES = ["message", "conversation"] as const
export type PendingItemType = (typeof PENDING_ITEM_TYPES)[number]

export const AGENT_TOOL_NAMES = [
  "send_message",
  "web_search",
  "read_url",
  "general_research",
  "search_messages",
  "search_streams",
  "search_users",
  "get_stream_messages",
  "search_attachments",
  "read_attachment",
  "run_command",
  "describe_memo",
  "react_to_message",
  "schedule_follow_up",
  "list_follow_ups",
  "cancel_follow_up",
  "update_follow_up",
  "update_stream_brief",
  "read_doc",
  "edit_doc",
  "insert_block",
  "move_block",
  "delete_block",
  "set_doc_title",
  "create_doc",
  "delegate_task",
  "start_subagent",
  "report_back",
  "save_memo",
  "update_user_settings",
  "threa_guide",
  "github_repos",
  "github_commits",
  "github_pulls",
  "github_content",
  "github_workflows",
  "github_releases",
  "github_issues",
  "linear_list_issues",
  "linear_get_issue",
  "linear_list_projects",
  "linear_get_project",
] as const
export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number]

export const AgentToolNames = {
  SEND_MESSAGE: "send_message",
  WEB_SEARCH: "web_search",
  READ_URL: "read_url",
  GENERAL_RESEARCH: "general_research",
  SEARCH_MESSAGES: "search_messages",
  SEARCH_STREAMS: "search_streams",
  SEARCH_USERS: "search_users",
  GET_STREAM_MESSAGES: "get_stream_messages",
  SEARCH_ATTACHMENTS: "search_attachments",
  READ_ATTACHMENT: "read_attachment",
  RUN_COMMAND: "run_command",
  DESCRIBE_MEMO: "describe_memo",
  REACT_TO_MESSAGE: "react_to_message",
  SCHEDULE_FOLLOW_UP: "schedule_follow_up",
  LIST_FOLLOW_UPS: "list_follow_ups",
  CANCEL_FOLLOW_UP: "cancel_follow_up",
  UPDATE_FOLLOW_UP: "update_follow_up",
  UPDATE_STREAM_BRIEF: "update_stream_brief",
  READ_DOC: "read_doc",
  EDIT_DOC: "edit_doc",
  INSERT_BLOCK: "insert_block",
  MOVE_BLOCK: "move_block",
  DELETE_BLOCK: "delete_block",
  SET_DOC_TITLE: "set_doc_title",
  CREATE_DOC: "create_doc",
  DELEGATE_TASK: "delegate_task",
  START_SUBAGENT: "start_subagent",
  REPORT_BACK: "report_back",
  SAVE_MEMO: "save_memo",
  UPDATE_USER_SETTINGS: "update_user_settings",
  THREA_GUIDE: "threa_guide",
  GITHUB_REPOS: "github_repos",
  GITHUB_COMMITS: "github_commits",
  GITHUB_PULLS: "github_pulls",
  GITHUB_CONTENT: "github_content",
  GITHUB_WORKFLOWS: "github_workflows",
  GITHUB_RELEASES: "github_releases",
  GITHUB_ISSUES: "github_issues",
  LINEAR_LIST_ISSUES: "linear_list_issues",
  LINEAR_GET_ISSUE: "linear_get_issue",
  LINEAR_LIST_PROJECTS: "linear_list_projects",
  LINEAR_GET_PROJECT: "linear_get_project",
} as const satisfies Record<string, AgentToolName>

export const SOURCE_TYPES = ["web", "workspace", "github"] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

export const SourceTypes = {
  WEB: "web",
  WORKSPACE: "workspace",
  GITHUB: "github",
} as const satisfies Record<string, SourceType>

export const AGENT_TRIGGERS = ["mention", "companion"] as const
export type AgentTrigger = (typeof AGENT_TRIGGERS)[number]

export const AgentTriggers = {
  MENTION: "mention",
  COMPANION: "companion",
} as const satisfies Record<string, AgentTrigger>

export const FOLLOW_UP_STATUSES = ["pending", "fired", "cancelled", "failed"] as const
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number]

export const FOLLOW_UP_TERMINAL_STATUSES = ["fired", "cancelled", "failed"] as const satisfies readonly FollowUpStatus[]

export const FollowUpStatuses = {
  PENDING: "pending",
  FIRED: "fired",
  CANCELLED: "cancelled",
  FAILED: "failed",
} as const satisfies Record<string, FollowUpStatus>

export const DELEGATION_STATUSES = [
  "open",
  "claimed",
  "running",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number]

export const DelegationStatuses = {
  OPEN: "open",
  CLAIMED: "claimed",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
} as const satisfies Record<string, DelegationStatus>

export const DELEGATION_REOPEN_REASONS = ["claim_expired", "claim_released", "requeued"] as const
export type DelegationReopenReason = (typeof DELEGATION_REOPEN_REASONS)[number]

export const DELEGATION_TERMINAL_STATUSES = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly DelegationStatus[]

export const SUBAGENT_STATUSES = ["active", "completed", "cancelled", "failed", "expired"] as const
export type SubagentStatus = (typeof SUBAGENT_STATUSES)[number]

export const SubagentStatuses = {
  ACTIVE: "active",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED: "failed",
  EXPIRED: "expired",
} as const satisfies Record<string, SubagentStatus>

export const SUBAGENT_TERMINAL_STATUSES = [
  "completed",
  "cancelled",
  "failed",
  "expired",
] as const satisfies readonly SubagentStatus[]

export const SUBAGENT_FAILURE_REASONS = ["turn_failed", "session_orphaned", "kickoff_failed"] as const
export type SubagentFailureReason = (typeof SUBAGENT_FAILURE_REASONS)[number]

export const SubagentFailureReasons = {
  TURN_FAILED: "turn_failed",
  SESSION_ORPHANED: "session_orphaned",
  KICKOFF_FAILED: "kickoff_failed",
} as const satisfies Record<string, SubagentFailureReason>

export const SUBAGENT_TITLE_MAX_CHARS = 200
export const SUBAGENT_BRIEF_MAX_CHARS = 20_000

export const BOT_ACCESS_REQUEST_STATUSES = ["open", "approved", "denied"] as const
export type BotAccessRequestStatus = (typeof BOT_ACCESS_REQUEST_STATUSES)[number]

export const BotAccessRequestStatuses = {
  OPEN: "open",
  APPROVED: "approved",
  DENIED: "denied",
} as const satisfies Record<string, BotAccessRequestStatus>

export const DECISION_REQUEST_STATUSES = ["open", "resolved", "cancelled", "expired"] as const
export type DecisionRequestStatus = (typeof DECISION_REQUEST_STATUSES)[number]

export const DecisionRequestStatuses = {
  OPEN: "open",
  RESOLVED: "resolved",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
} as const satisfies Record<string, DecisionRequestStatus>

export const AGENT_APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "consumed"] as const
export type AgentApprovalStatus = (typeof AGENT_APPROVAL_STATUSES)[number]

export const AgentApprovalStatuses = {
  PENDING: "pending",
  APPROVED: "approved",
  DENIED: "denied",
  EXPIRED: "expired",
  CONSUMED: "consumed",
} as const satisfies Record<string, AgentApprovalStatus>

export const AgentApprovalOptionIds = {
  APPROVE: "approve",
  DENY: "deny",
} as const

export const DECISION_OPTION_TONES = ["primary", "neutral", "destructive"] as const
export type DecisionOptionTone = (typeof DECISION_OPTION_TONES)[number]

export const DECISION_NOTE_MAX_CHARS = 2000
export const DECISION_MAX_EXPIRES_IN_MS = 24 * 60 * 60 * 1000
export const DECISION_TITLE_MAX_CHARS = 200
export const DECISION_BODY_MAX_CHARS = 8000
export const DECISION_OPTIONS_MAX = 8
export const DECISION_OPTION_ID_MAX_CHARS = 64
export const DECISION_OPTION_LABEL_MAX_CHARS = 80
export const DECISION_EXTERNAL_REF_MAX_CHARS = 256

export const AGENT_SESSION_EVENT_TYPES = [
  "agent_session:started",
  "agent_session:completed",
  "agent_session:failed",
  "agent_session:interrupted",
  "agent_session:deleted",
] as const
export type AgentSessionEventType = (typeof AGENT_SESSION_EVENT_TYPES)[number]

export const TOOL_VERIFICATION_STATUSES = ["pending", "approved", "denied"] as const
export type ToolVerificationStatus = (typeof TOOL_VERIFICATION_STATUSES)[number]

export const ToolVerificationStatuses = {
  PENDING: "pending",
  APPROVED: "approved",
  DENIED: "denied",
} as const satisfies Record<string, ToolVerificationStatus>

export const AGENT_STEP_TYPES = [
  "context_received",
  "thinking",
  "reconsidering",
  "steer",
  "web_search",
  "visit_page",
  "workspace_search",
  "research",
  "github_access",
  "linear_access",
  "message_sent",
  "message_edited",
  "response",
  "tool_call",
  "tool_error",
  "rate_limited",
  "rate_limit_retry",
  "turn_digest",
  "model_escalated",
] as const
export type AgentStepType = (typeof AGENT_STEP_TYPES)[number]

export const AgentStepTypes = {
  CONTEXT_RECEIVED: "context_received",
  THINKING: "thinking",
  RECONSIDERING: "reconsidering",
  STEER: "steer",
  WEB_SEARCH: "web_search",
  VISIT_PAGE: "visit_page",
  WORKSPACE_SEARCH: "workspace_search",
  RESEARCH: "research",
  GITHUB_ACCESS: "github_access",
  LINEAR_ACCESS: "linear_access",
  MESSAGE_SENT: "message_sent",
  MESSAGE_EDITED: "message_edited",
  RESPONSE: "response",
  TOOL_CALL: "tool_call",
  TOOL_ERROR: "tool_error",
  RATE_LIMITED: "rate_limited",
  RATE_LIMIT_RETRY: "rate_limit_retry",
  TURN_DIGEST: "turn_digest",
  MODEL_ESCALATED: "model_escalated",
} as const satisfies Record<string, AgentStepType>

export const STEP_FRAME_PHASES = ["started"] as const
export type StepFramePhase = (typeof STEP_FRAME_PHASES)[number]

export const StepFramePhases = {
  STARTED: "started",
} as const satisfies Record<string, StepFramePhase>

export const PHASED_STEP_TYPES = [
  AgentStepTypes.TOOL_CALL,
  AgentStepTypes.TOOL_ERROR,
] as const satisfies readonly AgentStepType[]

export const AGENT_RECONSIDERATION_DECISIONS = ["kept_previous_response"] as const
export type AgentReconsiderationDecision = (typeof AGENT_RECONSIDERATION_DECISIONS)[number]

export const AgentReconsiderationDecisions = {
  KEPT_PREVIOUS_RESPONSE: "kept_previous_response",
} as const satisfies Record<string, AgentReconsiderationDecision>

export const AGENT_SESSION_STATUSES = ["pending", "running", "completed", "failed", "deleted", "superseded"] as const
export type AgentSessionStatus = (typeof AGENT_SESSION_STATUSES)[number]

export const AgentSessionStatuses = {
  PENDING: "pending",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
  DELETED: "deleted",
  SUPERSEDED: "superseded",
} as const satisfies Record<string, AgentSessionStatus>

export const AGENT_SESSION_FAILURE_KINDS = ["enclave_reconnect_timeout"] as const
export type AgentSessionFailureKind = (typeof AGENT_SESSION_FAILURE_KINDS)[number]

export const AgentSessionFailureKinds = {
  ENCLAVE_RECONNECT_TIMEOUT: "enclave_reconnect_timeout",
} as const satisfies Record<string, AgentSessionFailureKind>

export const PDF_PAGE_CLASSIFICATIONS = ["text_rich", "scanned", "complex_layout", "mixed", "empty"] as const
export type PdfPageClassification = (typeof PDF_PAGE_CLASSIFICATIONS)[number]

export const PdfPageClassifications = {
  TEXT_RICH: "text_rich",
  SCANNED: "scanned",
  COMPLEX_LAYOUT: "complex_layout",
  MIXED: "mixed",
  EMPTY: "empty",
} as const satisfies Record<string, PdfPageClassification>

export const PDF_JOB_STATUSES = ["preparing", "processing_pages", "assembling", "completed", "failed"] as const
export type PdfJobStatus = (typeof PDF_JOB_STATUSES)[number]

export const PdfJobStatuses = {
  PREPARING: "preparing",
  PROCESSING_PAGES: "processing_pages",
  ASSEMBLING: "assembling",
  COMPLETED: "completed",
  FAILED: "failed",
} as const satisfies Record<string, PdfJobStatus>

export const PDF_SIZE_TIERS = ["small", "medium", "large"] as const
export type PdfSizeTier = (typeof PDF_SIZE_TIERS)[number]

export const PdfSizeTiers = {
  SMALL: "small",
  MEDIUM: "medium",
  LARGE: "large",
} as const satisfies Record<string, PdfSizeTier>

export const EXTRACTION_SOURCE_TYPES = ["image", "pdf", "text", "word", "excel"] as const
export type ExtractionSourceType = (typeof EXTRACTION_SOURCE_TYPES)[number]

export const ExtractionSourceTypes = {
  IMAGE: "image",
  PDF: "pdf",
  TEXT: "text",
  WORD: "word",
  EXCEL: "excel",
} as const satisfies Record<string, ExtractionSourceType>

export const TEXT_FORMATS = ["plain", "markdown", "json", "yaml", "csv", "code"] as const
export type TextFormat = (typeof TEXT_FORMATS)[number]

export const TextFormats = {
  PLAIN: "plain",
  MARKDOWN: "markdown",
  JSON: "json",
  YAML: "yaml",
  CSV: "csv",
  CODE: "code",
} as const satisfies Record<string, TextFormat>

export const TEXT_SIZE_TIERS = ["small", "medium", "large"] as const
export type TextSizeTier = (typeof TEXT_SIZE_TIERS)[number]

export const TextSizeTiers = {
  SMALL: "small",
  MEDIUM: "medium",
  LARGE: "large",
} as const satisfies Record<string, TextSizeTier>

export const INJECTION_STRATEGIES = ["full", "full_with_note", "summary"] as const
export type InjectionStrategy = (typeof INJECTION_STRATEGIES)[number]

export const InjectionStrategies = {
  FULL: "full",
  FULL_WITH_NOTE: "full_with_note",
  SUMMARY: "summary",
} as const satisfies Record<string, InjectionStrategy>

export const WORKSPACE_INTEGRATION_PROVIDERS = ["github", "linear"] as const
export type WorkspaceIntegrationProvider = (typeof WORKSPACE_INTEGRATION_PROVIDERS)[number]

export const WorkspaceIntegrationProviders = {
  GITHUB: "github",
  LINEAR: "linear",
} as const satisfies Record<string, WorkspaceIntegrationProvider>

export const WORKSPACE_INTEGRATION_PROVIDER_NAMES: Record<WorkspaceIntegrationProvider, string> = {
  github: "GitHub",
  linear: "Linear",
}

export const WORKSPACE_INTEGRATION_STATUSES = ["active", "inactive", "error"] as const
export type WorkspaceIntegrationStatus = (typeof WORKSPACE_INTEGRATION_STATUSES)[number]

export const WorkspaceIntegrationStatuses = {
  ACTIVE: "active",
  INACTIVE: "inactive",
  ERROR: "error",
} as const satisfies Record<string, WorkspaceIntegrationStatus>

export const LINK_PREVIEW_CONTENT_TYPES = [
  "website",
  "pdf",
  "image",
  "video",
  "message_link",
  "stream_link",
  "memo_link",
  "conversation_link",
  "delegation_link",
] as const
export type LinkPreviewContentType = (typeof LINK_PREVIEW_CONTENT_TYPES)[number]

export const LinkPreviewContentTypes = {
  WEBSITE: "website",
  PDF: "pdf",
  IMAGE: "image",
  VIDEO: "video",
  MESSAGE_LINK: "message_link",
  STREAM_LINK: "stream_link",
  MEMO_LINK: "memo_link",
  CONVERSATION_LINK: "conversation_link",
  DELEGATION_LINK: "delegation_link",
} as const satisfies Record<string, LinkPreviewContentType>

export const IN_APP_LINK_CONTENT_TYPES = [
  "message_link",
  "stream_link",
  "memo_link",
  "conversation_link",
  "delegation_link",
] as const
export type InAppLinkContentType = (typeof IN_APP_LINK_CONTENT_TYPES)[number]

export function isInAppLinkContentType(contentType: LinkPreviewContentType): contentType is InAppLinkContentType {
  return (IN_APP_LINK_CONTENT_TYPES as readonly string[]).includes(contentType)
}

export type InlineChipContentType = Exclude<InAppLinkContentType, "memo_link">
export const INLINE_CHIP_CONTENT_TYPES = IN_APP_LINK_CONTENT_TYPES.filter(
  (t): t is InlineChipContentType => t !== "memo_link"
)

export function isInlineChipContentType(contentType: LinkPreviewContentType): contentType is InlineChipContentType {
  return (INLINE_CHIP_CONTENT_TYPES as readonly string[]).includes(contentType)
}

export const LINK_PREVIEW_STATUSES = ["pending", "completed", "failed"] as const
export type LinkPreviewStatus = (typeof LINK_PREVIEW_STATUSES)[number]

export const LinkPreviewStatuses = {
  PENDING: "pending",
  COMPLETED: "completed",
  FAILED: "failed",
} as const satisfies Record<string, LinkPreviewStatus>

export const GITHUB_PREVIEW_TYPES = [
  "github_pr",
  "github_issue",
  "github_commit",
  "github_file",
  "github_diff",
  "github_comment",
] as const
export type GitHubPreviewType = (typeof GITHUB_PREVIEW_TYPES)[number]

export const GitHubPreviewTypes = {
  PR: "github_pr",
  ISSUE: "github_issue",
  COMMIT: "github_commit",
  FILE: "github_file",
  DIFF: "github_diff",
  COMMENT: "github_comment",
} as const satisfies Record<string, GitHubPreviewType>

export const LINEAR_PREVIEW_TYPES = ["linear_issue", "linear_comment", "linear_project", "linear_document"] as const
export type LinearPreviewType = (typeof LINEAR_PREVIEW_TYPES)[number]

export const LinearPreviewTypes = {
  ISSUE: "linear_issue",
  COMMENT: "linear_comment",
  PROJECT: "linear_project",
  DOCUMENT: "linear_document",
} as const satisfies Record<string, LinearPreviewType>

export const VIDEO_PREVIEW_PROVIDERS = ["youtube", "vimeo", "loom", "twitch"] as const
export type VideoPreviewProvider = (typeof VIDEO_PREVIEW_PROVIDERS)[number]

export const VideoPreviewProviders = {
  YOUTUBE: "youtube",
  VIMEO: "vimeo",
  LOOM: "loom",
  TWITCH: "twitch",
} as const satisfies Record<string, VideoPreviewProvider>

export const VIDEO_PREVIEW_TYPES = ["video"] as const
export type VideoPreviewType = (typeof VIDEO_PREVIEW_TYPES)[number]

export const VideoPreviewTypes = {
  VIDEO: "video",
} as const satisfies Record<string, VideoPreviewType>

export type RichLinkPreviewType = GitHubPreviewType | LinearPreviewType | VideoPreviewType

export const SHARE_FLAVORS = ["pointer", "quote"] as const
export type ShareFlavor = (typeof SHARE_FLAVORS)[number]

export const ShareFlavors = {
  POINTER: "pointer",
  QUOTE: "quote",
} as const satisfies Record<string, ShareFlavor>

export const ShareErrorCodes = {
  PRIVACY_CONFIRMATION_REQUIRED: "SHARE_PRIVACY_CONFIRMATION_REQUIRED",
  SOURCE_MESSAGE_NOT_FOUND: "SHARE_SOURCE_MESSAGE_NOT_FOUND",
  SOURCE_STREAM_MISMATCH: "SHARE_SOURCE_STREAM_MISMATCH",
  SOURCE_STREAM_NOT_FOUND: "SHARE_SOURCE_STREAM_NOT_FOUND",
  CROSS_WORKSPACE_FORBIDDEN: "SHARE_CROSS_WORKSPACE_FORBIDDEN",
  SOURCE_FORBIDDEN: "SHARE_SOURCE_FORBIDDEN",
  E2E_SHARING_NOT_ALLOWED: "SHARE_E2E_NOT_ALLOWED",
} as const

export const MessageReferenceErrorCodes = {
  SOURCE_NOT_FOUND: "REFERENCE_SOURCE_NOT_FOUND",
  VERSION_NOT_FOUND: "REFERENCE_VERSION_NOT_FOUND",
  RANGE_INVALID: "REFERENCE_RANGE_INVALID",
  RANGE_NOT_FOUND: "REFERENCE_RANGE_NOT_FOUND",
} as const

export const MessageErrorCodes = {
  ENQUEUE_UNAVAILABLE: "ENQUEUE_UNAVAILABLE",
} as const

export const ScratchpadAgentErrorCodes = {
  BOT_NOT_FOUND: "AGENT_BOT_NOT_FOUND",
  BOT_NOT_PERSONAL: "AGENT_BOT_NOT_PERSONAL",
  BOT_NOT_SCRATCHPAD_CAPABLE: "AGENT_BOT_NOT_SCRATCHPAD_CAPABLE",
  E2E_UNSUPPORTED: "SCRATCHPAD_AGENT_E2E_UNSUPPORTED",
  MODEL_WITHOUT_BOT: "AGENT_MODEL_WITHOUT_BOT",
} as const

export const AGENT_MODEL_MAX_LENGTH = 200

export const INTERNAL_API_KEY_HEADER = "X-Internal-Api-Key"

export const ENCLAVE_CALLBACK_TOKEN_HEADER = "X-Enclave-Callback-Token"

export const THREA_CALLBACK_TOKEN_HEADER = "X-Threa-Callback-Token"

export const THREA_VERSION_HEADER = "Threa-Version"

export const THREA_APPROVAL_HEADER = "Threa-Approval"

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"

export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed"

export const ACCOUNT_ASSERTION_HEADER = "X-Threa-Account"

export const THREA_CLIENT_HEADER = "X-Threa-Client"
export const THREA_WEB_CLIENT = "web"

export const ACCOUNT_ASSERTION_SOCKET_FIELD = "assertedAccount"

export const AuthErrorCodes = {
  ACCOUNT_MISMATCH: "ACCOUNT_MISMATCH",
  INVALID_ACCOUNT_ASSERTION: "INVALID_ACCOUNT_ASSERTION",
} as const

export const ORIGINAL_HOST_HEADER = "X-Threa-Host"

export const E2E_ACTOR_KINDS = ["bot", "enclave"] as const
export type E2eActorKind = (typeof E2E_ACTOR_KINDS)[number]

export const E2eActorKinds = {
  BOT: "bot",
  ENCLAVE: "enclave",
} as const satisfies Record<string, E2eActorKind>

export const E2E_ENCLAVE_ACTOR_ID = "enclave"

export const E2E_KEY_WRAP_RECIPIENT_KINDS = ["user", "bot", "enclave"] as const
export type E2eKeyWrapRecipientKind = (typeof E2E_KEY_WRAP_RECIPIENT_KINDS)[number]

export const E2eKeyWrapRecipientKinds = {
  USER: "user",
  BOT: "bot",
  ENCLAVE: "enclave",
} as const satisfies Record<string, E2eKeyWrapRecipientKind>

export const VOICE_DRAFT_CONTEXT_MAX_CHARS = 2_000

export const HEARTBEAT_INTERACTION_THROTTLE_MS = 15_000

export const ACTIVE_SESSION_WINDOW_MS = 60_000

export const PERIODIC_HEARTBEAT_INTERVAL_MS = 30_000

export const AGENT_SESSION_ABORT_EVENT = "agent_session:research:abort"

export const PRESENCE_INTERACTION_WINDOW_MS = 2 * 60 * 1_000

export const BOT_TYPES = ["shared", "personal"] as const
export type BotType = (typeof BOT_TYPES)[number]

export const BotTypes = {
  SHARED: "shared",
  PERSONAL: "personal",
} as const satisfies Record<string, BotType>

export const BOT_TRAITS = ["mentionable", "active-scratchpad"] as const
export type BotTrait = (typeof BOT_TRAITS)[number]

export const BotTraits = {
  MENTIONABLE: "mentionable",
  ACTIVE_SCRATCHPAD: "active-scratchpad",
} as const satisfies Record<string, BotTrait>

export const BOT_RUNTIME_KINDS = ["pi-local", "hermes", "openclaw", "claude-code-channel", "t3code", "custom"] as const
export type BotRuntimeKind = (typeof BOT_RUNTIME_KINDS)[number]

export const BotRuntimeKinds = {
  PI_LOCAL: "pi-local",
  HERMES: "hermes",
  OPENCLAW: "openclaw",
  CLAUDE_CODE_CHANNEL: "claude-code-channel",
  T3CODE: "t3code",
  CUSTOM: "custom",
} as const satisfies Record<string, BotRuntimeKind>

export const SUPERVISOR_HELD_PRESENCE_TTL_MS = 5 * 60_000

export const PI_TOOL_TRACE_FORMAT = "pi_tool_trace" as const

export const PI_TOOL_TRACE_SECTION_LABELS = ["Arguments", "Output", "Error output", "Details"] as const
export type PiToolTraceSectionLabel = (typeof PI_TOOL_TRACE_SECTION_LABELS)[number]

export const PiToolTraceSectionLabels = {
  ARGUMENTS: "Arguments",
  OUTPUT: "Output",
  ERROR_OUTPUT: "Error output",
  DETAILS: "Details",
} as const satisfies Record<string, PiToolTraceSectionLabel>

export const PI_TOOL_TRACE_REDACTED_BODIES = {
  ARGUMENTS: "Tool arguments omitted for safety.",
  OUTPUT: "Tool output omitted for safety.",
} as const
export const PI_TOOL_TRACE_REDACTED_BODY_SET: ReadonlySet<string> = new Set(
  Object.values(PI_TOOL_TRACE_REDACTED_BODIES)
)

export const BOT_RUNTIME_SESSION_LINK_STATUSES = ["active", "paused", "ended", "archived"] as const
export type BotRuntimeSessionLinkStatus = (typeof BOT_RUNTIME_SESSION_LINK_STATUSES)[number]

export const BotRuntimeSessionLinkStatuses = {
  ACTIVE: "active",
  PAUSED: "paused",
  ENDED: "ended",
  ARCHIVED: "archived",
} as const satisfies Record<string, BotRuntimeSessionLinkStatus>

export const RUNTIME_REPLY_MODES = ["flat", "thread"] as const
export type RuntimeReplyMode = (typeof RUNTIME_REPLY_MODES)[number]

export const RuntimeReplyModes = {
  FLAT: "flat",
  THREAD: "thread",
} as const satisfies Record<string, RuntimeReplyMode>

export const BOT_RUNTIME_STATUSES = ["available", "busy", "offline", "error"] as const
export type BotRuntimeStatus = (typeof BOT_RUNTIME_STATUSES)[number]

export const BotRuntimeStatuses = {
  AVAILABLE: "available",
  BUSY: "busy",
  OFFLINE: "offline",
  ERROR: "error",
} as const satisfies Record<string, BotRuntimeStatus>

export const BOT_INPUT_UPDATE_MODES = ["live", "restart"] as const
export type BotInputUpdateMode = (typeof BOT_INPUT_UPDATE_MODES)[number]

export const BOT_INVOCATION_CANCELLATION_REASONS = [
  "routing_changed",
  "source_deleted",
  "input_restart",
  "adapter_restart_required",
  "key_grant_lost",
  "input_stale",
] as const
export type BotInvocationCancellationReason = (typeof BOT_INVOCATION_CANCELLATION_REASONS)[number]

export const BOT_INVOCATION_STATUSES = [
  "pending",
  "claimed",
  "completed",
  "failed",
  "cancelled",
  "expired",
  "parked",
] as const
export type BotInvocationStatus = (typeof BOT_INVOCATION_STATUSES)[number]

export const BotInvocationStatuses = {
  PENDING: "pending",
  CLAIMED: "claimed",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
  EXPIRED: "expired",
  PARKED: "parked",
} as const satisfies Record<string, BotInvocationStatus>

export const BOT_INVOCATION_TRIGGERS = [
  "mention",
  "active-scratchpad",
  "session-control",
  "brief",
  "runtime-origin",
  "reaction",
] as const
export type BotInvocationTrigger = (typeof BOT_INVOCATION_TRIGGERS)[number]

export const BotInvocationTriggers = {
  MENTION: "mention",
  ACTIVE_SCRATCHPAD: "active-scratchpad",
  SESSION_CONTROL: "session-control",
  RUNTIME_ORIGIN: "runtime-origin",
  BRIEF: "brief",
  REACTION: "reaction",
} as const satisfies Record<string, BotInvocationTrigger>

export const UNROUTED_BOT_INVOCATION_TRIGGERS: readonly BotInvocationTrigger[] = [
  "session-control",
  "brief",
  "runtime-origin",
  "reaction",
]

export const BOT_INVOCATION_CAPABILITIES = [
  "mentionable",
  "active-scratchpad",
  "session-control",
  "queued-message",
  "reaction",
] as const
export type BotInvocationCapability = (typeof BOT_INVOCATION_CAPABILITIES)[number]

export const BotInvocationCapabilities = {
  MENTIONABLE: "mentionable",
  ACTIVE_SCRATCHPAD: "active-scratchpad",
  SESSION_CONTROL: "session-control",
  QUEUED_MESSAGE: "queued-message",
  REACTION: "reaction",
} as const satisfies Record<string, BotInvocationCapability>

export function botHasCapability(
  bot: { traits: readonly BotTrait[] },
  capability: Extract<BotInvocationCapability, BotTrait>
): boolean {
  return bot.traits.includes(capability)
}

export const SOCIAL_PROVIDERS = ["GoogleOAuth", "MicrosoftOAuth"] as const
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number]

export const MAGIC_CODE_LENGTH = 6

export const E2E_PLACEHOLDER_CONTENT_MARKDOWN = "\u200B"

export const ENCRYPTED_MESSAGE_PREVIEW_LABEL = "\uD83D\uDD12 Encrypted message"
