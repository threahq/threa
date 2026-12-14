import type { CalculateViewLocation } from "react-virtuoso"
import { cn } from "@/lib/utils"
import { PICKER_SECTION_LABELS, type PickerSectionKey } from "@/lib/emoji-picker"

interface EmojiSectionHeaderProps {
  sectionKey: PickerSectionKey
  height: number
  className: string
}

export function EmojiSectionHeader({ sectionKey, height, className }: EmojiSectionHeaderProps) {
  return (
    <div className={cn("flex items-end pb-1 text-xs font-medium text-muted-foreground", className)} style={{ height }}>
      {PICKER_SECTION_LABELS[sectionKey]}
    </div>
  )
}

export function revealBelowStickyHeader(headerHeight: number): CalculateViewLocation {
  return ({ itemTop, itemBottom, viewportTop, viewportBottom, locationParams }) => {
    if (itemTop < viewportTop + headerHeight) return { ...locationParams, align: "start" }
    if (itemBottom > viewportBottom) return { ...locationParams, align: "end" }
    return null
  }
}
