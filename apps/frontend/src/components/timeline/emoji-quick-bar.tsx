import { SmilePlus } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { EmojiEntry } from "@threahq/types"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { reactedByMeClass } from "./reaction-styles"

interface EmojiQuickBarProps {
  activeEmojis: EmojiEntry[]
  othersEmojis?: EmojiEntry[]
  quickEmojis: EmojiEntry[]
  onReact: (shortcode: string) => void
  onOpenFullPicker: () => void
}

const btnClass = "flex items-center justify-center w-10 h-10 rounded-full transition-colors text-xl"
const iconClass = "h-5 w-5"

const MAX_ACTIVE_VISIBLE = 5

export function EmojiQuickBar({
  activeEmojis,
  othersEmojis = [],
  quickEmojis,
  onReact,
  onOpenFullPicker,
}: EmojiQuickBarProps) {
  const visibleMine = activeEmojis.slice(0, MAX_ACTIVE_VISIBLE)
  const remainingSlots = MAX_ACTIVE_VISIBLE - visibleMine.length
  const visibleOthers = othersEmojis.slice(0, remainingSlots)
  const overflowCount = activeEmojis.length + othersEmojis.length - visibleMine.length - visibleOthers.length

  const hasTopSection = activeEmojis.length > 0 || othersEmojis.length > 0

  const mineButtons = visibleMine.map((entry) => (
    <button
      key={entry.shortcode}
      type="button"
      className={cn(btnClass, reactedByMeClass, "active:bg-primary/20")}
      title={`:${entry.shortcode}:`}
      onClick={() => onReact(entry.shortcode)}
    >
      <EmojiGlyph entry={entry} />
    </button>
  ))

  const othersButtons = visibleOthers.map((entry) => (
    <button
      key={entry.shortcode}
      type="button"
      className={cn(btnClass, "ring-1 ring-inset ring-border hover:bg-muted active:bg-muted/80")}
      title={`:${entry.shortcode}:`}
      onClick={() => onReact(entry.shortcode)}
    >
      <EmojiGlyph entry={entry} />
    </button>
  ))

  const overflowButton = overflowCount > 0 && (
    <button
      type="button"
      className={cn(
        btnClass,
        reactedByMeClass,
        "active:bg-primary/20 text-xs font-semibold text-primary/80 tabular-nums"
      )}
      aria-label={`${overflowCount} more reactions`}
      onClick={onOpenFullPicker}
    >
      +{overflowCount}
    </button>
  )

  const quickButtons = quickEmojis.map((entry) => (
    <button
      key={entry.shortcode}
      type="button"
      className={cn(btnClass, "hover:bg-muted active:bg-muted/80")}
      title={`:${entry.shortcode}:`}
      onClick={() => onReact(entry.shortcode)}
    >
      <EmojiGlyph entry={entry} />
    </button>
  ))

  const moreButton = (
    <button
      type="button"
      className={cn(btnClass, "hover:bg-muted active:bg-muted/80 text-muted-foreground")}
      aria-label="More reactions"
      onClick={onOpenFullPicker}
    >
      <SmilePlus className={iconClass} />
    </button>
  )

  if (hasTopSection) {
    return (
      <div className="flex flex-col gap-1 w-full">
        <div className="flex flex-wrap items-center gap-1.5">
          {mineButtons}
          {othersButtons}
          {overflowButton}
        </div>
        <div className="h-px bg-border/60 mx-0.5" />
        <div className="flex flex-wrap items-center gap-1.5">
          {quickButtons}
          {moreButton}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {quickButtons}
      {moreButton}
    </div>
  )
}
