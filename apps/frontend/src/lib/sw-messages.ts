export const SW_MSG_NOTIFICATION_CLICK = "NOTIFICATION_CLICK"

export const SW_MSG_SUBSCRIPTION_CHANGED = "PUSH_SUBSCRIPTION_CHANGED"

export const SW_MSG_PREFETCH_INBOX = "PREFETCH_INBOX"

export const SW_MSG_CLEAR_NOTIFICATIONS = "CLEAR_NOTIFICATIONS"

export interface ClearNotificationsMessage {
  type: typeof SW_MSG_CLEAR_NOTIFICATIONS
  workspaceId: string
  streamId: string
}

export function postClearNotifications(workspaceId: string, streamId: string): void {
  const message: ClearNotificationsMessage = { type: SW_MSG_CLEAR_NOTIFICATIONS, workspaceId, streamId }
  navigator.serviceWorker?.controller?.postMessage(message)
}

export const SW_MSG_IS_MESSAGE_READ = "IS_MESSAGE_READ"

export interface PushedMessage {
  workspaceId: string
  streamId: string
  messageId: string
  workosUserId: string
}

export interface IsMessageReadMessage {
  type: typeof SW_MSG_IS_MESSAGE_READ
  message: PushedMessage
}

export const SW_MSG_QUEUE_BOOTSTRAP_SYNC = "QUEUE_BOOTSTRAP_SYNC"

export const SW_MSG_SKIP_WAITING = "SKIP_WAITING"

export const SW_MSG_QUERY_STATUS = "QUERY_STATUS"

export const SW_MSG_STATUS_REPLY = "STATUS_REPLY"

export const SW_MSG_APPLY_UPDATE = "APPLY_UPDATE"

export const SW_MSG_QUERY_BUILD = "QUERY_BUILD"

export const SW_MSG_BUILD_REPLY = "BUILD_REPLY"

export const SW_MSG_RUN_GC = "RUN_GC"
export const SW_MSG_GC_REPLY = "GC_REPLY"

export const SHARE_TARGET_CACHE = "share-target"

export const NOTIFICATION_TARGET_CACHE = "notification-target"
