import { Fragment, useRef, type ReactElement } from "react"
import { Columns2, Rows2 } from "@/components/icons"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import type { SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import { usePanel, usePanelTabFocusHandoff } from "@/contexts"
import { useContextMenuHoldGuard } from "@/hooks/use-context-menu-hold-guard"
import { tabsBeside, type SplitDirection, type TabsBeside } from "@/lib/panel-tabs"

export interface PanelTabMenuItem {
  id: string
  label: string
  onSelect: () => void
  disabled?: boolean
  separatorBefore?: boolean
}

export const SPLIT_LABELS: Record<SplitDirection, string> = { right: "Split right", down: "Split down" }

const FOCUSABLE = "a[href], button"

export function PanelTabMenu({ items, children }: { items: readonly PanelTabMenuItem[]; children: ReactElement }) {
  const focusHandoff = usePanelTabFocusHandoff()
  const holdGuard = useContextMenuHoldGuard()
  const triggerRef = useRef<HTMLElement>(null)
  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        ref={triggerRef}
        onContextMenu={holdGuard.onContextMenu}
        className="select-none [-webkit-touch-callout:none]"
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-48"
        onPointerUpCapture={holdGuard.onPointerUpCapture}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (focusHandoff.current !== null) return
          const trigger = triggerRef.current
          const target = trigger?.matches(FOCUSABLE) ? trigger : trigger?.querySelector<HTMLElement>(FOCUSABLE)
          target?.focus()
        }}
      >
        {items.map((item) => (
          <Fragment key={item.id}>
            {item.separatorBefore && <ContextMenuSeparator />}
            <ContextMenuItem disabled={item.disabled} onSelect={item.onSelect}>
              {item.label}
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function closeTabItems({
  ids,
  id,
  canClose,
  close,
  vertical = false,
}: {
  ids: readonly string[]
  id: string
  canClose: (id: string) => boolean
  close: (ids: readonly string[]) => void
  vertical?: boolean
}): PanelTabMenuItem[] {
  const entry = (which: TabsBeside | "one", label: string): PanelTabMenuItem => {
    const set = which === "one" ? [id] : tabsBeside(ids, id, which)
    return { id: which, label, disabled: !set.some(canClose), onSelect: () => close(set) }
  }
  return [
    entry("one", "Close"),
    entry("others", "Close others"),
    ...(vertical
      ? [entry("before", "Close above"), entry("after", "Close below")]
      : [entry("after", "Close to the right"), entry("before", "Close to the left")]),
    entry("all", "Close all"),
  ]
}

export function usePaneSplitActions(): SidebarActionItem[] {
  const { panelId, splits, splitTab } = usePanel()
  const focusHandoff = usePanelTabFocusHandoff()
  if (panelId === null) return []
  return splits.map((direction) => ({
    id: `split-${direction}`,
    label: SPLIT_LABELS[direction],
    icon: direction === "right" ? Columns2 : Rows2,
    onSelect: () => {
      focusHandoff.current = panelId
      splitTab(panelId, direction)
    },
  }))
}
