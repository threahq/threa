import type { MouseEvent as ReactMouseEvent } from "react"

export interface KeepEditorFocusProps {
  onOpenAutoFocus?: (event: Event) => void
  onCloseAutoFocus?: (event: Event) => void
  onMouseDown?: (event: ReactMouseEvent<HTMLElement>) => void
}

export function keepEditorFocusProps(enabled: boolean): KeepEditorFocusProps {
  if (!enabled) return {}
  return {
    onOpenAutoFocus: (event) => event.preventDefault(),
    onCloseAutoFocus: (event) => event.preventDefault(),
    onMouseDown: (event) => {
      const target = event.target as HTMLElement
      if (target.closest("input, textarea, select, [contenteditable='true']")) return
      if (!event.currentTarget.contains(target)) return
      event.preventDefault()
    },
  }
}
