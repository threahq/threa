// INV-72: the tables below classify every bootstrap field; the tests prove each declaration.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, type QueryKey } from "@tanstack/react-query"
import type { Table } from "dexie"
import {
  ALL_SIDEBAR_CONFIG,
  DEFAULT_USER_PREFERENCES,
  DEFAULT_WORKSPACE_SETTINGS,
  SMART_SIDEBAR_CONFIG,
  WORKSPACE_PERMISSION_SCOPES,
  type ActivityCreatedPayload,
  type ActorCopy,
  type Bot,
  type EmojiCreatedPayload,
  type Label,
  type LabelAssignedPayload,
  type LabelAssignment,
  type LabelUpsertedPayload,
  type OtherWorkspaceUpdatedPayload,
  type PersonaListItem,
  type Slot,
  type Stream,
  type StreamBootstrap,
  type StreamEvent,
  type StreamMember,
  type StreamWithPreview,
  type ThreadSummary,
  type User,
  type WorkspaceBootstrap,
  type WorkspaceNameUpdatedPayload,
} from "@threahq/types"
import { db, type ThreaDatabase } from "@/db"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import { savedKeys } from "@/hooks/use-saved"
import { scheduledKeys } from "@/hooks/use-scheduled"
import { conversationKeys } from "@/hooks/use-conversations"
import { resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { resetRowConfirmations } from "./bootstrap-diff"
import {
  applyReconnectBootstrapBatch,
  applyWorkspaceBootstrap,
  registerWorkspaceSocketHandlers,
} from "./workspace-sync"
import { applyStreamBootstrap, registerStreamSocketHandlers, type ThreadUpdatedPayload } from "./stream-sync"
import type { SyncEventSource } from "./socket-event-gate"
import { replayHealedQueryKeys } from "./sync-engine"

type LiveEvents = readonly [string, ...string[]]
type TableName = { [K in keyof ThreaDatabase]: ThreaDatabase[K] extends Table ? K : never }[keyof ThreaDatabase] &
  string
type IdbHome = `${TableName}${"" | ` ${string}` | `.${string}`}`
type Only<T> = T & { [V in Exclude<"idb" | "live" | "fixed" | "memoryOnly" | "knownGap", keyof T>]?: never }
type FieldContract<K, KnownGap> =
  | Only<{ idb: IdbHome; live: LiveEvents }>
  | Only<{ idb: IdbHome; fixed: string }>
  | Only<{ memoryOnly: string }>
  | (K extends KnownGap ? Only<{ idb?: IdbHome; knownGap: string }> : never)

type WorkspaceKnownGap =
  | "commands"
  | "configuredToolCategories"
  | "emojiWeights"
  | "viewerPermissions"
  | "workspaceSettings"
  | "boardViews"
  | "viewerIsPlatformAdmin"
type StreamKnownGap =
  | "membership"
  | "connectedWorkspaces"
  | "members"
  | "botMemberIds"
  | "commands"
  | "allowedToolCategories"
  | "configuredToolCategories"

const WORKSPACE_BOOTSTRAP_CONTRACT = {
  workspace: { idb: "workspaces row", live: ["workspace:name_updated", "workspace:icon_updated"] },
  users: {
    idb: "workspaceUsers rows",
    live: ["workspace_user:added", "workspace_user:removed", "workspace_user:updated"],
  },
  streams: {
    idb: "streams rows",
    live: [
      "stream:created",
      "stream:updated",
      "stream:archived",
      "stream:unarchived",
      "stream:display_name_updated",
      "stream:message_count",
      "stream:doc_moved",
      "stream:activity",
      "stream:member_added",
      "stream:member_removed",
    ],
  },
  streamMemberships: {
    idb: "streamMemberships rows",
    live: ["stream:created", "stream:member_added", "stream:member_removed", "stream:notification_level_updated"],
  },
  streamReadState: {
    idb: "streamReadState rows",
    live: ["stream:read", "stream:read_set", "stream:read_messages", "stream:read_all"],
  },
  inboxHeldStreamIds: { idb: "unreadState.inboxHeldStreamIds", live: ["stream:inbox_updated", "stream:read"] },
  inboxArrivedAt: {
    idb: "unreadState.inboxArrivedAt",
    live: ["stream:activity", "stream:read", "stream:inbox_updated"],
  },
  unreadCounts: {
    idb: "unreadState.unreadCounts",
    live: ["stream:activity", "stream:read", "stream:read_set", "stream:read_messages", "stream:read_all"],
  },
  messageCounts: {
    idb: "unreadState.latestOrdinals",
    live: ["stream:activity", "stream:read", "stream:read_set", "stream:read_messages"],
  },
  readMessageIds: {
    idb: "unreadState.readMessageIds",
    live: ["stream:read_messages", "stream:read", "stream:read_set", "stream:read_all"],
  },
  mentionCounts: {
    idb: "unreadState.mentionCounts",
    live: ["activity:created", "activity:read", "stream:read", "stream:archived"],
  },
  activityCounts: {
    idb: "unreadState.activityCounts",
    live: ["activity:created", "activity:read", "stream:read", "stream:archived"],
  },
  unreadActivityCount: {
    idb: "unreadState.unreadActivityCount",
    live: ["activity:created", "activity:read", "stream:read", "stream:archived"],
  },
  unreadActivities: {
    idb: "unreadState.unreadActivities",
    live: ["activity:created", "activity:read", "stream:read", "stream:archived"],
  },
  mutedStreamIds: {
    idb: "unreadState.mutedStreamIds",
    live: ["stream:notification_level_updated", "stream:created", "stream:member_added"],
  },
  onboardingStreamId: { idb: "workspaceMetadata.onboardingStreamId", live: ["stream:created"] },
  dmPeers: { idb: "dmPeers rows", live: ["stream:created"] },
  personas: { idb: "personas rows", live: ["agent_config:updated"] },
  bots: { idb: "bots rows", live: ["bot:created", "bot:updated", "stream:member_added"] },
  actorCopies: { idb: "actorCopies rows", live: ["actor_copy:upserted"] },
  otherWorkspaces: { idb: "workspaceMetadata.otherWorkspaces", live: ["workspace:other_workspace_updated"] },
  emojis: { idb: "workspaceMetadata.emojis", live: ["emoji:created", "emoji:imported", "emoji:deleted"] },
  featureFlags: {
    idb: "workspaceMetadata.featureFlags",
    live: ["feature_flags:updated", "feature_flags:workspace_updated"],
  },
  userPreferences: { idb: "userPreferences row", live: ["user_preferences:updated"] },
  sidebarConfig: { idb: "sidebarConfigs row", live: ["sidebar_config:updated"] },
  labels: { idb: "labels rows", live: ["label:created", "label:updated", "label:deleted"] },
  labelAssignments: { idb: "labelAssignments rows", live: ["label:assigned", "label:unassigned", "label:deleted"] },
  archivedStreams: { idb: "streams rows with archivedAt", live: ["stream:archived", "stream:unarchived"] },
  commands: {
    idb: "workspaceMetadata.commands",
    knownGap: "No live event; a changed command list waits for the next bootstrap.",
  },
  configuredToolCategories: {
    idb: "workspaceMetadata.configuredToolCategories",
    knownGap: "Connecting GitHub or Linear isn't live.",
  },
  emojiWeights: {
    idb: "workspaceMetadata.emojiWeights",
    knownGap: "Other devices' reactions reach the ranking only on the next bootstrap.",
  },
  viewerPermissions: { knownGap: "Not stored, and a role change doesn't update it until the next bootstrap." },
  workspaceSettings: { knownGap: "Query cache only; offline it falls back to defaults." },
  boardViews: { knownGap: "Query cache only; the lens picker can't load offline." },
  viewerIsPlatformAdmin: { knownGap: "Query cache only; the backoffice link is hidden offline." },
  syncHead: { memoryOnly: "Protocol watermark that seeds the sync cursor." },
  activeAgentSessions: { memoryOnly: "Transient; re-seeded on every reconnect." },
  activeCalls: { memoryOnly: "Transient; re-seeded on every reconnect." },
  analytics: { memoryOnly: "Static region config; nothing is captured offline." },
  invitations: { memoryOnly: "Unused: the users tab fetches its own invitation list." },
} as const satisfies { [K in keyof WorkspaceBootstrap]-?: FieldContract<K, WorkspaceKnownGap> }

const STREAM_BOOTSTRAP_CONTRACT = {
  stream: {
    idb: "streams row",
    live: [
      "stream:updated",
      "stream:archived",
      "stream:unarchived",
      "stream:display_name_updated",
      "stream:message_count",
    ],
  },
  events: {
    idb: "events rows",
    live: [
      "message:created",
      "message:edited",
      "message:deleted",
      "messages:moved",
      "memo:updated",
      "reaction:added",
      "reaction:removed",
      "link_preview:ready",
      "attachment:transcoded",
      "attachment:thumbnailed",
      "attachment:upload_status_changed",
      "attachment:audio_processed",
      "stream:created",
      "stream:member_joined",
      "stream:member_added",
      "stream:member_removed",
      "command:dispatched",
      "command:completed",
      "command:failed",
      "command:progress",
      "stream:aside_anchored",
      "stream:doc_created",
      "stream:doc_moved",
      "stream:doc_activity",
      "agent_session:started",
      "agent_session:completed",
      "agent_session:failed",
      "agent_session:interrupted",
      "agent_session:deleted",
      "stream:memos_captured",
      "stream:agent_follow_up_scheduled",
      "stream:agent_follow_up_cancelled",
      "stream:delegation_created",
      "stream:delegation_status_changed",
      "stream:subagent_created",
      "stream:subagent_status_changed",
      "stream:bot_access_requested",
      "stream:bot_access_status_changed",
      "stream:decision_requested",
      "stream:decision_resolved",
      "stream:brief_updated",
      "stream:call_started",
      "stream:call_ended",
      "stream:archived",
      "stream:unarchived",
      "stream:description_set",
    ],
  },
  readState: { idb: "streamReadState row", live: ["stream:read", "stream:read_set", "stream:read_messages"] },
  threadStates: { idb: "events payload thread fields", live: ["thread:updated"] },
  unreadCount: { idb: "unreadState.unreadCounts", live: ["stream:activity", "stream:read", "stream:read_set"] },
  messageCount: { idb: "unreadState.latestOrdinals", live: ["stream:activity", "stream:read"] },
  slots: { idb: "slots rows", live: ["pointer:invalidated", "message:created", "message:edited"] },
  contextBag: { idb: "streams.contextBag", fixed: "Set when the stream is created." },
  membership: {
    idb: "streams.notificationLevel",
    knownGap:
      "Only the level is stored, on the streams row; the live notification-level event updates the streamMemberships row instead.",
  },
  connectedWorkspaces: {
    idb: "streams.connectedWorkspaceIds",
    knownGap: "The mention picker reads the query cache, and non-admins don't learn of a new partner live.",
  },
  members: { knownGap: "Query cache only; the members tab and stream pickers are empty offline." },
  botMemberIds: { knownGap: "Query cache only; bot presence and pickers are empty offline." },
  commands: { knownGap: "Query cache only; offline falls back to the workspace commands." },
  allowedToolCategories: { knownGap: "Query cache only, with no live event for other devices." },
  configuredToolCategories: { knownGap: "Query cache only; duplicates the workspace metadata copy." },
  latestSequence: { memoryOnly: "Event-window bookkeeping." },
  hasOlderEvents: { memoryOnly: "Event-window bookkeeping." },
  syncMode: { memoryOnly: "Event-window bookkeeping." },
  snapshotAt: { memoryOnly: "Event-window bookkeeping." },
  archivedAncestor: { memoryOnly: "Fallback; the stored ancestor chain is the primary source." },
  botRuntimePresence: { memoryOnly: "Transient presence." },
  activeCall: { memoryOnly: "Transient; re-read on reconnect." },
  sharedMessages: { memoryOnly: "Legacy carrier; slots win when both are present and are the stored copy." },
  mentionCount: { memoryOnly: "Unused: the UI reads the workspace counters." },
  activityCount: { memoryOnly: "Unused: the UI reads the workspace counters." },
} as const satisfies { [K in keyof StreamBootstrap]-?: FieldContract<K, StreamKnownGap> }

type PersistedField<C> = { [K in keyof C]: C[K] extends { idb: string } ? K : never }[keyof C]
type LiveField<C> = { [K in keyof C]: C[K] extends { live: LiveEvents } ? K : never }[keyof C]
type LiveEvent<T> = T extends { live: infer L extends LiveEvents } ? L[number] : never
type LiveCases<C> = { [K in LiveField<C>]: { event: LiveEvent<C[K]>; payload: unknown; expected: unknown } }
type Reader = (db: ThreaDatabase) => Promise<{ stored: unknown; expected: unknown }>

type NonLiveField =
  | Exclude<keyof typeof WORKSPACE_BOOTSTRAP_CONTRACT, LiveField<typeof WORKSPACE_BOOTSTRAP_CONTRACT>>
  | Exclude<keyof typeof STREAM_BOOTSTRAP_CONTRACT, LiveField<typeof STREAM_BOOTSTRAP_CONTRACT>>
type HealingOnly<T> = T & {
  [V in Exclude<"bootstrapField" | "collapseRefetch" | "reconnectRead" | "transient" | "knownGap", keyof T>]?: never
}
type BoundEventKnownGap =
  | "invitation:sent"
  | "invitation:accepted"
  | "invitation:revoked"
  | "invitation:link-created"
  | "invitation:link-claimed"
  | "memo:created"
  | "saved_suggestion:upserted"
  | "board:conversation_hide_changed"
  | "board:stream_mute_changed"
type BoundEventHealing<E> =
  | HealingOnly<{ bootstrapField: NonLiveField }>
  | HealingOnly<{ collapseRefetch: QueryKey }>
  | HealingOnly<{ reconnectRead: string }>
  | HealingOnly<{ transient: string }>
  | (E extends BoundEventKnownGap ? HealingOnly<{ knownGap: string }> : never)

function classifyBoundEvents<T extends { [E in keyof T]: BoundEventHealing<E> }>(table: T): T {
  return table
}

// A gap that gets fixed must leave its KnownGap union, so a fixed field can't slide back.
type GapField<C> = { [K in keyof C]: C[K] extends { knownGap: string } ? K : never }[keyof C]
type FixedGap =
  | Exclude<WorkspaceKnownGap, GapField<typeof WORKSPACE_BOOTSTRAP_CONTRACT>>
  | Exclude<StreamKnownGap, GapField<typeof STREAM_BOOTSTRAP_CONTRACT>>
  | Exclude<BoundEventKnownGap, GapField<typeof BOUND_EVENT_HEALING>>
const _gapListsCurrent: [FixedGap] extends [never] ? true : FixedGap = true
void _gapListsCurrent

const WS = "ws_contract"
const STREAM_ID = "stream_roadmap"
const ME = "usr_ada"
const ME_WORKOS = "workos_ada"
const PEER = "usr_grace"
const T0 = "2026-11-02T09:00:00.000Z"
const T1 = "2026-11-03T14:30:00.000Z"

const BOUND_EVENT_HEALING = classifyBoundEvents({
  "workspace_settings:updated": { bootstrapField: "workspaceSettings" },
  "stream_connection:updated": { bootstrapField: "connectedWorkspaces" },
  "bot_runtime:presence": { bootstrapField: "botRuntimePresence" },
  "call:participants_changed": { bootstrapField: "activeCall" },
  "agent_session:progress": { bootstrapField: "activeAgentSessions" },
  "agent_session:activity_started": { bootstrapField: "activeAgentSessions" },
  "agent_session:substep": { bootstrapField: "activeAgentSessions" },
  "agent_session:activity_ended": { bootstrapField: "activeAgentSessions" },
  "saved:upserted": { collapseRefetch: savedKeys.all },
  "saved:deleted": { collapseRefetch: savedKeys.all },
  "saved_reminder:fired": { collapseRefetch: savedKeys.all },
  "scheduled_message:upserted": { collapseRefetch: scheduledKeys.all },
  "scheduled_message:sent": { collapseRefetch: scheduledKeys.all },
  "scheduled_message:cancelled": { collapseRefetch: scheduledKeys.all },
  "conversation:created": { collapseRefetch: conversationKeys.workspaceLists(WS) },
  "conversation:updated": { collapseRefetch: conversationKeys.workspaceLists(WS) },
  "conversation:message_assigned": { collapseRefetch: conversationKeys.workspaceLists(WS) },
  "draft:upserted": { reconnectRead: "The sync engine re-pulls the author's drafts on every connect." },
  "draft:deleted": { reconnectRead: "The sync engine re-pulls the author's drafts on every connect." },
  "call:invitation_created": { transient: "A ring expires within seconds; a missed one is already over." },
  "call:invitation_settled": { transient: "A ring expires within seconds; a missed one is already over." },
  "invitation:sent": { knownGap: "A collapsed catch-up doesn't refetch the invitation list." },
  "invitation:accepted": { knownGap: "A collapsed catch-up doesn't refetch the invitation list." },
  "invitation:revoked": { knownGap: "A collapsed catch-up doesn't refetch the invitation list." },
  "invitation:link-created": { knownGap: "A collapsed catch-up doesn't refetch the invitation list." },
  "invitation:link-claimed": { knownGap: "A collapsed catch-up doesn't refetch the invitation list." },
  "memo:created": { knownGap: "A collapsed catch-up doesn't refetch memo searches." },
  "saved_suggestion:upserted": { knownGap: "A collapsed catch-up doesn't refetch saved suggestions." },
  "board:conversation_hide_changed": { knownGap: "A collapsed catch-up doesn't refetch board exclusions." },
  "board:stream_mute_changed": { knownGap: "A collapsed catch-up doesn't refetch board exclusions." },
})

function makeUser(id: string, name: string, overrides: Partial<User> = {}): User {
  return {
    id,
    workspaceId: WS,
    workosUserId: `workos_${id.slice(4)}`,
    email: `${id.slice(4)}@example.com`,
    role: "member",
    slug: id.slice(4),
    name,
    description: `${name}'s profile`,
    avatarUrl: `avatars/${WS}/${id}/1`,
    timezone: "Europe/Stockholm",
    locale: "sv",
    pronouns: "she/her",
    phone: "+46000000000",
    githubUsername: id.slice(4),
    statusEmoji: "coffee",
    statusText: "Heads down",
    statusExpiresAt: T1,
    statusPausesNotifications: true,
    notificationsPausedUntil: T1,
    notificationsPausedIndefinitely: false,
    setupCompleted: true,
    joinedAt: T0,
    originWorkspaceId: null,
    ...overrides,
  }
}

function makeStream(id: string, overrides: Partial<Stream> = {}): Stream {
  return {
    id,
    workspaceId: WS,
    type: "channel",
    displayName: `Stream ${id}`,
    slug: id.replace("stream_", ""),
    description: `About ${id}`,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: ME,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    ...overrides,
  }
}

function makeStreamWithPreview(id: string, overrides: Partial<Stream> = {}): StreamWithPreview {
  return {
    ...makeStream(id, overrides),
    lastMessagePreview: { authorId: PEER, authorType: "user", content: `Latest in ${id}`, createdAt: T0 },
  }
}

function makeBot(id: string, name: string): Bot {
  return {
    id,
    workspaceId: WS,
    type: "shared",
    ownerUserId: null,
    readsAsOwner: false,
    traits: ["mentionable"],
    slug: name.toLowerCase(),
    name,
    description: `${name} bot`,
    avatarEmoji: "robot",
    avatarUrl: null,
    archivedAt: null,
    createdAt: T0,
    updatedAt: T0,
  }
}

function makeLabel(id: string, name: string): Label {
  return {
    id,
    workspaceId: WS,
    creatorActorType: "user",
    creatorUserId: ME,
    name,
    slug: name.toLowerCase(),
    color: "#d9480f",
    emoji: "fire",
    description: `${name} things`,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
  }
}

function makeAssignment(labelId: string, resourceId: string): LabelAssignment {
  return {
    labelId,
    resourceType: "stream",
    resourceId,
    actorType: "user",
    userId: ME,
    workspaceId: WS,
    assignedAt: T0,
  }
}

function makeThreadSummary(reply: string): ThreadSummary {
  return {
    lastReplyAt: T1,
    participants: [{ id: PEER, type: "user" }],
    latestReply: { messageId: `msg_${reply}`, actorId: PEER, actorType: "user", contentMarkdown: reply },
    archivedAt: null,
  }
}

function makeMessageEvent(id: string, sequence: string, text: string): StreamEvent {
  return {
    id,
    streamId: STREAM_ID,
    sequence,
    broadcastSequence: sequence,
    eventType: "message_created",
    payload: {
      messageId: id.replace("event_", "msg_"),
      contentMarkdown: text,
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    },
    actorId: PEER,
    actorType: "user",
    createdAt: T0,
  }
}

const ME_USER = makeUser(ME, "Ada Lovelace", { role: "owner", workosUserId: ME_WORKOS })
const GENERAL = makeStreamWithPreview("stream_general")
const DESIGN = makeStreamWithPreview("stream_design")
const DM = makeStreamWithPreview("stream_dm", { type: "dm", visibility: "private", displayName: "Grace Hopper" })
const RETIRED = makeStream("stream_retired", { archivedAt: T0 })
const SCRIBE = makeBot("bot_scribe", "Scribe")
const URGENT = makeLabel("label_urgent", "Urgent")
const MENTION_ROW = {
  id: "activity_mention",
  workspaceId: WS,
  userId: ME,
  activityType: "mention",
  streamId: GENERAL.id,
  messageId: "msg_general_9",
  actorId: PEER,
  actorType: "user",
  context: { preview: "ping @ada" },
  readAt: null,
  createdAt: T0,
  isSelf: false,
  emoji: null,
}

const WORKSPACE_FIXTURE: Required<WorkspaceBootstrap> = {
  workspace: {
    id: WS,
    name: "Contract Labs",
    slug: "contract-labs",
    region: "eu-north-1",
    tier: "full",
    createdBy: ME,
    iconKey: `avatars/${WS}/workspace/1`,
    createdAt: T0,
    updatedAt: T0,
  },
  users: [ME_USER, makeUser(PEER, "Grace Hopper")],
  streams: [GENERAL, DESIGN, DM],
  streamMemberships: [
    { streamId: GENERAL.id, memberId: ME, notificationLevel: null, joinedAt: T0 },
    { streamId: DESIGN.id, memberId: ME, notificationLevel: "muted", joinedAt: T0 },
    { streamId: DM.id, memberId: ME, notificationLevel: "everything", joinedAt: T0 },
  ],
  streamReadState: {
    [GENERAL.id]: { lastReadEventId: "event_general_8", lastReadSequence: "80", lastReadAt: T0 },
    [DM.id]: { lastReadEventId: null, lastReadSequence: null, lastReadAt: T0 },
  },
  inboxHeldStreamIds: [DM.id],
  inboxArrivedAt: { [GENERAL.id]: T0 },
  onboardingStreamId: "stream_ariadne_intro",
  dmPeers: [{ userId: PEER, streamId: DM.id }],
  personas: [
    {
      id: "persona_ariadne",
      workspaceId: WS,
      slug: "ariadne",
      name: "Ariadne",
      description: "The built-in companion",
      avatarEmoji: "thread",
      avatarUrl: null,
      systemPrompt: "Be useful.",
      model: "openrouter:anthropic/claude-sonnet-4.5",
      temperature: 0.4,
      maxTokens: 2048,
      enabledTools: ["web_search"],
      managedBy: "system",
      ownerUserId: null,
      status: "active",
      createdAt: T0,
      updatedAt: T0,
    },
  ],
  bots: [SCRIBE],
  actorCopies: [
    {
      id: "persona_host_scribe",
      workspaceId: WS,
      originWorkspaceId: "ws_globex",
      name: "Host Scribe",
      avatarEmoji: "memo",
    },
  ],
  otherWorkspaces: [{ id: "ws_globex", name: "Globex", iconKey: null }],
  emojis: [
    {
      shortcode: "party_parrot",
      emoji: ":party_parrot:",
      type: "custom",
      group: "custom",
      order: 0,
      aliases: ["party_parrot"],
      keywords: ["celebrate"],
      id: "emoji_parrot",
      imageUrl: `emoji/${WS}/parrot.png`,
      createdBy: ME,
      createdAt: T0,
    },
  ],
  emojiWeights: { thumbsup: 7, party_parrot: 3 },
  commands: [{ name: "summarize", description: "Summarize the stream", kind: "server", scope: "workspace" }],
  unreadCounts: { [GENERAL.id]: 2, [DESIGN.id]: 1, [STREAM_ID]: 5 },
  // The stream bootstrap answers later for STREAM_ID, so these stale entries must lose to it.
  messageCounts: { [GENERAL.id]: 10, [DESIGN.id]: 4, [DM.id]: 6, [STREAM_ID]: 25 },
  readMessageIds: { [DESIGN.id]: ["msg_design_4"] },
  mentionCounts: { [GENERAL.id]: 1 },
  activityCounts: { [GENERAL.id]: 1, [DESIGN.id]: 1 },
  unreadActivityCount: 2,
  unreadActivities: [
    MENTION_ROW,
    {
      ...MENTION_ROW,
      id: "activity_reaction",
      activityType: "reaction",
      streamId: DESIGN.id,
      messageId: "msg_design_3",
      emoji: "tada",
    },
  ],
  mutedStreamIds: [DESIGN.id],
  userPreferences: {
    ...DEFAULT_USER_PREFERENCES,
    workspaceId: WS,
    userId: ME,
    theme: "dark",
    createdAt: T0,
    updatedAt: T0,
  },
  sidebarConfig: ALL_SIDEBAR_CONFIG,
  boardViews: [
    {
      id: "view_mine",
      name: "Mine",
      baseLens: "all",
      scopeStreamIds: [GENERAL.id],
      scopeStreamTypes: ["channel"],
      scopeLabelIds: [URGENT.id],
      excludeStreamIds: [],
      excludeStreamTypes: [],
      excludeLabelIds: [],
      sortOrder: 1,
    },
  ],
  labels: [URGENT],
  labelAssignments: [makeAssignment(URGENT.id, GENERAL.id)],
  invitations: [
    {
      id: "invite_1",
      workspaceId: WS,
      kind: "email",
      email: "linus@example.com",
      role: "member",
      invitedBy: ME,
      status: "pending",
      note: null,
      createdAt: T0,
      expiresAt: T1,
      acceptedAt: null,
      maxUses: null,
      useCount: 0,
    },
  ],
  viewerPermissions: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE, WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
  workspaceSettings: { ...DEFAULT_WORKSPACE_SETTINGS, workspaceId: WS, createdAt: T0, updatedAt: T0 },
  featureFlags: { workspace: { batchedLiveWrites: "on" }, user: { jumboEmoji: "off" } },
  analytics: { posthogToken: "phc_contract", posthogHost: "https://eu.posthog.example" },
  viewerIsPlatformAdmin: true,
  configuredToolCategories: ["web", "workspace", "github"],
  syncHead: "4242",
  activeAgentSessions: [
    {
      sessionId: "session_1",
      streamId: GENERAL.id,
      rootStreamId: GENERAL.id,
      personaName: "Ariadne",
      startedAt: T0,
    },
  ],
  archivedStreams: [RETIRED],
  activeCalls: [{ callId: "call_1", streamId: DM.id, rootStreamId: DM.id, mode: "audio_only", participantCount: 2 }],
}

const ROADMAP_MEMBERSHIP: StreamMember = {
  streamId: STREAM_ID,
  memberId: ME,
  notificationLevel: "mentions",
  joinedAt: T0,
}
const ROADMAP_MESSAGE = makeMessageEvent("event_roadmap_1", "1", "Ship the contract test")
const ROADMAP_SLOT: Slot = { type: "sharedMessage", state: "missing", messageId: "msg_elsewhere" }

const STREAM_FIXTURE: Required<StreamBootstrap> = {
  stream: makeStream(STREAM_ID, { displayName: "Roadmap", memoryMode: "auto", messageCount: 20 }),
  events: [ROADMAP_MESSAGE, makeMessageEvent("event_roadmap_2", "2", "Agreed")],
  members: [ROADMAP_MEMBERSHIP],
  botMemberIds: [SCRIBE.id],
  connectedWorkspaces: [{ id: "ws_globex", name: "Globex", iconKey: null }],
  archivedAncestor: null,
  botRuntimePresence: {
    [SCRIBE.id]: {
      botId: SCRIBE.id,
      runtimeKind: "pi",
      instanceId: "instance_1",
      displayName: "Scribe on laptop",
      status: "available",
      acceptingInvocations: true,
      statusText: null,
      lastSeenAt: T0,
    },
  },
  commands: [{ name: "stop", description: "Stop the runtime", kind: "bot-runtime", scope: "stream" }],
  membership: ROADMAP_MEMBERSHIP,
  readState: { lastReadEventId: "event_roadmap_1", lastReadSequence: "1", lastReadAt: T0 },
  latestSequence: "2",
  snapshotAt: T0,
  hasOlderEvents: false,
  syncMode: "replace",
  threadStates: [
    {
      anchorId: "msg_roadmap_1",
      threadId: "stream_roadmap_thread",
      replyCount: 2,
      threadSummary: makeThreadSummary("first reply"),
    },
  ],
  unreadCount: 3,
  messageCount: 20,
  mentionCount: 1,
  activityCount: 2,
  slots: { "shared:msg_elsewhere": ROADMAP_SLOT },
  sharedMessages: { msg_elsewhere: ROADMAP_SLOT },
  contextBag: { bag: { id: "bag_roadmap", intent: "aside" }, refs: [] },
  allowedToolCategories: ["web"],
  configuredToolCategories: ["web", "workspace"],
  activeCall: {
    callId: "call_2",
    mode: "video",
    participantCount: 1,
    participantUserIds: [PEER],
    selfLiveParticipant: false,
  },
}

const CACHE_COLUMNS = ["_cachedAt"]
const STREAM_CACHE_COLUMNS = ["_cachedAt", "notificationLevel", "contextBag", "connectedWorkspaceIds"]
const THREAD_FIELDS = ["threadId", "replyCount", "threadSummary"]

function omit(row: object, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
}

function omitRow(
  row: object | undefined,
  keys: readonly string[] = CACHE_COLUMNS
): Record<string, unknown> | undefined {
  return row && omit(row, keys)
}

function sortById<T extends { id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.id.localeCompare(b.id))
}

function sortByStreamId<T extends { streamId: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.streamId.localeCompare(b.streamId))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function payloadOf(payload: unknown): Record<string, unknown> {
  return isRecord(payload) ? payload : {}
}

function withoutStream<V>(record: Record<string, V> | undefined): Record<string, V> {
  return Object.fromEntries(Object.entries(record ?? {}).filter(([streamId]) => streamId !== STREAM_ID))
}

function typedEntries<K extends string, V>(record: Record<K, V>): Array<[K, V]> {
  return Object.entries(record) as Array<[K, V]>
}

async function unreadRow(database: ThreaDatabase) {
  const row = await database.unreadState.get(WS)
  if (!row) throw new Error("unreadState row missing")
  return row
}

async function metadataRow(database: ThreaDatabase) {
  const row = await database.workspaceMetadata.get(WS)
  if (!row) throw new Error("workspaceMetadata row missing")
  return row
}

type UnreadField = keyof Awaited<ReturnType<typeof unreadRow>> & keyof WorkspaceBootstrap
type MetadataField = keyof Awaited<ReturnType<typeof metadataRow>> & keyof WorkspaceBootstrap

function fromUnread(field: UnreadField): Reader {
  return async (database) => ({ stored: (await unreadRow(database))[field], expected: WORKSPACE_FIXTURE[field] })
}

function fromMetadata(field: MetadataField): Reader {
  return async (database) => ({ stored: (await metadataRow(database))[field], expected: WORKSPACE_FIXTURE[field] })
}

async function storedRows<T extends { id: string }>(rows: Promise<T[]>, keys: readonly string[] = CACHE_COLUMNS) {
  return sortById(await rows).map((row) => omit(row, keys))
}

async function workspaceStreamRows(database: ThreaDatabase, archived: boolean) {
  const rows = await database.streams.where("workspaceId").equals(WS).toArray()
  return sortById(rows)
    .filter((row) => row.id !== STREAM_ID && (row.archivedAt !== null) === archived)
    .map((row) => omit(row, STREAM_CACHE_COLUMNS))
}

async function roadmapRow(database: ThreaDatabase) {
  const row = await database.streams.get([WS, STREAM_ID])
  if (!row) throw new Error("roadmap stream row missing")
  return row
}

async function roadmapEvents(database: ThreaDatabase) {
  const rows = await database.events.filter((row) => row.workspaceId === WS && row.streamId === STREAM_ID).toArray()
  return rows.sort((a, b) => a._sequenceNum - b._sequenceNum)
}

const WORKSPACE_READERS: Record<PersistedField<typeof WORKSPACE_BOOTSTRAP_CONTRACT>, Reader> = {
  workspace: async (database) => ({
    stored: omitRow(await database.workspaces.get(WS)),
    expected: WORKSPACE_FIXTURE.workspace,
  }),
  users: async (database) => ({
    stored: await storedRows(database.workspaceUsers.where("workspaceId").equals(WS).toArray()),
    expected: sortById(WORKSPACE_FIXTURE.users),
  }),
  streams: async (database) => ({
    stored: await workspaceStreamRows(database, false),
    expected: sortById(WORKSPACE_FIXTURE.streams),
  }),
  streamMemberships: async (database) => ({
    stored: sortByStreamId(await database.streamMemberships.where("workspaceId").equals(WS).toArray())
      .filter((row) => row.streamId !== STREAM_ID)
      .map((row) => omit(row, ["id", "workspaceId", "_cachedAt"])),
    expected: sortByStreamId(WORKSPACE_FIXTURE.streamMemberships),
  }),
  streamReadState: async (database) => ({
    stored: withoutStream(
      Object.fromEntries(
        (await database.streamReadState.where("workspaceId").equals(WS).toArray()).map((row) => [
          row.streamId,
          omit(row, ["id", "workspaceId", "streamId", "_cachedAt"]),
        ])
      )
    ),
    expected: WORKSPACE_FIXTURE.streamReadState,
  }),
  inboxHeldStreamIds: fromUnread("inboxHeldStreamIds"),
  inboxArrivedAt: fromUnread("inboxArrivedAt"),
  unreadCounts: async (database) => ({
    stored: withoutStream((await unreadRow(database)).unreadCounts),
    expected: withoutStream(WORKSPACE_FIXTURE.unreadCounts),
  }),
  messageCounts: async (database) => ({
    stored: withoutStream((await unreadRow(database)).latestOrdinals),
    expected: withoutStream(WORKSPACE_FIXTURE.messageCounts),
  }),
  readMessageIds: fromUnread("readMessageIds"),
  mentionCounts: fromUnread("mentionCounts"),
  activityCounts: fromUnread("activityCounts"),
  unreadActivityCount: fromUnread("unreadActivityCount"),
  unreadActivities: fromUnread("unreadActivities"),
  mutedStreamIds: fromUnread("mutedStreamIds"),
  onboardingStreamId: fromMetadata("onboardingStreamId"),
  dmPeers: async (database) => ({
    stored: sortByStreamId(await database.dmPeers.where("workspaceId").equals(WS).toArray()).map((row) =>
      omit(row, ["id", "workspaceId", "_cachedAt"])
    ),
    expected: WORKSPACE_FIXTURE.dmPeers,
  }),
  personas: async (database) => ({
    stored: await storedRows(database.personas.where("workspaceId").equals(WS).toArray()),
    expected: sortById(WORKSPACE_FIXTURE.personas),
  }),
  bots: async (database) => ({
    stored: await storedRows(database.bots.where("workspaceId").equals(WS).toArray()),
    expected: sortById(WORKSPACE_FIXTURE.bots),
  }),
  actorCopies: async (database) => ({
    stored: await storedRows(database.actorCopies.where("workspaceId").equals(WS).toArray()),
    expected: sortById(WORKSPACE_FIXTURE.actorCopies),
  }),
  otherWorkspaces: fromMetadata("otherWorkspaces"),
  emojis: fromMetadata("emojis"),
  emojiWeights: fromMetadata("emojiWeights"),
  commands: fromMetadata("commands"),
  configuredToolCategories: fromMetadata("configuredToolCategories"),
  featureFlags: fromMetadata("featureFlags"),
  userPreferences: async (database) => ({
    stored: omitRow(await database.userPreferences.get(WS), ["id", "_cachedAt"]),
    expected: WORKSPACE_FIXTURE.userPreferences,
  }),
  sidebarConfig: async (database) => ({
    stored: (await database.sidebarConfigs.get(WS))?.config,
    expected: WORKSPACE_FIXTURE.sidebarConfig,
  }),
  labels: async (database) => ({
    stored: await storedRows(database.labels.where("workspaceId").equals(WS).toArray()),
    expected: sortById(WORKSPACE_FIXTURE.labels),
  }),
  labelAssignments: async (database) => ({
    stored: await storedRows(database.labelAssignments.where("workspaceId").equals(WS).toArray(), ["id", "_cachedAt"]),
    expected: WORKSPACE_FIXTURE.labelAssignments,
  }),
  archivedStreams: async (database) => ({
    stored: await workspaceStreamRows(database, true),
    expected: sortById(WORKSPACE_FIXTURE.archivedStreams),
  }),
}

const STREAM_READERS: Record<PersistedField<typeof STREAM_BOOTSTRAP_CONTRACT>, Reader> = {
  stream: async (database) => ({
    stored: omit(await roadmapRow(database), [...STREAM_CACHE_COLUMNS, "lastMessagePreview"]),
    expected: STREAM_FIXTURE.stream,
  }),
  events: async (database) => ({
    stored: (await roadmapEvents(database)).map((row) => ({
      ...omit(row, ["workspaceId", "_sequenceNum", "_cachedAt"]),
      payload: omit(payloadOf(row.payload), THREAD_FIELDS),
    })),
    expected: STREAM_FIXTURE.events,
  }),
  readState: async (database) => ({
    stored: omitRow(await database.streamReadState.get(`${WS}:${STREAM_ID}`), [
      "id",
      "workspaceId",
      "streamId",
      "_cachedAt",
    ]),
    expected: STREAM_FIXTURE.readState,
  }),
  threadStates: async (database) => ({
    stored: (await roadmapEvents(database)).flatMap((row) => {
      const payload = payloadOf(row.payload)
      if (payload.threadId === undefined) return []
      return [
        {
          anchorId: payload.messageId ?? row.id,
          threadId: payload.threadId,
          replyCount: payload.replyCount,
          threadSummary: payload.threadSummary,
        },
      ]
    }),
    expected: STREAM_FIXTURE.threadStates,
  }),
  unreadCount: async (database) => ({
    stored: (await unreadRow(database)).unreadCounts[STREAM_ID],
    expected: STREAM_FIXTURE.unreadCount,
  }),
  messageCount: async (database) => ({
    stored: (await unreadRow(database)).latestOrdinals?.[STREAM_ID],
    expected: STREAM_FIXTURE.messageCount,
  }),
  slots: async (database) => ({
    stored: Object.fromEntries(
      (await database.slots.where("[workspaceId+streamId]").equals([WS, STREAM_ID]).toArray()).map((row) => [
        row.slotKey,
        row.value,
      ])
    ),
    expected: STREAM_FIXTURE.slots,
  }),
  contextBag: async (database) => ({
    stored: (await roadmapRow(database)).contextBag,
    expected: STREAM_FIXTURE.contextBag,
  }),
  membership: async (database) => ({
    stored: (await roadmapRow(database)).notificationLevel,
    expected: ROADMAP_MEMBERSHIP.notificationLevel,
  }),
  connectedWorkspaces: async (database) => ({
    stored: (await roadmapRow(database)).connectedWorkspaceIds,
    expected: STREAM_FIXTURE.connectedWorkspaces.map((workspace) => workspace.id),
  }),
}

const NEW_USER = makeUser("usr_linus", "Linus Torvalds")
const NEW_BOT = makeBot("bot_herald", "Herald")
const NEW_LABEL = makeLabel("label_later", "Later")
const NEW_ASSIGNMENT = makeAssignment(URGENT.id, DM.id)
const NEW_EMOJI = {
  shortcode: "shipit",
  emoji: ":shipit:",
  type: "custom" as const,
  group: "custom",
  order: 1,
  aliases: ["shipit"],
  id: "emoji_shipit",
  imageUrl: `emoji/${WS}/shipit.png`,
  createdBy: ME,
  createdAt: T1,
}
const NEW_SLOT: Slot = { type: "sharedMessage", state: "deleted", messageId: "msg_gone", deletedAt: T1 }
const RENAMED_ARIADNE = { ...WORKSPACE_FIXTURE.personas[0], name: "Ariadne Prime" }
const DM_ACTIVITY = {
  workspaceId: WS,
  streamId: DM.id,
  authorId: PEER,
  sequence: "70",
  messageOrdinal: 7,
  lastMessagePreview: { authorId: PEER, authorType: "user", content: "New in the DM", createdAt: T1 },
}
const ROADMAP_ACTIVITY = {
  workspaceId: WS,
  streamId: STREAM_ID,
  authorId: PEER,
  sequence: "3",
  messageOrdinal: 21,
  lastMessagePreview: { authorId: PEER, authorType: "user", content: "New on the roadmap", createdAt: T1 },
}
const MENTION_CREATED = {
  workspaceId: WS,
  targetUserId: ME,
  activity: {
    id: "activity_dm_mention",
    activityType: "mention",
    streamId: DM.id,
    messageId: "msg_dm_7",
    actorId: PEER,
    actorType: "user",
    context: { preview: "ping again" },
    createdAt: T1,
    isSelf: false,
    emoji: null,
  },
} satisfies ActivityCreatedPayload
const MENTION_HELD = {
  ...MENTION_CREATED.activity,
  workspaceId: WS,
  userId: ME,
  readAt: null,
}
const GENERAL_MUTED = {
  workspaceId: WS,
  authorId: ME,
  streamId: GENERAL.id,
  notificationLevel: "muted",
}

const WORKSPACE_LIVE_CASES: LiveCases<typeof WORKSPACE_BOOTSTRAP_CONTRACT> = {
  workspace: {
    event: "workspace:name_updated",
    payload: { workspaceId: WS, name: "Contract Labs Renamed" } satisfies WorkspaceNameUpdatedPayload,
    expected: { ...WORKSPACE_FIXTURE.workspace, name: "Contract Labs Renamed" },
  },
  users: {
    event: "workspace_user:added",
    payload: { workspaceId: WS, user: NEW_USER },
    expected: sortById([...WORKSPACE_FIXTURE.users, NEW_USER]),
  },
  streams: {
    event: "stream:updated",
    payload: { workspaceId: WS, streamId: GENERAL.id, stream: { ...makeStream(GENERAL.id), description: "Revised" } },
    expected: sortById([
      ...WORKSPACE_FIXTURE.streams.filter((s) => s.id !== GENERAL.id),
      { ...GENERAL, description: "Revised" },
    ]),
  },
  streamMemberships: {
    event: "stream:notification_level_updated",
    payload: GENERAL_MUTED,
    expected: sortByStreamId(
      WORKSPACE_FIXTURE.streamMemberships.map((m) =>
        m.streamId === GENERAL.id ? { ...m, notificationLevel: "muted" } : m
      )
    ),
  },
  streamReadState: {
    event: "stream:read",
    payload: {
      workspaceId: WS,
      authorId: ME,
      streamId: GENERAL.id,
      lastReadEventId: "event_general_9",
      lastReadSequence: "90",
      lastReadOrdinal: 9,
    },
    expected: {
      ...WORKSPACE_FIXTURE.streamReadState,
      [GENERAL.id]: { lastReadEventId: "event_general_9", lastReadSequence: "90", lastReadAt: expect.any(String) },
    },
  },
  inboxHeldStreamIds: {
    event: "stream:inbox_updated",
    payload: { workspaceId: WS, authorId: ME, streamIds: [GENERAL.id], held: true },
    expected: [DM.id, GENERAL.id],
  },
  inboxArrivedAt: {
    event: "stream:activity",
    payload: DM_ACTIVITY,
    expected: { ...WORKSPACE_FIXTURE.inboxArrivedAt, [DM.id]: T1 },
  },
  unreadCounts: {
    event: "stream:activity",
    payload: DM_ACTIVITY,
    expected: { ...withoutStream(WORKSPACE_FIXTURE.unreadCounts), [DM.id]: 1 },
  },
  messageCounts: {
    event: "stream:activity",
    payload: DM_ACTIVITY,
    expected: { ...withoutStream(WORKSPACE_FIXTURE.messageCounts), [DM.id]: 7 },
  },
  readMessageIds: {
    event: "stream:read_messages",
    payload: {
      workspaceId: WS,
      authorId: ME,
      streamId: GENERAL.id,
      readMessageIds: ["msg_general_10"],
      lastReadEventId: "event_general_8",
      lastReadSequence: "80",
      lastReadOrdinal: 8,
    },
    expected: { ...WORKSPACE_FIXTURE.readMessageIds, [GENERAL.id]: ["msg_general_10"] },
  },
  mentionCounts: {
    event: "activity:created",
    payload: MENTION_CREATED,
    expected: { ...WORKSPACE_FIXTURE.mentionCounts, [DM.id]: 1 },
  },
  activityCounts: {
    event: "activity:created",
    payload: MENTION_CREATED,
    expected: { ...WORKSPACE_FIXTURE.activityCounts, [DM.id]: 1 },
  },
  unreadActivityCount: {
    event: "activity:created",
    payload: MENTION_CREATED,
    expected: WORKSPACE_FIXTURE.unreadActivityCount + 1,
  },
  unreadActivities: {
    event: "activity:created",
    payload: MENTION_CREATED,
    expected: [...WORKSPACE_FIXTURE.unreadActivities, MENTION_HELD],
  },
  mutedStreamIds: {
    event: "stream:notification_level_updated",
    payload: GENERAL_MUTED,
    expected: [DESIGN.id, GENERAL.id],
  },
  onboardingStreamId: {
    event: "stream:created",
    payload: {
      workspaceId: WS,
      streamId: "stream_meet_ariadne",
      stream: makeStream("stream_meet_ariadne", { type: "scratchpad", visibility: "private" }),
      onboarding: true,
    },
    expected: "stream_meet_ariadne",
  },
  dmPeers: {
    event: "stream:created",
    payload: {
      workspaceId: WS,
      streamId: "stream_dm_linus",
      stream: makeStream("stream_dm_linus", { type: "dm", visibility: "private", displayName: null }),
      dmUserIds: [ME, NEW_USER.id],
    },
    expected: [...WORKSPACE_FIXTURE.dmPeers, { userId: NEW_USER.id, streamId: "stream_dm_linus" }],
  },
  personas: {
    event: "agent_config:updated",
    payload: {
      workspaceId: WS,
      agentId: RENAMED_ARIADNE.id,
      persona: {
        id: RENAMED_ARIADNE.id,
        slug: RENAMED_ARIADNE.slug,
        name: RENAMED_ARIADNE.name,
        description: RENAMED_ARIADNE.description,
        avatarEmoji: RENAMED_ARIADNE.avatarEmoji,
        model: RENAMED_ARIADNE.model,
        kind: "builtin",
        ownerUserId: null,
        avatarUrl: null,
        isCustomized: true,
        status: "active",
      } satisfies PersonaListItem,
    },
    expected: [RENAMED_ARIADNE],
  },
  bots: {
    event: "bot:created",
    payload: { workspaceId: WS, bot: NEW_BOT },
    expected: sortById([...WORKSPACE_FIXTURE.bots, NEW_BOT]),
  },
  actorCopies: {
    event: "actor_copy:upserted",
    payload: { workspaceId: WS, actorCopy: { ...WORKSPACE_FIXTURE.actorCopies[0], name: "Host Scribe II" } },
    expected: [{ ...WORKSPACE_FIXTURE.actorCopies[0], name: "Host Scribe II" } satisfies ActorCopy],
  },
  otherWorkspaces: {
    event: "workspace:other_workspace_updated",
    payload: {
      workspaceId: WS,
      otherWorkspace: { id: "ws_globex", name: "Globex Corp", iconKey: null },
    } satisfies OtherWorkspaceUpdatedPayload,
    expected: [{ id: "ws_globex", name: "Globex Corp", iconKey: null }],
  },
  emojis: {
    event: "emoji:created",
    payload: { workspaceId: WS, emoji: NEW_EMOJI } satisfies EmojiCreatedPayload,
    expected: [...WORKSPACE_FIXTURE.emojis, NEW_EMOJI],
  },
  featureFlags: {
    event: "feature_flags:updated",
    payload: { workspaceId: WS, targetUserId: ME, overrides: { jumboEmoji: "on" } },
    expected: { workspace: WORKSPACE_FIXTURE.featureFlags.workspace, user: { jumboEmoji: "on" } },
  },
  userPreferences: {
    event: "user_preferences:updated",
    payload: { workspaceId: WS, authorId: ME, preferences: { ...WORKSPACE_FIXTURE.userPreferences, theme: "light" } },
    expected: { ...WORKSPACE_FIXTURE.userPreferences, theme: "light" },
  },
  sidebarConfig: {
    event: "sidebar_config:updated",
    payload: { workspaceId: WS, authorId: ME, sidebarConfig: SMART_SIDEBAR_CONFIG },
    expected: SMART_SIDEBAR_CONFIG,
  },
  labels: {
    event: "label:created",
    payload: { workspaceId: WS, targetUserId: ME, label: NEW_LABEL } satisfies LabelUpsertedPayload,
    expected: sortById([...WORKSPACE_FIXTURE.labels, NEW_LABEL]),
  },
  labelAssignments: {
    event: "label:assigned",
    payload: { workspaceId: WS, targetUserId: ME, assignment: NEW_ASSIGNMENT } satisfies LabelAssignedPayload,
    expected: [NEW_ASSIGNMENT, ...WORKSPACE_FIXTURE.labelAssignments],
  },
  archivedStreams: {
    event: "stream:archived",
    payload: { workspaceId: WS, streamId: DESIGN.id, stream: makeStream(DESIGN.id, { archivedAt: T1 }) },
    expected: sortById([{ ...DESIGN, archivedAt: T1 }, ...WORKSPACE_FIXTURE.archivedStreams]),
  },
}

const ROADMAP_REPLY = makeMessageEvent("event_roadmap_3", "3", "Merged")

const STREAM_LIVE_CASES: LiveCases<typeof STREAM_BOOTSTRAP_CONTRACT> = {
  stream: {
    event: "stream:updated",
    payload: { workspaceId: WS, streamId: STREAM_ID, stream: { ...STREAM_FIXTURE.stream, description: "Q1, revised" } },
    expected: { ...STREAM_FIXTURE.stream, description: "Q1, revised" },
  },
  events: {
    event: "message:created",
    payload: { workspaceId: WS, streamId: STREAM_ID, event: ROADMAP_REPLY },
    expected: [...STREAM_FIXTURE.events, ROADMAP_REPLY],
  },
  readState: {
    event: "stream:read",
    payload: {
      workspaceId: WS,
      authorId: ME,
      streamId: STREAM_ID,
      lastReadEventId: "event_roadmap_2",
      lastReadSequence: "2",
      lastReadOrdinal: 20,
    },
    expected: { lastReadEventId: "event_roadmap_2", lastReadSequence: "2", lastReadAt: expect.any(String) },
  },
  threadStates: {
    event: "thread:updated",
    payload: {
      workspaceId: WS,
      streamId: STREAM_ID,
      parentStreamId: STREAM_ID,
      anchorId: "msg_roadmap_1",
      threadId: "stream_roadmap_thread",
      replyCount: 3,
      threadSummary: makeThreadSummary("third reply"),
    } satisfies ThreadUpdatedPayload,
    expected: [
      {
        anchorId: "msg_roadmap_1",
        threadId: "stream_roadmap_thread",
        replyCount: 3,
        threadSummary: makeThreadSummary("third reply"),
      },
    ],
  },
  unreadCount: { event: "stream:activity", payload: ROADMAP_ACTIVITY, expected: 4 },
  messageCount: { event: "stream:activity", payload: ROADMAP_ACTIVITY, expected: 21 },
  slots: {
    event: "pointer:invalidated",
    payload: {
      workspaceId: WS,
      targetStreamId: STREAM_ID,
      sourceMessageId: "msg_gone",
      slots: { "shared:msg_gone": NEW_SLOT },
    },
    expected: { ...STREAM_FIXTURE.slots, "shared:msg_gone": NEW_SLOT },
  },
}

function createEventSource() {
  const listeners = new Map<string, Set<(payload: unknown) => unknown>>()
  const source: SyncEventSource = {
    on(event, listener) {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
    },
    off(event, listener) {
      listeners.get(event)?.delete(listener)
    },
  }
  return {
    source,
    registered: () => new Set([...listeners].filter(([, set]) => set.size > 0).map(([event]) => event)),
    emit: async (event: string, payload: unknown) => {
      await Promise.all(Array.from(listeners.get(event) ?? [], (listener) => listener(payload)))
    },
  }
}

const handlerRefs = {
  getCurrentStreamId: () => STREAM_ID,
  getCurrentUser: () => ({ id: ME_WORKOS }),
  subscribeStream: vi.fn(),
  refreshWorkspace: vi.fn(),
}

function bindHandlers(source: SyncEventSource, queryClient: QueryClient): () => void {
  const releaseWorkspace = registerWorkspaceSocketHandlers(source, WS, queryClient, handlerRefs)
  const releaseStream = registerStreamSocketHandlers(source, WS, STREAM_ID, queryClient)
  return () => {
    releaseStream()
    releaseWorkspace()
  }
}

async function applyCold(queryClient: QueryClient): Promise<void> {
  const fetchStartedAt = Date.now() - 1000
  const applied = await applyWorkspaceBootstrap(WS, structuredClone(WORKSPACE_FIXTURE), fetchStartedAt)
  queryClient.setQueryData(workspaceKeys.bootstrap(WS), applied.bootstrap)
  const streamBootstrap = structuredClone(STREAM_FIXTURE)
  await applyStreamBootstrap(WS, STREAM_ID, streamBootstrap, { fetchStartedAt, queryClient })
  queryClient.setQueryData(streamKeys.bootstrap(WS, STREAM_ID), streamBootstrap)
}

async function applyReconnect(): Promise<void> {
  await applyReconnectBootstrapBatch(
    WS,
    structuredClone(WORKSPACE_FIXTURE),
    new Map([[STREAM_ID, structuredClone(STREAM_FIXTURE)]]),
    new Set(),
    new Set(),
    Date.now() - 1000
  )
}

const APPLY_PATHS = { cold: applyCold, reconnect: applyReconnect }

type LiveCase = { event: string; payload: unknown; expected: unknown }

function withReaders<F extends string, L extends F>(
  readers: Record<F, Reader>,
  cases: Record<L, LiveCase>
): Array<[string, LiveCase, Reader]> {
  return typedEntries(cases).map(([field, liveCase]) => [field, liveCase, readers[field]])
}

const readersOf = (readers: Record<string, Reader>): Array<[string, Reader]> => typedEntries(readers)

const SURFACES = typedEntries({
  workspace: { readers: readersOf(WORKSPACE_READERS), live: withReaders(WORKSPACE_READERS, WORKSPACE_LIVE_CASES) },
  stream: { readers: readersOf(STREAM_READERS), live: withReaders(STREAM_READERS, STREAM_LIVE_CASES) },
})

function liveEventsOf(contract: Record<string, FieldContract<string, string>>): string[] {
  return Object.values(contract).flatMap((field) => [...(field.live ?? [])])
}

describe("bootstrap field contract", () => {
  let queryClient: QueryClient

  beforeEach(async () => {
    await Promise.all(db.tables.map((table) => table.clear()))
    resetWorkspaceStoreCache()
    resetRowConfirmations()
    queryClient = new QueryClient()
  })

  describe.each(typedEntries(APPLY_PATHS))("%s apply path", (_path, apply) => {
    beforeEach(() => apply(queryClient))

    describe.each(SURFACES)("%s bootstrap", (_surface, { readers }) => {
      it.each(readers)("should read back %s from IndexedDB when the bootstrap is applied", async (_field, read) => {
        const { stored, expected } = await read(db)
        expect(stored).toEqual(expected)
      })
    })
  })

  describe("live events", () => {
    beforeEach(() => applyCold(queryClient))

    it("should register a handler for every declared live event when the handlers bind", () => {
      const { source, registered } = createEventSource()
      const release = bindHandlers(source, queryClient)
      const bound = registered()
      release()

      const declared = new Set([
        ...liveEventsOf(WORKSPACE_BOOTSTRAP_CONTRACT),
        ...liveEventsOf(STREAM_BOOTSTRAP_CONTRACT),
      ])
      expect([...declared].filter((event) => !bound.has(event))).toEqual([])
    })

    it("should classify how every event the handlers bind heals after a reconnect", () => {
      const { source, registered } = createEventSource()
      const release = bindHandlers(source, queryClient)
      const bound = registered()
      release()

      const live = new Set([...liveEventsOf(WORKSPACE_BOOTSTRAP_CONTRACT), ...liveEventsOf(STREAM_BOOTSTRAP_CONTRACT)])
      const classified = Object.keys(BOUND_EVENT_HEALING)
      expect({
        unclassified: [...bound].filter((event) => !live.has(event) && !classified.includes(event)),
        unbound: classified.filter((event) => !bound.has(event)),
        alsoLive: classified.filter((event) => live.has(event)),
      }).toEqual({ unclassified: [], unbound: [], alsoLive: [] })
    })

    it("should refetch every query a collapsed catch-up is declared to heal", () => {
      const declared = Object.values(BOUND_EVENT_HEALING).flatMap((healing) =>
        "collapseRefetch" in healing ? [healing.collapseRefetch] : []
      )
      expect(replayHealedQueryKeys(WS)).toEqual(expect.arrayContaining(declared))
    })

    describe.each(SURFACES)("%s bootstrap", (_surface, { live }) => {
      it.each(live)("should write %s to IndexedDB when its live event arrives", async (_field, liveCase, read) => {
        const { source, emit } = createEventSource()
        const release = bindHandlers(source, queryClient)
        try {
          await emit(liveCase.event, liveCase.payload)
          await vi.waitFor(async () => expect((await read(db)).stored).toEqual(liveCase.expected))
        } finally {
          release()
        }
      })
    })
  })
})
