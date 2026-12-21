import { memo } from "react"
import type { AuthorType } from "@threahq/types"
import { Moon } from "@/components/icons"
import { Avatar, AvatarFallback, AvatarImage, type AvatarKind } from "@/components/ui/avatar"
import { PersonaAvatar } from "@/components/persona-avatar"
import { useActors } from "@/hooks"
import { useRerenderAt } from "@/hooks/use-rerender-at"
import { formatNotificationPauseLabel, formatStatusClearLabel } from "@/lib/status"
import { cn } from "@/lib/utils"
import { AvatarFallbackText, WorkspaceEmoji } from "@/components/workspace-emoji"

type ActorAvatarSize = "xs" | "sm" | "md" | "lg"

const SIZE_CLASSES: Record<ActorAvatarSize, string> = {
  xs: "h-5 w-5",
  sm: "h-7 w-7",
  md: "h-8 w-8",
  lg: "h-9 w-9",
}

export function avatarKindFor(actorType: string | null): AvatarKind {
  return actorType === null || actorType === "user" ? "person" : "agent"
}

const FALLBACK_TEXT_CLASSES: Record<ActorAvatarSize, string> = {
  xs: "text-[9px] font-medium",
  sm: "text-xs font-medium",
  md: "text-sm font-medium",
  lg: "text-base font-medium",
}

const STATUS_BADGE_CLASSES: Record<ActorAvatarSize, string> = {
  xs: "text-[9px] -right-0.5 -bottom-0.5",
  sm: "text-[11px] -right-0.5 -bottom-0.5",
  md: "text-xs -right-1 -bottom-1",
  lg: "text-sm -right-1 -bottom-1",
}

interface ActorAvatarProps {
  actorId: string | null
  actorType: AuthorType | null
  workspaceId: string
  size?: ActorAvatarSize
  className?: string
  alt?: string
  showStatus?: boolean
}

export const ActorAvatar = memo(function ActorAvatar({
  actorId,
  actorType,
  workspaceId,
  size = "md",
  className,
  alt = "",
  showStatus = true,
}: ActorAvatarProps) {
  const { getActorAvatar } = useActors(workspaceId)
  const info = getActorAvatar(actorId, actorType)
  useRerenderAt(info.status?.expiresAt)
  useRerenderAt(info.dnd?.until)

  if (actorType === "persona") {
    return (
      <PersonaAvatar
        slug={info.slug}
        avatarUrl={info.avatarUrl}
        fallback={info.fallback}
        size={size}
        className={className}
      />
    )
  }

  let fallbackTint = "bg-muted text-foreground"
  if (actorType === "bot") fallbackTint = "bg-emerald-500/10 text-emerald-600"
  else if (actorType === "system") fallbackTint = "bg-blue-500/10 text-blue-500"

  const statusEmoji = showStatus ? info.status?.emoji : null
  const showDnd = showStatus && !statusEmoji && Boolean(info.dnd)

  const avatar = (
    <Avatar kind={avatarKindFor(actorType)} className={cn(SIZE_CLASSES[size], "shrink-0", className)}>
      {info.avatarUrl && <AvatarImage src={info.avatarUrl} alt={alt} />}
      <AvatarFallback className={cn(fallbackTint, FALLBACK_TEXT_CLASSES[size])}>
        <AvatarFallbackText>{info.fallback}</AvatarFallbackText>
      </AvatarFallback>
    </Avatar>
  )

  if (!statusEmoji && !showDnd) return avatar
  const statusTitle = [info.status?.text, formatStatusClearLabel(info.status?.expiresAt ?? null)]
    .filter(Boolean)
    .join(", ")
  return (
    <span
      className="relative inline-flex shrink-0"
      title={statusTitle || (showDnd && info.dnd ? formatNotificationPauseLabel(info.dnd) : undefined)}
    >
      {avatar}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute flex items-center justify-center rounded-full bg-background leading-none",
          STATUS_BADGE_CLASSES[size]
        )}
      >
        {statusEmoji ? (
          <WorkspaceEmoji workspaceId={workspaceId} emoji={statusEmoji} />
        ) : (
          <Moon className="h-2.5 w-2.5 text-muted-foreground" />
        )}
      </span>
    </span>
  )
})
