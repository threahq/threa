import { NOTIFICATION_CONFIG, type NotificationLevel, type StreamType } from "./constants"

export const NOTIFICATION_INHERIT_DEPTH = 2

const CARRIED_LEVEL: Record<NotificationLevel, NotificationLevel | null> = {
  everything: "activity",
  activity: null,
  mentions: null,
  muted: "muted",
}

export interface InheritedNotificationLevel<A> {
  level: NotificationLevel
  from: A | null
}

export function resolveInheritedNotificationLevel<A extends { level: NotificationLevel | null | undefined }>(
  streamType: StreamType,
  ancestors: readonly A[]
): InheritedNotificationLevel<A> {
  const { defaultLevel, allowedLevels } = NOTIFICATION_CONFIG[streamType]
  const decider = ancestors.find((ancestor) => ancestor.level)
  const carried = decider?.level ? CARRIED_LEVEL[decider.level] : null
  if (decider && carried && allowedLevels.includes(carried)) return { level: carried, from: decider }
  return { level: defaultLevel, from: null }
}
