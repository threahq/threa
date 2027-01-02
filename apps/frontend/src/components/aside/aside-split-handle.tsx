import { GripHorizontal } from "@/components/icons"
import { ASIDE_DRAFT_MIN_HEIGHT } from "@/stores/aside-store"
import { cn } from "@/lib/utils"
import type { AsideSplit } from "./use-aside-split"

export function AsideSplitHandle({ split }: { split: AsideSplit }) {
  return (
    <div
      className={cn(
        "resize-handle-touch-target-y relative flex h-px shrink-0 cursor-row-resize touch-pan-x items-center justify-center bg-border",
        "after:absolute after:top-1/2 after:-translate-y-1/2",
        "focus-visible:bg-primary/30 focus-visible:outline-hidden",
        !split.isResizing && "transition-colors duration-150",
        split.isResizing && "bg-primary/30"
      )}
      onPointerDown={split.onPointerDown}
      onPointerMove={split.onPointerMove}
      onPointerUp={split.onPointerEnd}
      onPointerCancel={split.onPointerEnd}
      onLostPointerCapture={split.onPointerEnd}
      onKeyDown={split.onKeyDown}
      tabIndex={0}
      role="separator"
      aria-orientation="horizontal"
      aria-valuenow={split.height}
      aria-valuemin={ASIDE_DRAFT_MIN_HEIGHT}
      aria-valuemax={split.maxHeight}
      aria-label="Resize draft"
    >
      <div className="z-10 flex h-3 w-4 items-center justify-center rounded-inline border bg-border">
        <GripHorizontal className="h-2.5 w-2.5" />
      </div>
    </div>
  )
}
