import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import { renderHook } from "@testing-library/react"
import type { VirtualizerHandle } from "virtua"
import { useBoardCardRevealAnchor } from "./use-board-card-reveal-anchor"

// The hook reacts to card resizes via a ResizeObserver and defers its correction a
// frame; drive both deterministically. jsdom has no layout, so element rects are
// stubbed to model the card growing when its middle fills.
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
  // The landmark row lives inside the card; tests that use it control its rect and
  // hand it to `beginReveal`. Tests that don't keep the card-bottom path.
  const landmark = document.createElement("div")
  card.appendChild(landmark)
  document.body.appendChild(card)
  setRect(scroller, 0, 720)
  setRect(card, 100, 300) // card bottom sits at viewport-Y 300 (scroller top is 0)
  setRect(landmark, 200, 240)
  scroller.scrollTop = 500
  // Close the loop the way the browser does: injected scroll moves the offset AND
  // drags the card's viewport rect with it, so the correction can't silently
  // double-count its own effect.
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
    beginReveal() // captures the anchor at the card bottom (300)
    setRect(card, 100, 632) // 332px of older middle inserted above the trailing
    roCallback?.()
    // Correct by exactly how far the bottom moved, through virtua's own scrollBy, so
    // the newest replies stay at the same viewport-Y.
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
    // A key typed into the composer bubbles to the scroller's keydown listener;
    // it must NOT disarm the hold, or the backfill correction is dropped.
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
    roCallback?.() // 332px of page 1 undone; the card bottom is back at 300
    expect(scrollBy).toHaveBeenLastCalledWith(332)
    // Second page grows another 68 on top of the already-corrected view.
    beginReveal({ mode: "scroll" })
    setRect(card, -232, 368)
    roCallback?.()
    expect(scrollBy).toHaveBeenLastCalledWith(68)
  })

  it("closes the window at the hard cap even if no resize ever settles it", () => {
    const { card, scrollBy, beginReveal } = setup()
    beginReveal()
    vi.advanceTimersByTime(2500) // REVEAL_MAX_MS elapses → close
    setRect(card, 100, 632)
    roCallback?.()
    expect(scrollBy).not.toHaveBeenCalled()
  })

  it("corrects by exactly how far the landmark row moved when the page lands above it", () => {
    const { card, landmark, scrollBy, beginReveal } = setup()
    beginReveal({ mode: "scroll", landmark })
    // The page lands above the landmark (pushing it down 332) AND a live reply
    // appends below it, so the card bottom moves further than the landmark did —
    // only the landmark's movement is the reader's.
    setRect(card, 100, 700)
    setRect(landmark, 532, 572)
    roCallback?.()
    expect(scrollBy).toHaveBeenCalledWith(332)
  })
})
