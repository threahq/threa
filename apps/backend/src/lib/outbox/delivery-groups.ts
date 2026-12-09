import type { Server } from "socket.io"
import {
  StreamTypes,
  Visibilities,
  type AgentSessionCompletedPayload,
  type AgentSessionFailedPayload,
  WORKSPACE_PERMISSION_SCOPES,
  permissionsForRole,
  type WorkspacePermissionSlug,
  type WorkspaceRoleSlug,
} from "@threahq/types"
import {
  isStreamScopedEvent,
  isOutboxEventType,
  isOneOfOutboxEventType,
  isAuthorScopedEvent,
  isUserScopedEvent,
  isBotScopedEvent,
  type OutboxEvent,
  type OutboxEventType,
  type StreamCreatedOutboxPayload,
  type StreamDocMovedOutboxPayload,
  type StreamMemberAddedOutboxPayload,
  type ActivityCreatedOutboxPayload,
  type StreamDisplayNameUpdatedPayload,
  type StreamArchivedOutboxPayload,
  type StreamUnarchivedOutboxPayload,
  type AttachmentTranscodedOutboxPayload,
  type AttachmentThumbnailedOutboxPayload,
  type AttachmentAudioProcessedOutboxPayload,
  type AttachmentUploadStatusChangedOutboxPayload,
  type MessagesMovedOutboxPayload,
  type LabelUpsertedOutboxPayload,
  type LabelDeletedOutboxPayload,
  type LabelAssignedOutboxPayload,
  type LabelUnassignedOutboxPayload,
  type AgentConfigUpdatedOutboxPayload,
  type StreamCallStartedOutboxPayload,
  type StreamCallEndedOutboxPayload,
  type StreamMessageCountOutboxPayload,
  type StreamConnectionUpdatedOutboxPayload,
  type StreamUpdatedOutboxPayload,
  type BotCreatedOutboxPayload,
  type BotUpdatedOutboxPayload,
} from "./repository"
import type {
  ConversationCreatedOutboxPayload,
  ConversationUpdatedOutboxPayload,
  MemoCreatedOutboxPayload,
} from "@threahq/memory"

export const WORKSPACE_GROUP = "workspace"

export function streamGroup(streamId: string): string {
  return `stream:${streamId}`
}

export function docReadersGroup(docId: string): string {
  return `doc-readers:${docId}`
}

export function userGroup(userId: string): string {
  return `user:${userId}`
}

function agentSessionGroup(sessionId: string): string {
  return `agent_session:${sessionId}`
}

export function permissionGroup(slug: WorkspacePermissionSlug): string {
  return `permission:${slug}`
}

export const BROWSE_GROUP = permissionGroup(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)

function openAudienceGroups(visibility: string | undefined): string[] {
  if (visibility === Visibilities.GUEST_PUBLIC) return [WORKSPACE_GROUP]
  if (visibility === Visibilities.PUBLIC) return [BROWSE_GROUP]
  return []
}

function docReaderGroups(stream: { id: string; type: string }): string[] {
  return stream.type === StreamTypes.DOC ? [docReadersGroup(stream.id)] : []
}

const PERMISSION_SCOPED_EVENTS = {
  [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE]: [
    "invitation:sent",
    "invitation:accepted",
    "invitation:revoked",
    "invitation:link-created",
    "invitation:link-claimed",
  ],
  [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]: ["stream_connection:updated"],
  [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE]: [],
} as const satisfies Partial<Record<WorkspacePermissionSlug, readonly OutboxEventType[]>>

const DELIVERED_PERMISSION_SCOPES = Object.keys(PERMISSION_SCOPED_EVENTS) as WorkspacePermissionSlug[]

const PERMISSION_GROUP_BY_EVENT = new Map<string, string>(
  Object.entries(PERMISSION_SCOPED_EVENTS).flatMap(([scope, eventTypes]) =>
    eventTypes.map((eventType) => [eventType, permissionGroup(scope as WorkspacePermissionSlug)] as const)
  )
)

export function permissionGroupsForRole(role: WorkspaceRoleSlug): string[] {
  const held = permissionsForRole(role)
  return DELIVERED_PERMISSION_SCOPES.filter((slug) => held.includes(slug)).map(permissionGroup)
}

export function syncPermissionRooms(
  io: Server,
  workspaceId: string,
  userId: string,
  role: WorkspaceRoleSlug | null
): void {
  const { held, stale } = permissionRoomsFor(workspaceId, role)
  const sockets = io.in(groupToRoom(workspaceId, userGroup(userId)))
  if (stale.length > 0) sockets.socketsLeave(stale)
  if (held.length > 0) sockets.socketsJoin(held)
}

export function permissionRoomsFor(
  workspaceId: string,
  role: WorkspaceRoleSlug | null
): { held: string[]; stale: string[] } {
  const held = role ? permissionGroupsForRole(role) : []
  const toRoom = (group: string) => groupToRoom(workspaceId, group)
  return {
    held: held.map(toRoom),
    stale: DELIVERED_PERMISSION_SCOPES.map(permissionGroup)
      .filter((group) => !held.includes(group))
      .map(toRoom),
  }
}

export function groupToRoom(workspaceId: string, group: string): string {
  return group === WORKSPACE_GROUP ? `ws:${workspaceId}` : `ws:${workspaceId}:${group}`
}

export function emitToGroups(
  io: Server,
  event: Pick<OutboxEvent, "eventType" | "payload">,
  groups: string[],
  syncId?: bigint
): void {
  if (groups.length === 0) {
    return
  }
  const { workspaceId } = event.payload
  const rooms = groups.map((group) => groupToRoom(workspaceId, group))
  const payload = syncId ? { ...event.payload, syncId: syncId.toString() } : event.payload
  io.to(rooms).emit(event.eventType, payload)
}

export function workspaceUserOf(event: OutboxEvent): { workspaceId: string; userId: string } | null {
  if (isOneOfOutboxEventType(event, ["workspace_user:added", "workspace_user:updated"])) {
    return { workspaceId: event.payload.workspaceId, userId: event.payload.user.id }
  }
  if (isOutboxEventType(event, "workspace_user:removed")) {
    return { workspaceId: event.payload.workspaceId, userId: event.payload.removedUserId }
  }
  return null
}

export function resolveDeliveryGroups(event: OutboxEvent): string[] | null {
  if (isOneOfOutboxEventType(event, ["dynamic_naming:requested", "memo:shared_changed"])) return []
  if (isBotScopedEvent(event)) {
    return null
  }

  if (isOutboxEventType(event, "e2e:rewrap_nudge")) {
    return null
  }

  if (isOneOfOutboxEventType(event, ["github_route:register", "github_route:unregister"])) {
    return null
  }

  if (isOutboxEventType(event, "access:narrowed")) {
    return null
  }

  if (isUserScopedEvent(event)) {
    const { targetUserId } = event.payload as ActivityCreatedOutboxPayload
    return [userGroup(targetUserId)]
  }

  if (isAuthorScopedEvent(event)) {
    const { authorId } = event.payload as { authorId: string }
    return [userGroup(authorId)]
  }

  if (isOutboxEventType(event, "stream:created")) {
    const payload = event.payload as StreamCreatedOutboxPayload
    const sharesParentAudience =
      (payload.stream.parentAnchorId && payload.stream.type === StreamTypes.THREAD) ||
      (payload.stream.type === StreamTypes.DOC && payload.stream.parentStreamId)
    if (sharesParentAudience) {
      return [streamGroup(payload.stream.parentStreamId ?? payload.streamId)]
    }
    if (payload.stream.type === StreamTypes.DM && payload.dmUserIds?.length === 2) {
      return [...new Set(payload.dmUserIds)].map(userGroup)
    }
    return [...openAudienceGroups(payload.stream.visibility), userGroup(payload.stream.createdBy)]
  }

  if (isOutboxEventType(event, "stream:updated")) {
    const { streamId, stream } = event.payload as StreamUpdatedOutboxPayload
    const openToGuests = stream.visibility === Visibilities.GUEST_PUBLIC && !stream.rootStreamId
    return [openToGuests ? WORKSPACE_GROUP : BROWSE_GROUP, streamGroup(streamId), ...docReaderGroups(stream)]
  }

  if (isOutboxEventType(event, "stream:member_added")) {
    const { streamId, memberId } = event.payload as StreamMemberAddedOutboxPayload
    return [streamGroup(streamId), userGroup(memberId)]
  }

  if (isOneOfOutboxEventType(event, ["conversation:created", "conversation:updated"])) {
    const payload = event.payload as ConversationCreatedOutboxPayload | ConversationUpdatedOutboxPayload
    const groups = [streamGroup(payload.streamId)]
    if (payload.parentStreamId) {
      groups.push(streamGroup(payload.parentStreamId))
    }
    groups.push(...openAudienceGroups(payload.streamVisibility))
    return groups
  }

  if (isOutboxEventType(event, "conversation:message_assigned")) {
    const payload = event.payload as { streamId: string; parentStreamId?: string }
    const groups = [streamGroup(payload.streamId)]
    if (payload.parentStreamId) {
      groups.push(streamGroup(payload.parentStreamId))
    }
    return groups
  }

  if (isOutboxEventType(event, "messages:moved")) {
    const payload = event.payload as MessagesMovedOutboxPayload
    return [streamGroup(payload.sourceStreamId), streamGroup(payload.destinationStreamId)]
  }

  if (isOutboxEventType(event, "stream:display_name_updated")) {
    const payload = event.payload as StreamDisplayNameUpdatedPayload
    return [
      ...openAudienceGroups(payload.visibility),
      streamGroup(payload.streamId),
      ...docReaderGroups({ id: payload.streamId, type: payload.streamType }),
    ]
  }

  if (isOutboxEventType(event, "attachment:transcoded")) {
    const payload = event.payload as AttachmentTranscodedOutboxPayload
    return payload.streamId ? [streamGroup(payload.streamId)] : [WORKSPACE_GROUP]
  }

  if (isOutboxEventType(event, "attachment:thumbnailed")) {
    const payload = event.payload as AttachmentThumbnailedOutboxPayload
    return payload.streamId ? [streamGroup(payload.streamId)] : [WORKSPACE_GROUP]
  }

  if (isOutboxEventType(event, "attachment:audio_processed")) {
    const payload = event.payload as AttachmentAudioProcessedOutboxPayload
    return payload.streamId ? [streamGroup(payload.streamId)] : [WORKSPACE_GROUP]
  }

  if (isOutboxEventType(event, "attachment:upload_status_changed")) {
    const payload = event.payload as AttachmentUploadStatusChangedOutboxPayload
    return [streamGroup(payload.streamId)]
  }

  if (isOneOfOutboxEventType(event, ["label:created", "label:updated"])) {
    const payload = event.payload as LabelUpsertedOutboxPayload
    return [userGroup(payload.targetUserId)]
  }

  if (isOutboxEventType(event, "label:deleted")) {
    const payload = event.payload as LabelDeletedOutboxPayload
    return [userGroup(payload.targetUserId)]
  }

  if (isOneOfOutboxEventType(event, ["label:assigned", "label:unassigned"])) {
    const payload = event.payload as LabelAssignedOutboxPayload | LabelUnassignedOutboxPayload
    return [userGroup(payload.targetUserId)]
  }

  if (isOneOfOutboxEventType(event, ["stream:archived", "stream:unarchived"])) {
    const payload = event.payload as StreamArchivedOutboxPayload | StreamUnarchivedOutboxPayload
    const groups = [streamGroup(payload.streamId), ...docReaderGroups(payload.stream)]
    for (const threadId of payload.threadStreamIds ?? []) {
      if (threadId !== payload.streamId) groups.push(streamGroup(threadId))
    }
    return groups
  }

  if (isOneOfOutboxEventType(event, ["doc:updated", "link_favicon:ready"])) {
    const { streamId } = event.payload
    return [streamGroup(streamId), docReadersGroup(streamId)]
  }

  if (isOutboxEventType(event, "agent_config:updated")) {
    const payload = event.payload as AgentConfigUpdatedOutboxPayload
    if (payload.persona.ownerUserId) {
      return [userGroup(payload.persona.ownerUserId)]
    }
    return [WORKSPACE_GROUP]
  }

  if (isOneOfOutboxEventType(event, ["stream:call_started", "stream:call_ended"])) {
    const payload = event.payload as StreamCallStartedOutboxPayload | StreamCallEndedOutboxPayload
    return [
      streamGroup(payload.streamId),
      ...openAudienceGroups(payload.streamVisibility),
      ...payload.memberUserIds.map(userGroup),
    ]
  }

  if (isOutboxEventType(event, "stream:message_count")) {
    const { streamId, rootStreamId, streamVisibility } = event.payload as StreamMessageCountOutboxPayload
    const groups = [streamGroup(streamId)]
    if (rootStreamId && rootStreamId !== streamId) groups.push(streamGroup(rootStreamId))
    groups.push(...openAudienceGroups(streamVisibility))
    return groups
  }

  if (
    isOneOfOutboxEventType(event, [
      "agent_session:started",
      "agent_session:completed",
      "agent_session:failed",
      "agent_session:interrupted",
      "agent_session:deleted",
    ])
  ) {
    const { streamId, rootStreamId } = event.payload
    const groups =
      rootStreamId && rootStreamId !== streamId
        ? [streamGroup(streamId), streamGroup(rootStreamId)]
        : [streamGroup(streamId)]
    if (isOneOfOutboxEventType(event, ["agent_session:completed", "agent_session:failed"])) {
      const { sessionId } = event.payload.event.payload as AgentSessionCompletedPayload | AgentSessionFailedPayload
      groups.push(agentSessionGroup(sessionId))
    }
    return groups
  }

  if (isOutboxEventType(event, "memo:created")) {
    const payload = event.payload as MemoCreatedOutboxPayload
    if (payload.scopeUserId) return [userGroup(payload.scopeUserId)]
    return payload.streamId ? [streamGroup(payload.streamId)] : []
  }

  if (isOutboxEventType(event, "stream_connection:updated")) {
    const payload = event.payload as StreamConnectionUpdatedOutboxPayload
    if (payload.streamVisibility === Visibilities.PRIVATE) return payload.adminMemberUserIds.map(userGroup)
  }

  const person = workspaceUserOf(event)
  if (person) return [BROWSE_GROUP, userGroup(person.userId)]

  if (isOneOfOutboxEventType(event, ["bot:created", "bot:updated"])) {
    const { bot } = event.payload as BotCreatedOutboxPayload | BotUpdatedOutboxPayload
    return bot.type === "personal" ? [BROWSE_GROUP, userGroup(bot.ownerUserId)] : [WORKSPACE_GROUP]
  }

  if (
    isOneOfOutboxEventType(event, [
      "workspace_settings:updated",
      "feature_flags:workspace_updated",
      "workspace:name_updated",
      "workspace:icon_updated",
      "workspace:other_workspace_updated",
      "emoji:created",
      "emoji:deleted",
      "emoji:imported",
    ])
  ) {
    return [WORKSPACE_GROUP]
  }

  const permissionScopedGroup = PERMISSION_GROUP_BY_EVENT.get(event.eventType)
  if (permissionScopedGroup) {
    return [permissionScopedGroup]
  }

  if (isOutboxEventType(event, "stream:doc_moved")) {
    const { streamId, doc } = event.payload as StreamDocMovedOutboxPayload
    return [streamGroup(streamId), streamGroup(doc.id), docReadersGroup(doc.id)]
  }

  if (isStreamScopedEvent(event)) {
    const { streamId } = event.payload
    return [streamGroup(streamId)]
  }

  return [BROWSE_GROUP]
}
