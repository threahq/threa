import { ArrowDown, ArrowUp, X } from "@/components/icons"
import { RollingNumber } from "@/components/rolling-number"
import { useCoarsePointer } from "@/hooks/use-pointer"
import { cn } from "@/lib/utils"

const PILL_SKIN =
  "pointer-events-auto rounded-control border border-border bg-background text-[13px] font-medium text-foreground shadow-xs"
const FOCUS_RING = "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
const SOLO_PILL = cn(PILL_SKIN, FOCUS_RING, "flex items-center transition-colors hover:bg-muted")
const LABEL_PILL = cn(
  SOLO_PILL,
  "gap-[7px] h-8 px-[11px] [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:px-3.5"
)
const INSET_SEGMENT = cn(FOCUS_RING, "my-[3px] flex h-6 items-center rounded-inline transition-colors hover:bg-muted")

const ARROW_ICON = { size: 10, viewBox: "4 4 16 16", strokeWidth: 2.2 } as const
const X_ICON = { size: 9, viewBox: "5 5 14 14", strokeWidth: 2.2 } as const

interface UnreadJumpControlProps {
  unreadCount: number
  word?: string
  onJump: () => void
  onDismiss: () => void
  dismissLabel: string
}

export function UnreadJumpControl({
  unreadCount,
  word = "unread",
  onJump,
  onDismiss,
  dismissLabel,
}: UnreadJumpControlProps) {
  const coarse = useCoarsePointer()
  const label = (
    <>
      <ArrowUp {...ARROW_ICON} />
      <span>
        <RollingNumber value={unreadCount} /> {word}
      </span>
    </>
  )
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-14 z-10 flex -translate-x-1/2 items-center gap-1.5"
      data-layout={coarse ? "split" : "joined"}
    >
      {coarse ? (
        <>
          <button type="button" className={LABEL_PILL} onClick={onJump}>
            {label}
          </button>
          <button
            type="button"
            className={cn(SOLO_PILL, "h-10 w-10 justify-center text-muted-foreground hover:text-foreground")}
            onClick={onDismiss}
            aria-label={dismissLabel}
          >
            <X {...X_ICON} />
          </button>
        </>
      ) : (
        <div className={cn(PILL_SKIN, "flex h-8 items-center")}>
          <button type="button" className={cn(INSET_SEGMENT, "ml-[3px] gap-[7px] pl-2 pr-1.5")} onClick={onJump}>
            {label}
          </button>
          <button
            type="button"
            className={cn(INSET_SEGMENT, "mr-[3px] px-2 text-muted-foreground hover:text-foreground")}
            onClick={onDismiss}
            aria-label={dismissLabel}
          >
            <X {...X_ICON} />
          </button>
        </div>
      )}
    </div>
  )
}

interface JumpToLatestControlProps {
  onJump: () => void
  composerHeightVar: string
}

export function JumpToLatestControl({ onJump, composerHeightVar }: JumpToLatestControlProps) {
  return (
    <div
      className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2"
      style={{ bottom: `calc(var(${composerHeightVar}, 0px) + 0.5rem)` }}
    >
      <button type="button" className={LABEL_PILL} onClick={onJump}>
        <ArrowDown {...ARROW_ICON} />
        Jump to latest
      </button>
    </div>
  )
}
