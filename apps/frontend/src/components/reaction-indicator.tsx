import { cn } from "@/lib/utils"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { WorkspaceEmoji } from "@/components/workspace-emoji"
import { useActors } from "@/hooks"
import type { UnreadReactionSignal } from "@/sync/unread-counters"

interface ReactionIndicatorProps {
  workspaceId: string
  reaction: UnreadReactionSignal
  className?: string
}

export function ReactionIndicator({ workspaceId, reaction, className }: ReactionIndicatorProps) {
  const { getActorName } = useActors(workspaceId)
  const actorName = getActorName(reaction.actorId, reaction.actorType)
  const label =
    reaction.count === 1 ? `${actorName} reacted` : `${reaction.count} new reactions, latest from ${actorName}`

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className={cn("flex flex-shrink-0 items-center text-xs leading-none cursor-default", className)}
        >
          <WorkspaceEmoji workspaceId={workspaceId} emoji={reaction.emoji} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="text-xs">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
