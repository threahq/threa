import {
  ActivityTypes,
  DEFAULT_PUSH_ACTIONS,
  DEFAULT_PUSH_QUICK_REACTION,
  DEFAULT_PUSH_REMINDER_MINUTES,
  PUSH_ACTIONS_MAX,
  PushActions,
  isMentionActivityType,
  type PushAction,
} from "@threahq/types"
import { readablePanelParam } from "./panel-tabs"
import { workspaceScopedKey } from "./workspace-scoped-key"

export interface NotificationMessage {
  authorName?: string
  contentPreview?: string
  emoji?: string
}

const MAX_MESSAGES = 5

const MAX_PREVIEW_CHARS = 80

export function appendMessage(existing: NotificationMessage[], incoming: NotificationMessage): NotificationMessage[] {
  const updated = [...existing, incoming]
  if (updated.length > MAX_MESSAGES) {
    return updated.slice(updated.length - MAX_MESSAGES)
  }
  return updated
}

function parseStreamRoute(url: string): { workspaceId: string; streamId: string } | null {
  let pathname: string
  try {
    pathname = new URL(url).pathname
  } catch {
    return null
  }
  const match = pathname.match(/^\/w\/([^/]+)\/s\/([^/]+)/)
  if (!match) return null
  return { workspaceId: match[1], streamId: match[2] }
}

export function isViewingStream(url: string, workspaceId: string | undefined, streamId: string | undefined): boolean {
  if (!workspaceId || !streamId) return false
  const route = parseStreamRoute(url)
  return route !== null && route.workspaceId === workspaceId && route.streamId === streamId
}

export function isStreamOnScreen(
  focusedUrls: readonly string[],
  visibleStreams: ReadonlySet<string>,
  workspaceId: string | undefined,
  streamId: string | undefined
): boolean {
  if (!workspaceId || !streamId || focusedUrls.length === 0) return false
  return (
    focusedUrls.some((url) => isViewingStream(url, workspaceId, streamId)) ||
    visibleStreams.has(workspaceScopedKey(workspaceId, streamId))
  )
}

export function resolveTag(workspaceId: string, streamId: string, activityType?: string): string {
  const scoped = workspaceScopedKey(workspaceId, streamId)
  if (isMentionActivityType(activityType)) {
    return `${scoped}:mention`
  }
  return scoped
}

export function resolveRewrapTag(workspaceId: string, streamId: string): string {
  return `rewrap:${workspaceScopedKey(workspaceId, streamId)}`
}

export function formatTitle(messages: NotificationMessage[], streamName?: string, activityType?: string): string {
  const count = messages.length
  const mentioned = isMentionActivityType(activityType)

  if (count === 1) {
    if (mentioned) {
      return streamName ? `Mentioned in ${streamName}` : "You were mentioned"
    }
    return streamName ?? "New message"
  }

  if (mentioned) {
    return streamName ? `${count} new mentions in ${streamName}` : `${count} new mentions`
  }
  return streamName ? `${count} new messages in ${streamName}` : `${count} new messages`
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen - 1) + "…"
}

function formatLine(msg: NotificationMessage): string {
  const preview = msg.contentPreview ? truncate(msg.contentPreview, MAX_PREVIEW_CHARS) : ""
  if (msg.emoji) {
    const who = msg.authorName ?? "Someone"
    return preview ? `${who} reacted ${msg.emoji} to "${preview}"` : `${who} reacted ${msg.emoji}`
  }
  if (msg.authorName) {
    return preview ? `${msg.authorName}: ${preview}` : msg.authorName
  }
  return preview || "New message"
}

export function formatBody(messages: NotificationMessage[]): string {
  return messages.map(formatLine).reverse().join("\n")
}

export interface NotificationActionButton {
  action: PushAction
  title: string
}

export interface NotificationActionPrefs {
  pushActions?: PushAction[]
  pushReminderMinutes?: number
  pushQuickReaction?: string
}

function actionTitle(action: PushAction, prefs: NotificationActionPrefs): string {
  switch (action) {
    case PushActions.MARK_READ:
      return "Mark read"
    case PushActions.REMIND:
      return `Remind me in ${formatReminderDelay(prefs.pushReminderMinutes ?? DEFAULT_PUSH_REMINDER_MINUTES)}`
    case PushActions.REACT:
      return prefs.pushQuickReaction ?? DEFAULT_PUSH_QUICK_REACTION
  }
}

export function formatReminderDelay(minutes: number): string {
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

export function resolvePushActionLimit(userAgent: string): number {
  return /\bAndroid\b/.test(userAgent) ? 0 : PUSH_ACTIONS_MAX
}

export function resolveActions(
  activityType: string | undefined,
  prefs: NotificationActionPrefs,
  limit: number = PUSH_ACTIONS_MAX
): NotificationActionButton[] {
  if (activityType === ActivityTypes.DOC_MENTION) return []
  const actions = (prefs.pushActions ?? DEFAULT_PUSH_ACTIONS).slice(0, limit)
  return actions
    .filter((action) => !(action === PushActions.REACT && activityType === ActivityTypes.REACTION))
    .map((action) => ({ action, title: actionTitle(action, prefs) }))
}

export function resolveClickedAction(
  rawAction: string | undefined,
  actions: ReadonlyArray<{ action: string }> | undefined,
  userAgent: string
): string {
  if (!rawAction) return ""
  if (resolvePushActionLimit(userAgent) === 0) return ""
  if (!actions) return rawAction
  return actions.some((candidate) => candidate.action === rawAction) ? rawAction : ""
}

export interface NotificationActionTarget extends NotificationActionPrefs {
  workspaceId?: string
  streamId?: string
  messageId?: string
  latestMessageId?: string
}

export function resolveLatestMessageId(
  previous: { latestMessageId?: string; messageId?: string } | undefined,
  incoming: { activityType?: string; messageId?: string }
): string | undefined {
  const current = previous?.latestMessageId ?? previous?.messageId
  if (incoming.activityType === ActivityTypes.REACTION) return current ?? incoming.messageId
  return incoming.messageId ?? current
}

export interface NotificationActionRequest {
  url: string
  body: Record<string, string>
}

export function planNotificationAction(
  action: string,
  data: NotificationActionTarget,
  now: number = Date.now()
): NotificationActionRequest | null {
  const messageId = data.latestMessageId ?? data.messageId
  if (!data.workspaceId || !messageId) return null
  switch (action) {
    case PushActions.MARK_READ:
      if (!data.streamId) return null
      return {
        url: `/api/workspaces/${data.workspaceId}/streams/${data.streamId}/read`,
        body: { lastMessageId: messageId },
      }
    case PushActions.REACT:
      return {
        url: `/api/workspaces/${data.workspaceId}/messages/${messageId}/reactions`,
        body: { emoji: data.pushQuickReaction ?? DEFAULT_PUSH_QUICK_REACTION },
      }
    case PushActions.REMIND: {
      const minutes = data.pushReminderMinutes ?? DEFAULT_PUSH_REMINDER_MINUTES
      return {
        url: `/api/workspaces/${data.workspaceId}/saved`,
        body: { messageId, remindAt: new Date(now + minutes * 60_000).toISOString() },
      }
    }
    default:
      return null
  }
}

export const NOTIFICATION_ACTION_FAILED_PARAM = "notify_failed"

export function withNotificationActionFailure(url: string, action: string, reason: string): string {
  const parsed = new URL(url, "https://threa.invalid")
  parsed.searchParams.set(NOTIFICATION_ACTION_FAILED_PARAM, `${action}:${reason}`)
  return readablePanelParam(parsed.pathname + parsed.search)
}

const ACTION_FAILURE_LABELS: Record<string, string> = {
  [PushActions.MARK_READ]: "mark as read",
  [PushActions.REMIND]: "set the reminder",
  [PushActions.REACT]: "react",
}

export function describeNotificationActionFailure(value: string): string | null {
  const separator = value.indexOf(":")
  if (separator === -1) return null
  const label = ACTION_FAILURE_LABELS[value.slice(0, separator)]
  const reason = value.slice(separator + 1)
  if (!label || !reason) return null
  return `Couldn't ${label} from the notification (${reason}).`
}

export function countNotifiedMessages(notificationData: Array<{ messages?: unknown[] } | undefined>): number {
  return notificationData.reduce((total, data) => total + (data?.messages?.length ?? 0), 0)
}
