import { useRef, useCallback, useState, useEffect } from "react"

export const LONG_PRESS_THRESHOLD_MS = 500
export const LONG_PRESS_MOVE_TOLERANCE_PX = 10
// A scroll starts as a touch on whatever is under the finger. Holding back the
// pressed state until the touch has stayed put this long keeps every scroll from
// flashing the row it began on.
const PRESS_FEEDBACK_DELAY_MS = 150

interface UseLongPressOptions {
  threshold?: number
  onLongPress: () => void
  triggerOnTouchEnd?: boolean
  enabled?: boolean
  deferToNativeLinks?: boolean
  deferToInteractiveElements?: boolean
}

interface LongPressHandlers {
  onTouchStart: (e: React.TouchEvent) => void
  onTouchEnd: () => void
  onTouchMove: (e: React.TouchEvent) => void
  onTouchCancel: () => void
  onContextMenu: (e: React.MouseEvent) => void
}

interface UseLongPressReturn {
  handlers: LongPressHandlers
  isPressed: boolean
}

export function useLongPress({
  threshold = LONG_PRESS_THRESHOLD_MS,
  onLongPress,
  triggerOnTouchEnd = false,
  enabled = true,
  deferToNativeLinks = false,
  deferToInteractiveElements = false,
}: UseLongPressOptions): UseLongPressReturn {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const startPos = useRef<{ x: number; y: number } | null>(null)
  const firedRef = useRef(false)
  const [isPressed, setIsPressed] = useState(false)

  const onLongPressRef = useRef(onLongPress)
  onLongPressRef.current = onLongPress
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled

  const clear = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    startPos.current = null
    firedRef.current = false
    setIsPressed(false)
  }, [])

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (!enabled) return
      if (e.target instanceof Element) {
        if (deferToNativeLinks && e.target.closest('a[href], [data-native-context="true"]') !== null) return
        if (
          deferToInteractiveElements &&
          e.target.closest(
            'button, a[href], input, select, textarea, [role="button"], [role="link"], [contenteditable="true"]'
          ) !== null
        ) {
          return
        }
      }
      firedRef.current = false
      const touch = e.touches[0]
      startPos.current = { x: touch.clientX, y: touch.clientY }
      feedbackTimerRef.current = setTimeout(() => {
        feedbackTimerRef.current = null
        setIsPressed(true)
      }, PRESS_FEEDBACK_DELAY_MS)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setIsPressed(false)
        if (!enabledRef.current) return
        firedRef.current = true
        try {
          navigator.vibrate?.(10)
        } catch {}
        if (!triggerOnTouchEnd) onLongPressRef.current()
      }, threshold)
    },
    [enabled, threshold, triggerOnTouchEnd, deferToNativeLinks, deferToInteractiveElements]
  )

  const onTouchEnd = useCallback(() => {
    const shouldTrigger = triggerOnTouchEnd && firedRef.current && enabledRef.current
    clear()
    if (shouldTrigger) onLongPressRef.current()
  }, [clear, triggerOnTouchEnd])

  const onTouchCancel = useCallback(() => {
    clear()
  }, [clear])

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!startPos.current) return
      const touch = e.touches[0]
      if (!touch) {
        clear()
        return
      }
      const dx = touch.clientX - startPos.current.x
      const dy = touch.clientY - startPos.current.y
      if (Math.abs(dx) > LONG_PRESS_MOVE_TOLERANCE_PX || Math.abs(dy) > LONG_PRESS_MOVE_TOLERANCE_PX) {
        clear()
      }
    },
    [clear]
  )

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (enabled && (timerRef.current !== null || firedRef.current)) {
        e.preventDefault()
        if (!triggerOnTouchEnd) firedRef.current = false
      }
    },
    [enabled, triggerOnTouchEnd]
  )

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    },
    []
  )

  return {
    handlers: { onTouchStart, onTouchEnd, onTouchMove, onTouchCancel, onContextMenu },
    isPressed,
  }
}
