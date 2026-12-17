import { cn } from "@/lib/utils"
import { WorkspaceEmoji } from "@/components/workspace-emoji"
import { useActors } from "@/hooks"
import type { UnreadReactionSignal } from "@/sync/unread-counters"

const STACK_LIMIT = 2
const GLYPH_PX = 16
const OVERLAP_PX = 6
const OVERHANG_PX = 4
const GAP_AFTER_NAME_PX = 2

type ReactionStickerProps = {
  workspaceId: string
  reaction: UnreadReactionSignal
} & ({ placement: "title"; compact?: never } | { placement: "icon"; compact: boolean })

export function ReactionSticker({ workspaceId, reaction, placement, compact = false }: ReactionStickerProps) {
  const { getActorName } = useActors(workspaceId)
  const actorName = getActorName(reaction.actorId, reaction.actorType)
  const label =
    reaction.count === 1 ? `${actorName} reacted` : `${reaction.count} new reactions, latest from ${actorName}`
  const newestLast = reaction.emojis.slice(0, compact ? 1 : STACK_LIMIT).reverse()

  const glyphs = (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "absolute flex animate-in zoom-in-50 duration-300",
        placement === "icon" ? "-bottom-1 -right-1" : "-right-1 -top-1"
      )}
    >
      {newestLast.map((emoji, index) => (
        <span
          key={emoji}
          className={cn(
            "flex items-center justify-center rounded-full bg-background leading-none ring-1 ring-border",
            compact ? "h-3.5 w-3.5 text-[9px]" : "h-4 w-4 text-[10px]",
            index > 0 && "-ml-1.5"
          )}
        >
          <WorkspaceEmoji workspaceId={workspaceId} emoji={emoji} />
        </span>
      ))}
    </span>
  )

  if (placement === "icon") return glyphs

  const stackPx = GLYPH_PX + (newestLast.length - 1) * (GLYPH_PX - OVERLAP_PX)
  return (
    <span
      className="relative -ml-1.5 self-stretch"
      style={{ flex: "1 0 0px", maxWidth: stackPx - OVERHANG_PX + GAP_AFTER_NAME_PX }}
    >
      {glyphs}
    </span>
  )
}
