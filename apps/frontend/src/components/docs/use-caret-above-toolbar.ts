import { useEffect, type RefObject } from "react"
import type { Editor } from "@tiptap/react"
import { SCROLL_FADE_PX } from "@/components/ui/scroll-area"

export function useCaretAboveToolbar(
  editor: Editor | null,
  scrollerRef: RefObject<HTMLElement | null>,
  enabled: boolean
): void {
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!enabled || !editor || !scroller) return
    let previousHeight = scroller.clientHeight
    const observer = new ResizeObserver(() => {
      const height = scroller.clientHeight
      const shrunkFrom = previousHeight
      previousHeight = height
      const titleFocused = !editor.isFocused && scroller.contains(document.activeElement)
      if (height >= shrunkFrom || editor.isDestroyed || titleFocused) return
      const top = scroller.getBoundingClientRect().top
      const caret = editor.view.coordsAtPos(editor.state.selection.head)
      const wasVisible = caret.bottom > top && caret.top < top + shrunkFrom
      const hidden = Math.min(caret.bottom + SCROLL_FADE_PX - (top + height), caret.top - top)
      if (wasVisible && hidden > 0) scroller.scrollTop += hidden
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [editor, scrollerRef, enabled])
}
