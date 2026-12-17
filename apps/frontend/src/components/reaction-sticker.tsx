import { cn } from "@/lib/utils"
import { WorkspaceEmoji } from "@/components/workspace-emoji"
import { useActors } from "@/hooks"
import type { UnreadReactionSignal } from "@/sync/unread-counters"

const STACK_LIMIT = 2
const GLYPH_PX = 16
const OVERLAP_PX = 6
const OVERHANG_PX = 4
const GAP_AFTER_NAME_PX = 2

interface ReactionStickerProps {
  workspaceId: string
  reaction: UnreadReactionSignal
  className?: string
}

export function ReactionSticker({ workspaceId, reaction, className }: ReactionStickerProps) {
  const { getActorName } = useActors(workspaceId)
  const actorName = getActorName(reaction.actorId, reaction.actorType)
  const label =
    reaction.count === 1 ? `${actorName} reacted` : `${reaction.count} new reactions, latest from ${actorName}`
  const newestLast = reaction.emojis.slice(0, STACK_LIMIT).reverse()
  const stackPx = GLYPH_PX + (newestLast.length - 1) * (GLYPH_PX - OVERLAP_PX)

  return (
    <span
      className={cn("relative self-stretch", className)}
      style={{ flex: "1 0 0px", maxWidth: stackPx - OVERHANG_PX + GAP_AFTER_NAME_PX }}
    >
      <span role="img" aria-label={label} className="absolute -right-1 -top-1 flex animate-in zoom-in-50 duration-300">
        {newestLast.map((emoji, index) => (
          <span
            key={emoji}
            className={cn(
              "flex h-4 w-4 items-center justify-center rounded-full bg-background text-[10px] leading-none ring-1 ring-border",
              index > 0 && "-ml-1.5"
            )}
          >
            <WorkspaceEmoji workspaceId={workspaceId} emoji={emoji} />
          </span>
        ))}
      </span>
    </span>
  )
}
