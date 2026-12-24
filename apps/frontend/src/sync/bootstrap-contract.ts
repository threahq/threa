import type { Table } from "dexie"
import type { StreamBootstrap, WorkspaceBootstrap } from "@threahq/types"
import type { ThreaDatabase } from "@/db"
import type { CachedStreamBootstrap } from "./stream-sync"

export type LiveEvents = readonly [string, ...string[]]
type TableName = { [K in keyof ThreaDatabase]: ThreaDatabase[K] extends Table ? K : never }[keyof ThreaDatabase] &
  string
type IdbHome = `${TableName}${"" | ` ${string}` | `.${string}`}`
type Only<T> = T & { [V in Exclude<"idb" | "live" | "fixed" | "memoryOnly" | "knownGap", keyof T>]?: never }
export type FieldContract<K, KnownGap> =
  | Only<{ idb: IdbHome; live: LiveEvents }>
  | Only<{ idb: IdbHome; fixed: string }>
  | Only<{ memoryOnly: string }>
  | (K extends KnownGap ? Only<{ idb?: IdbHome; knownGap: string }> : never)

export type WorkspaceKnownGap =
  | "commands"
  | "configuredToolCategories"
  | "emojiWeights"
  | "viewerPermissions"
  | "workspaceSettings"
  | "boardViews"
  | "viewerIsPlatformAdmin"
  | "sessionOnlyBotIds"
export type StreamKnownGap =
  | "membership"
  | "connectedWorkspaces"
  | "members"
  | "botMemberIds"
  | "commands"
  | "allowedToolCategories"
  | "configuredToolCategories"

export const WORKSPACE_BOOTSTRAP_CONTRACT = {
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
  viewerPermissions: {
    idb: "workspaceMetadata.viewerPermissions",
    knownGap: "A role change doesn't update it until the next bootstrap.",
  },
  workspaceSettings: { knownGap: "Query cache only; offline it falls back to defaults." },
  boardViews: { knownGap: "Query cache only; the lens picker can't load offline." },
  viewerIsPlatformAdmin: { knownGap: "Query cache only; the backoffice link is hidden offline." },
  syncHead: { memoryOnly: "Protocol watermark that seeds the sync cursor." },
  activeAgentSessions: { memoryOnly: "Transient; re-seeded on every reconnect." },
  activeCalls: { memoryOnly: "Transient; re-seeded on every reconnect." },
  sessionStarters: { idb: "workspaceMetadata.sessionStarters", live: ["bot_runtime:session_starter"] },
  sessionOnlyBotIds: {
    idb: "workspaceMetadata.sessionOnlyBotIds",
    knownGap: "A bot's first runtime reaches it with the next bootstrap; until then the bot stays pickable.",
  },
  analytics: { memoryOnly: "Static region config; nothing is captured offline." },
  invitations: { memoryOnly: "Unused: the users tab fetches its own invitation list." },
} as const satisfies { [K in keyof WorkspaceBootstrap]-?: FieldContract<K, WorkspaceKnownGap> }

export const STREAM_BOOTSTRAP_CONTRACT = {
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

type StoredField<C> = { [K in keyof C]: C[K] extends { idb: string } ? K : never }[keyof C]
export type WorkspaceStoredField = StoredField<typeof WORKSPACE_BOOTSTRAP_CONTRACT>
export type StreamStoredField = StoredField<typeof STREAM_BOOTSTRAP_CONTRACT>

export type CacheReadableWorkspaceBootstrap<F extends WorkspaceStoredField = never> = Omit<
  WorkspaceBootstrap,
  Exclude<WorkspaceStoredField, F>
>
export type CacheReadableStreamBootstrap<F extends StreamStoredField = never> = Omit<
  CachedStreamBootstrap,
  Exclude<StreamStoredField, F>
>

export type WorkspaceBootstrapSelect<T> = (bootstrap: CacheReadableWorkspaceBootstrap) => T
export type StreamBootstrapSelect<T> = (bootstrap: CacheReadableStreamBootstrap) => T

const identity = <T>(value: T) => value

export function workspaceHydrationFallback<F extends WorkspaceStoredField>(
  fields: readonly F[]
): WorkspaceBootstrapSelect<CacheReadableWorkspaceBootstrap<F>>
export function workspaceHydrationFallback<F extends WorkspaceStoredField, T>(
  fields: readonly F[],
  select: (bootstrap: CacheReadableWorkspaceBootstrap<F>) => T
): WorkspaceBootstrapSelect<T>
export function workspaceHydrationFallback(
  _fields: readonly WorkspaceStoredField[],
  select: (bootstrap: WorkspaceBootstrap) => unknown = identity
) {
  return select
}

export function streamHydrationFallback<F extends StreamStoredField>(
  fields: readonly F[]
): StreamBootstrapSelect<CacheReadableStreamBootstrap<F>>
export function streamHydrationFallback<F extends StreamStoredField, T>(
  fields: readonly F[],
  select: (bootstrap: CacheReadableStreamBootstrap<F>) => T
): StreamBootstrapSelect<T>
export function streamHydrationFallback(
  _fields: readonly StreamStoredField[],
  select: (bootstrap: CachedStreamBootstrap) => unknown = identity
) {
  return select
}
