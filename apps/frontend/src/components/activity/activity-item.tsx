import { Link } from "react-router-dom"
import { AtSign, Bell } from "@/components/icons"
import { cn } from "@/lib/utils"
import { AvatarFallbackText, WorkspaceEmoji } from "@/components/workspace-emoji"
import { buildConversationPanelPath } from "@/lib/stream-links"
import { isActivityUnread } from "@/hooks/use-activity-sections"
import { URGENCY_COLORS } from "@/components/layout/sidebar/config"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { PersonaAvatar } from "@/components/persona-avatar"
import { ActivityContent } from "./activity-content"
import { isMentionActivityType, type Activity } from "@threahq/types"

export interface ActivityItemAvatar {
  fallback: string
  slug?: string
  avatarUrl?: string
}

export function activityUrgency(activity: Activity): keyof typeof URGENCY_COLORS {
  if (isMentionActivityType(activity.activityType)) return "mentions"
  if (activity.actorType === "persona") return "ai"
  if (activity.actorType === "bot") return "bot"
  return "activity"
}

interface ActivityItemProps {
  activity: Activity
  actorName: string
  actorAvatar: ActivityItemAvatar
  streamName: string
  workspaceId: string
  toEmoji?: (shortcode: string) => string | null
  onMarkAsRead: (activityId: string) => void
  wasReadThisVisit?: boolean
}

export function ActivityItem({
  activity,
  actorName,
  actorAvatar,
  streamName,
  workspaceId,
  toEmoji,
  onMarkAsRead,
  wasReadThisVisit = false,
}: ActivityItemProps) {
  const isSelf = activity.isSelf
  const isUnread = isActivityUnread(activity)
  const contentPreview = (activity.context.contentPreview as string) ?? ""
  const actorType = activity.actorType
  const isPersona = actorType === "persona"
  const isBot = actorType === "bot"
  const isSystem = actorType === "system"
  const isReminder = activity.activityType === "saved_reminder"
  const href = resolveActivityHref(workspaceId, activity)
  const urgency = activityUrgency(activity)
  const reactionEmoji = activity.activityType === "reaction" ? activity.emoji : null

  return (
    <Link
      to={href}
      onClick={() => {
        if (isUnread) onMarkAsRead(activity.id)
      }}
      className={cn(
        "group flex items-stretch rounded-control transition-colors",
        isUnread && "bg-muted/40 hover:bg-muted/70",
        !isUnread && !isSelf && "hover:bg-row-hover",
        isSelf && "opacity-75 hover:bg-row-hover hover:opacity-100"
      )}
    >
      <span
        aria-hidden
        className="w-1 shrink-0 rounded-l-control transition-colors"
        style={{
          backgroundColor: isUnread || wasReadThisVisit ? URGENCY_COLORS[urgency] : URGENCY_COLORS.quiet,
          opacity: !isUnread && wasReadThisVisit ? 0.3 : 1,
        }}
      />
      <div className="flex min-w-0 flex-1 items-start gap-3 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="relative shrink-0">
          {renderAvatar({ isReminder, isPersona, isSystem, isBot, actorAvatar, actorName })}
          {renderTypeGlyph(workspaceId, activity.activityType, reactionEmoji)}
        </div>
        <ActivityContent
          actorName={actorName}
          streamName={streamName}
          activityType={activity.activityType}
          contentPreview={contentPreview}
          toEmoji={toEmoji}
          createdAt={activity.createdAt}
          urgencyColor={URGENCY_COLORS[urgency]}
          isUnread={isUnread}
          wasReadThisVisit={wasReadThisVisit}
          isSelf={isSelf}
        />
      </div>
    </Link>
  )
}

function resolveActivityHref(workspaceId: string, activity: Activity): string {
  const conversationId = activity.context.conversationId
  if (typeof conversationId === "string" && conversationId) {
    return buildConversationPanelPath(workspaceId, conversationId, activity.messageId ?? undefined)
  }
  if (activity.streamId) return `/w/${workspaceId}/s/${activity.streamId}?m=${activity.messageId}`
  return `/w/${workspaceId}/saved`
}

function renderTypeGlyph(workspaceId: string, activityType: string, reactionEmoji: string | null | undefined) {
  const badge =
    "absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-background"
  if (activityType === "reaction") {
    if (!reactionEmoji) return null
    return (
      <span className={cn(badge, "bg-background text-[10px] leading-none")}>
        <WorkspaceEmoji workspaceId={workspaceId} emoji={reactionEmoji} />
      </span>
    )
  }
  if (isMentionActivityType(activityType)) {
    return (
      <span aria-hidden className={cn(badge, "text-white")} style={{ backgroundColor: URGENCY_COLORS.mentions }}>
        <AtSign className="h-2.5 w-2.5" strokeWidth={3} />
      </span>
    )
  }
  return null
}

function renderAvatar(params: {
  isReminder: boolean
  isPersona: boolean
  isSystem: boolean
  isBot: boolean
  actorAvatar: ActivityItemAvatar
  actorName: string
}) {
  const { isReminder, isPersona, isSystem, isBot, actorAvatar, actorName } = params
  if (isReminder) {
    return (
      <div className="h-8 w-8 shrink-0 text-muted-foreground flex items-center justify-center">
        <Bell className="h-4 w-4" />
      </div>
    )
  }
  if (isPersona) {
    return (
      <PersonaAvatar
        slug={actorAvatar.slug}
        avatarUrl={actorAvatar.avatarUrl}
        fallback={actorAvatar.fallback}
        size="md"
      />
    )
  }
  return (
    <Avatar kind={isSystem || isBot ? "agent" : "person"} className="h-8 w-8 shrink-0">
      {actorAvatar.avatarUrl && <AvatarImage src={actorAvatar.avatarUrl} alt={actorName} />}
      <AvatarFallback
        className={cn(
          "text-xs text-foreground",
          isSystem && "bg-blue-500/10 text-blue-500",
          isBot && "bg-emerald-500/10 text-emerald-600",
          !isSystem && !isBot && "bg-muted"
        )}
      >
        <AvatarFallbackText>{actorAvatar.fallback}</AvatarFallbackText>
      </AvatarFallback>
    </Avatar>
  )
}
