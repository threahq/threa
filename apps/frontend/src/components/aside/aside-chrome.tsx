import { Lock } from "lucide-react"
import { StreamTypes } from "@threahq/types"
import { STREAM_ICONS } from "@/lib/streams"
import { cn } from "@/lib/utils"

export const AsideGlyph = STREAM_ICONS[StreamTypes.ASIDE]

export const ASIDE_TRAY = "flex shrink-0 items-start gap-2 px-3 py-1.5"

export const ASIDE_META = "font-mono text-[10px] leading-none text-muted-foreground/80"

export const ASIDE_LABEL =
  "font-mono text-[10px] font-medium uppercase leading-none tracking-[0.11em] text-muted-foreground/80"

export function AsidePrivateBadge({ compact = false }: { compact?: boolean }) {
  return (
    <span
      title={compact ? "Private" : undefined}
      className={cn(
        "flex shrink-0 items-center gap-1 rounded-full border border-primary/40 bg-primary/[0.07] py-0.5 text-[10.5px] font-medium text-primary",
        compact ? "px-1.5" : "px-2"
      )}
    >
      <Lock className="h-2.5 w-2.5" aria-hidden />
      <span className={cn(compact && "sr-only")}>Private</span>
    </span>
  )
}
