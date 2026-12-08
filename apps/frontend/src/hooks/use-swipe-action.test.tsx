import { describe, it, expect, vi } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useSwipeAction } from "./use-swipe-action"

function touchEvent(target: EventTarget, x: number, y: number): React.TouchEvent {
  return {
    target,
    touches: [{ clientX: x, clientY: y }],
  } as unknown as React.TouchEvent
}

const hosted = (host: HTMLElement, x: number, y: number) =>
  ({ ...touchEvent(host, x, y), currentTarget: host }) as React.TouchEvent

function follower(tag = "div"): HTMLElement {
  const el = document.createElement(tag)
  el.setAttribute("data-swipe-follow", "")
  return el
}

function makeScroller({
  overflowX,
  scrollWidth,
  clientWidth,
}: {
  overflowX: string
  scrollWidth: number
  clientWidth: number
}) {
  const el = document.createElement("div")
  el.style.overflowX = overflowX
  Object.defineProperty(el, "scrollWidth", { value: scrollWidth, configurable: true })
  Object.defineProperty(el, "clientWidth", { value: clientWidth, configurable: true })
  const child = document.createElement("span")
  el.appendChild(child)
  document.body.appendChild(el)
  return { el, child }
}

describe("useSwipeAction", () => {
  it("ignores touches that start inside a horizontally-scrollable ancestor", () => {
    const onSwipe = vi.fn()
    const { result } = renderHook(() => useSwipeAction({ onSwipe }))
    const { el, child } = makeScroller({ overflowX: "auto", scrollWidth: 500, clientWidth: 200 })

    act(() => {
      result.current.handlers.onTouchStart(touchEvent(child, 200, 100))
      result.current.handlers.onTouchMove(touchEvent(child, 80, 100))
      result.current.handlers.onTouchEnd()
    })

    expect(onSwipe).not.toHaveBeenCalled()
    expect(result.current.isSwiping).toBe(false)
    expect(result.current.isLocked).toBe(false)

    el.remove()
  })

  it("with direction right, fires on a rightward swipe and follows the finger with a positive offset", () => {
    const onSwipe = vi.fn()
    const { result } = renderHook(() => useSwipeAction({ onSwipe, threshold: 80, direction: "right" }))
    const target = follower()
    document.body.appendChild(target)

    act(() => {
      result.current.handlers.onTouchStart(hosted(target, 100, 100))
      result.current.handlers.onTouchMove(touchEvent(target, 190, 100))
    })
    expect({
      x: target.style.getPropertyValue("--swipe-x"),
      isSwiping: result.current.isSwiping,
      isLocked: result.current.isLocked,
    }).toEqual({ x: "90px", isSwiping: true, isLocked: true })

    act(() => result.current.handlers.onTouchEnd())
    expect(onSwipe).toHaveBeenCalledTimes(1)
    expect(target.style.getPropertyValue("--swipe-x")).toBe("")

    target.remove()
  })

  it("triggers onSwipe for a leftward swipe past threshold outside any scroller", () => {
    const onSwipe = vi.fn()
    const { result } = renderHook(() => useSwipeAction({ onSwipe, threshold: 80 }))
    const target = document.createElement("div")
    document.body.appendChild(target)

    act(() => {
      result.current.handlers.onTouchStart(touchEvent(target, 200, 100))
      result.current.handlers.onTouchMove(touchEvent(target, 100, 100))
      result.current.handlers.onTouchEnd()
    })

    expect(onSwipe).toHaveBeenCalledTimes(1)

    target.remove()
  })

  it("snaps back to 0 and does not fire onSwipe when the touch is cancelled mid-swipe", () => {
    const onSwipe = vi.fn()
    const { result } = renderHook(() => useSwipeAction({ onSwipe, threshold: 80 }))
    const target = follower()
    document.body.appendChild(target)

    act(() => {
      result.current.handlers.onTouchStart(hosted(target, 200, 100))
      result.current.handlers.onTouchMove(touchEvent(target, 110, 100))
    })

    // Mid-swipe the message is shifted left.
    expect(target.style.getPropertyValue("--swipe-x")).toBe("-90px")

    act(() => {
      // The browser/OS takes over the gesture and fires touchcancel
      // instead of touchend.
      result.current.handlers.onTouchCancel()
    })

    // Offset must reset so the message does not stay stuck shifted left.
    expect(target.style.getPropertyValue("--swipe-x")).toBe("")
    expect(result.current.isSwiping).toBe(false)
    expect(result.current.isLocked).toBe(false)
    expect(onSwipe).not.toHaveBeenCalled()

    target.remove()
  })

  describe("the L (swipe, then down)", () => {
    function gesture(onSwipe: () => void, onSwipeDown: (() => void) | undefined, moves: Array<[number, number]>) {
      const { result } = renderHook(() => useSwipeAction({ onSwipe, onSwipeDown, threshold: 80, downThreshold: 24 }))
      const target = document.createElement("div")
      document.body.appendChild(target)
      act(() => {
        result.current.handlers.onTouchStart(touchEvent(target, 200, 100))
        for (const [x, y] of moves) result.current.handlers.onTouchMove(touchEvent(target, x, y))
      })
      const armBeforeRelease = result.current.arm
      act(() => result.current.handlers.onTouchEnd())
      target.remove()
      return { result, armBeforeRelease }
    }

    it("fires the down action when the finger drags down past the leg after locking", () => {
      const onSwipe = vi.fn()
      const onSwipeDown = vi.fn()
      const { armBeforeRelease } = gesture(onSwipe, onSwipeDown, [
        [100, 100],
        [100, 130],
      ])
      expect(armBeforeRelease).toBe("down")
      expect(onSwipeDown).toHaveBeenCalledTimes(1)
      expect(onSwipe).not.toHaveBeenCalled()
    })
  })
})
