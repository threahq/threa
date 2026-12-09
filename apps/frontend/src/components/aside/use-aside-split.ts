import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { useResizeDrag } from "@/hooks/use-resize-drag"
import { ASIDE_DRAFT_MIN_HEIGHT, setAsideDraftHeight, useAsideDraftHeight } from "@/stores/aside-store"

const CONVERSATION_MIN_HEIGHT = 200

export interface AsideSplit {
  containerRef: React.RefObject<HTMLDivElement | null>
  height: number
  maxHeight: number
  isResizing: boolean
  onPointerDown: (event: React.PointerEvent) => void
  onPointerMove: (event: React.PointerEvent) => void
  onPointerEnd: (event: React.PointerEvent) => void
  onKeyDown: (event: React.KeyboardEvent) => void
}

export function useAsideSplit(asideId: string, options: { reservedHeight?: number } = {}): AsideSplit {
  const { reservedHeight = 0 } = options
  const containerRef = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => setAvailable(element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const stored = useAsideDraftHeight(asideId)
  const column = available > 0 ? available : (globalThis.window?.innerHeight ?? 0)
  const maxHeight = Math.max(ASIDE_DRAFT_MIN_HEIGHT, column - CONVERSATION_MIN_HEIGHT - reservedHeight)
  const height = Math.min(Math.max(stored, ASIDE_DRAFT_MIN_HEIGHT), maxHeight)

  const apply = useCallback(
    (next: number) => setAsideDraftHeight(asideId, Math.min(Math.max(next, ASIDE_DRAFT_MIN_HEIGHT), maxHeight)),
    [asideId, maxHeight]
  )
  const { isResizing, handleResizeStart, handleResizeMove, handleResizeEnd } = useResizeDrag({
    width: height,
    onWidthChange: apply,
    direction: "down",
  })

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      const step = event.shiftKey ? 64 : 16
      if (event.key === "ArrowDown") {
        event.preventDefault()
        apply(height + step)
      } else if (event.key === "ArrowUp") {
        event.preventDefault()
        apply(height - step)
      }
    },
    [apply, height]
  )

  return {
    containerRef,
    height,
    maxHeight,
    isResizing,
    onPointerDown: handleResizeStart,
    onPointerMove: handleResizeMove,
    onPointerEnd: handleResizeEnd,
    onKeyDown,
  }
}
