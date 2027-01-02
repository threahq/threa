import type { CalculateViewLocation } from "react-virtuoso"
import { cn } from "@/lib/utils"
import { PICKER_SECTION_LABELS, type PickerSection, type PickerSectionKey } from "@/lib/emoji-picker"
import { withEmojiImages } from "@/components/workspace-emoji"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { useWorkspaceFromStore } from "@/stores/workspace-store"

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

const SECTION_GLYPHS: Record<Exclude<PickerSectionKey, "custom">, string> = {
  recent: "🕘",
  smileys: "😀",
  people: "👋",
  animals: "🐶",
  food: "🍔",
  travel: "✈️",
  activities: "⚽",
  objects: "💡",
  symbols: "❤️",
  flags: "🏳️",
}

export function EmojiCategoryBar({
  sections,
  activeKey,
  disabled,
  isMobile,
  workspaceId,
  onJump,
}: {
  sections: PickerSection[]
  activeKey: PickerSectionKey | undefined
  disabled: boolean
  isMobile: boolean
  workspaceId: string
  onJump: (sectionIndex: number) => void
}) {
  const iconKey = useWorkspaceFromStore(workspaceId)?.iconKey
  return (
    <div
      role="group"
      aria-label="Emoji categories"
      className={cn(
        "flex shrink-0 transition-opacity",
        isMobile ? "border-t px-2" : "border-b px-1.5 pb-1",
        disabled && "opacity-40"
      )}
    >
      {sections.map(({ key }, index) => {
        const active = !disabled && key === activeKey
        return (
          <button
            key={key}
            type="button"
            aria-label={PICKER_SECTION_LABELS[key]}
            title={PICKER_SECTION_LABELS[key]}
            aria-current={active ? "true" : undefined}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onJump(index)}
            className={cn(
              "group relative flex flex-1 items-center justify-center rounded-control outline-hidden",
              "hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none",
              "after:absolute after:inset-x-1.5 after:h-0.5 after:rounded-full",
              isMobile ? "h-10 text-xl after:top-0" : "h-7 text-[15px] after:bottom-0",
              active && "after:bg-primary"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "flex transition",
                !active &&
                  "grayscale opacity-60 group-hover:grayscale-0 group-hover:opacity-100 group-focus-visible:grayscale-0 group-focus-visible:opacity-100"
              )}
            >
              {key === "custom" ? (
                <WorkspaceIcon workspaceId={workspaceId} iconKey={iconKey} size={isMobile ? 22 : 16} />
              ) : (
                withEmojiImages(SECTION_GLYPHS[key])
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}
