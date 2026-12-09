// Generic outbox infrastructure — re-exported from @threahq/backend-common
export { OutboxDispatcher, type OutboxHandler } from "@threahq/backend-common"
export { OutboxRetentionWorker } from "@threahq/backend-common"

// Domain-specific outbox code
export { BroadcastHandler } from "./broadcast-handler"
export { resolveAudiences } from "./audiences"
export {
  resolveDeliveryGroups,
  emitToGroups,
  groupToRoom,
  WORKSPACE_GROUP,
  streamGroup,
  docReadersGroup,
  userGroup,
  permissionGroup,
  permissionGroupsForRole,
  permissionRoomsFor,
} from "./delivery-groups"
export {
  OutboxRepository,
  isOutboxEventType,
  isOneOfOutboxEventType,
  SYNC_LOG_EXCLUDED_EVENT_TYPES,
  type OutboxEventType,
  type OutboxEvent,
  type OutboxEventPayloadMap,
  type ReactionOutboxPayload,
  type StreamCreatedOutboxPayload,
  type StreamArchivedOutboxPayload,
  type StreamUnarchivedOutboxPayload,
  type AttachmentExtractionCompletedOutboxPayload,
  type StreamMemberAddedOutboxPayload,
  type StreamMemberJoinedOutboxPayload,
  type CommandDispatchedOutboxPayload,
  type BudgetAlertOutboxPayload,
  type InvitationAcceptedOutboxPayload,
  type ActivityCreatedOutboxPayload,
  type ActivityReadOutboxPayload,
  type SavedReminderFiredOutboxPayload,
  type E2eRewrapNudgeOutboxPayload,
  type LinkPreviewReadyOutboxPayload,
  type CallInvitationCreatedOutboxPayload,
  type CallInvitationSettledOutboxPayload,
  type StreamConnectionUpdatedOutboxPayload,
} from "./repository"
