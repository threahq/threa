import { useRef, useEffect } from "react"
import { ResponsiveTabs } from "@/components/ui/responsive-tabs"
import { textTabClassName } from "@/components/ui/text-tab"
import type { QuickSwitcherMode } from "./quick-switcher"

interface ModeTabsProps {
  currentMode: QuickSwitcherMode
  onModeChange: (mode: QuickSwitcherMode) => void
  focusedTabIndex: number | null
  onFocusedTabIndexChange: (index: number | null) => void
  onTabSelect: () => void
}

const MODES: { mode: QuickSwitcherMode; label: string; shortcut: string | null }[] = [
  { mode: "stream", label: "Stream search", shortcut: null },
  { mode: "command", label: "Command palette", shortcut: ">" },
]

const TAB_VALUES = MODES.map((m) => m.mode) as readonly QuickSwitcherMode[]

const TAB_LABELS = Object.fromEntries(MODES.map((m) => [m.mode, m.label])) as Record<QuickSwitcherMode, string>

export function ModeTabs({
  currentMode,
  onModeChange,
  focusedTabIndex,
  onFocusedTabIndexChange,
  onTabSelect,
}: ModeTabsProps) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (focusedTabIndex !== null && tabRefs.current[focusedTabIndex]) {
      tabRefs.current[focusedTabIndex]?.focus()
    }
  }, [focusedTabIndex])

  const handleTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    switch (true) {
      case e.key === "ArrowRight":
        e.preventDefault()
        const nextIndex = (index + 1) % MODES.length
        onFocusedTabIndexChange(nextIndex)
        tabRefs.current[nextIndex]?.focus()
        break
      case e.key === "ArrowLeft":
        e.preventDefault()
        const prevIndex = (index - 1 + MODES.length) % MODES.length
        onFocusedTabIndexChange(prevIndex)
        tabRefs.current[prevIndex]?.focus()
        break
      case e.key === "Enter" || e.key === " ":
        e.preventDefault()
        const mode = MODES[index].mode
        onModeChange(mode)
        onTabSelect()
        break
    }
  }

  const handleTabClick = (mode: QuickSwitcherMode) => {
    onModeChange(mode)
    onFocusedTabIndexChange(null)
    onTabSelect()
  }

  return (
    <div className="p-2 border-b">
      <ResponsiveTabs
        tabs={TAB_VALUES}
        labels={TAB_LABELS}
        value={currentMode}
        onValueChange={(v) => handleTabClick(v)}
        aria-label="Quick switcher mode"
      >
        <div className="hidden sm:flex gap-4 px-1" role="tablist" aria-label="Quick switcher modes">
          {MODES.map(({ mode, label, shortcut }, index) => {
            const isSelected = mode === currentMode

            return (
              <button
                key={mode}
                ref={(el) => {
                  tabRefs.current[index] = el
                }}
                role="tab"
                aria-selected={isSelected}
                tabIndex={0}
                onClick={() => handleTabClick(mode)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                onFocus={() => onFocusedTabIndexChange(index)}
                onBlur={() => {
                  requestAnimationFrame(() => {
                    if (!isMountedRef.current) return
                    const activeElement = document.activeElement
                    const isTabFocused = tabRefs.current.some((ref) => ref === activeElement)
                    if (!isTabFocused) {
                      onFocusedTabIndexChange(null)
                    }
                  })
                }}
                className={textTabClassName}
              >
                {shortcut && <span className="text-muted-foreground">({shortcut})</span>}
                {label}
              </button>
            )
          })}
        </div>
      </ResponsiveTabs>
    </div>
  )
}
