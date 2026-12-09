interface Handlers {
  onUp?: () => void
  onDown?: () => void
}

export function attachScrollGestureDirection(scroller: HTMLElement, { onUp, onDown }: Handlers): () => void {
  let tracked: { id: number; y: number } | null = null

  const onTouchStart = (e: TouchEvent) => {
    if (tracked) return
    const touch = e.touches[0]
    if (touch) tracked = { id: touch.identifier, y: touch.clientY }
  }
  const onTouchMove = (e: TouchEvent) => {
    const origin = tracked
    if (!origin) return
    const touches = [...e.touches]
    const same = touches.find((touch) => touch.identifier === origin.id)
    if (!same) {
      const survivor = touches[0]
      tracked = survivor ? { id: survivor.identifier, y: survivor.clientY } : null
      return
    }
    const y = same.clientY
    tracked = { id: origin.id, y }
    if (y > origin.y) onUp?.()
    else onDown?.()
  }
  const onTouchEnd = (e: TouchEvent) => {
    const origin = tracked
    if (!origin) return
    if (![...e.touches].some((touch) => touch.identifier === origin.id)) tracked = null
  }
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0) onUp?.()
    else onDown?.()
  }

  scroller.addEventListener("wheel", onWheel, { passive: true })
  scroller.addEventListener("touchstart", onTouchStart, { passive: true })
  scroller.addEventListener("touchmove", onTouchMove, { passive: true })
  scroller.addEventListener("touchend", onTouchEnd, { passive: true })
  scroller.addEventListener("touchcancel", onTouchEnd, { passive: true })
  return () => {
    scroller.removeEventListener("wheel", onWheel)
    scroller.removeEventListener("touchstart", onTouchStart)
    scroller.removeEventListener("touchmove", onTouchMove)
    scroller.removeEventListener("touchend", onTouchEnd)
    scroller.removeEventListener("touchcancel", onTouchEnd)
  }
}
