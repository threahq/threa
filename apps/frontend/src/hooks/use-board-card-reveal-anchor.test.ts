import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import { renderHook } from "@testing-library/react"
import type { VirtualizerHandle } from "virtua"
import { useBoardCardRevealAnchor } from "./use-board-card-reveal-anchor"

let roCallback: (() => void) | null = null
class FakeResizeObserver {
  constructor(cb: () => void) {
    roCallback = cb
  }
  observe() {}
  disconnect() {}
}

function setRect(el: HTMLElement, top: number, bottom: number) {
  el.getBoundingClientRect = () =>
    ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
}

function setup(options?: { shouldHoldOpen?: () => boolean; applied?: (delta: number) => number }) {
  const card = document.createElement("div")
  const scroller = document.createElement("div")
  const landmark = document.createElement("div")
  card.appendChild(landmark)
  document.body.appendChild(card)
  setRect(scroller, 0, 720)
  setRect(card, 100, 300)
  setRect(landmark, 200, 240)
  scroller.scrollTop = 500
  const scrollBy = vi.fn((delta: number) => {
    const moved = options?.applied ? options.applied(delta) : delta
    scroller.scrollTop += moved
    for (const el of [card, landmark]) {
      const rect = el.getBoundingClientRect()
      setRect(el, rect.top - moved, rect.bottom - moved)
    }
  })
  const listRef = { current: { scrollBy } as unknown as VirtualizerHandle }
  const { result } = renderHook(() =>
    useBoardCardRevealAnchor({
      cardRef: { current: card },
      scrollerRef: { current: scroller },
      listRef,
      shouldHoldOpen: options?.shouldHoldOpen,
    })
  )
  return { card, scroller, landmark, scrollBy, beginReveal: result.current.beginReveal }
}

describe("useBoardCardRevealAnchor", () => {
  let originalRO: typeof ResizeObserver | undefined
  beforeEach(() => {
    vi.useFakeTimers()
    roCallback = null
    originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0)
      return 0
    })
  })
  afterEach(() => {
    globalThis.ResizeObserver = originalRO as typeof ResizeObserver
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ""
  })

  it("holds the card bottom fixed when the middle fills above the trailing replies", () => {
    const { card, scrollBy, beginReveal } = setup()
    beginReveal()
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).toHaveBeenCalledWith(332)
  })

  it("leaves scroll alone when no reveal is armed, so a live append still pushes normally", () => {
    const { card, scrollBy } = setup()
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it("stops holding once the reader scrolls, rather than fighting the gesture", () => {
    const { card, scroller, scrollBy, beginReveal } = setup()
    beginReveal()
    scroller.dispatchEvent(new Event("wheel"))
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it("keeps holding when a keystroke bubbles from the in-scroller composer", () => {
    const { card, scroller, scrollBy, beginReveal } = setup()
    const editor = document.createElement("textarea")
    scroller.appendChild(editor)
    beginReveal()
    editor.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }))
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).toHaveBeenCalledWith(332)
  })

  it("scroll mode keeps holding through the upward gesture that asked for the page", () => {
    const { card, scroller, scrollBy, beginReveal } = setup()
    beginReveal({ mode: "scroll" })
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }))
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).toHaveBeenCalledWith(332)
  })

  it("compensates each page once across a multi-page window, never the growth already undone", () => {
    const { card, scrollBy, beginReveal } = setup()
    beginReveal({ mode: "scroll" })
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).toHaveBeenLastCalledWith(332)
    beginReveal({ mode: "scroll" })
    setRect(card, -232, 368)
    roCallback?.()
    expect(scrollBy).toHaveBeenLastCalledWith(68)
  })

  it("closes the window at the hard cap even if no resize ever settles it", () => {
    const { card, scrollBy, beginReveal } = setup()
    beginReveal()
    vi.advanceTimersByTime(2500)
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it("corrects by exactly how far the landmark row moved when the page lands above it", () => {
    const { card, landmark, scrollBy, beginReveal } = setup()
    beginReveal({ mode: "scroll", landmark })
    setRect(card, 100, 700)
    setRect(landmark, 532, 572)
    roCallback?.()
    expect(scrollBy).toHaveBeenCalledWith(332)
  })
})
