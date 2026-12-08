import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { StrictMode, type ReactNode } from "react"
import type { VirtualizerHandle } from "virtua"
import { act, render } from "@testing-library/react"
import { STREAM_COMPOSER_HEIGHT_VAR, USER_SCROLL_GRACE_MS, useTimelineScroll } from "./use-timeline-scroll"

type Options = Parameters<typeof useTimelineScroll>[0]
type HookApi = ReturnType<typeof useTimelineScroll>

function renderScrollHookWith(
  initialOptions: Options,
  wrap: (node: ReactNode) => ReactNode = (node) => node
): { current: HookApi; rerender: (options: Options) => void; unmount: () => void } {
  const ref: { current: HookApi | undefined } = { current: undefined }
  function Probe({ options }: { options: Options }) {
    ref.current = useTimelineScroll(options)
    return null
  }
  const utils = render(wrap(<Probe options={initialOptions} />))
  return {
    unmount: utils.unmount,
    get current(): HookApi {
      if (!ref.current) throw new Error("Probe did not capture the hook return value")
      return ref.current
    },
    rerender: (options: Options) => act(() => utils.rerender(wrap(<Probe options={options} />))),
  }
}

const renderScrollHook = (initialOptions: Options) => renderScrollHookWith(initialOptions)

/** A div whose scroll metrics are mockable (jsdom has no layout). */
function makeScrollerDiv(metrics: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  const el = document.createElement("div")
  let scrollTop = metrics.scrollTop ?? 0
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => metrics.scrollHeight })
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => metrics.clientHeight })
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = v
    },
  })
  // jsdom has no Element.scrollTo — the smooth scrollToBottom path uses it.
  Object.defineProperty(el, "scrollTo", {
    configurable: true,
    value: (options?: ScrollToOptions | number) => {
      if (typeof options === "object" && options?.top !== undefined) el.scrollTop = options.top
      else if (typeof options === "number") el.scrollTop = options
    },
  })
  return el
}

const opts = (overrides: Partial<Options> & Pick<Options, "rowKeys">): Options => ({
  resetKey: "stream_1",
  composerHeightVar: STREAM_COMPOSER_HEIGHT_VAR,
  ...overrides,
})

/**
 * Keys for a window of `count` rows from `first` to `last`. Inner rows are named
 * after the first row, so a window whose first row changes reads as every row
 * moving: the older-page prepend or start trim these cases describe.
 */
function rows(count: number, first: string, last = "tail"): string[] {
  if (count === 0) return []
  return [first, ...Array.from({ length: Math.max(count - 2, 0) }, (_, i) => `${first}:${i + 1}`), last].slice(0, count)
}

describe("useTimelineScroll — shift (prepend) detection", () => {
  it("shifts when an older page is prepended while reading history", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: rows(50, "e10") }))
    // Leave the live tail (reading history).
    act(() => harness.current.disableAutoScroll())
    // Older page lands: the first row's identity changes from e10 to e0.
    harness.rerender(opts({ rowKeys: rows(60, "e0") }))
    expect(harness.current.shift).toBe(true)
  })

  it("shifts while following when an older page is prepended", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))
    harness.rerender(opts({ rowKeys: rows(60, "e0", "e59") }))
    expect(harness.current.shift).toBe(true)
  })

  it("shifts when the start trims while rows append below a reader in history", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: ["a", "b", "c", "d", "e"] }))
    act(() => harness.current.disableAutoScroll())

    harness.rerender(opts({ rowKeys: ["c", "d", "e", "f"] }))

    expect(harness.current.shift).toBe(true)
  })

  it("resets the prepend baseline on stream switch", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: rows(50, "e10") }))
    act(() => harness.current.disableAutoScroll())
    // New stream: first window must not be mis-detected as a prepend.
    harness.rerender(opts({ resetKey: "stream_2", rowKeys: rows(60, "e0") }))
    expect(harness.current.shift).toBe(false)
  })
})

describe("useTimelineScroll — tail replace", () => {
  it("requests the last index before paint when the tail row changes under a following reader", () => {
    const scrollToIndex = vi.fn()
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.current.scrollerRef.current = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800 })
    harness.current.listRef.current = { scrollToIndex } as unknown as VirtualizerHandle
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))
    scrollToIndex.mockClear()

    // A single live append at the tail is not a replace.
    harness.rerender(opts({ rowKeys: rows(51, "e10", "e60") }))
    expect(scrollToIndex).not.toHaveBeenCalled()

    // A sweep lands a gap: several rows arrive below the old tail at once.
    harness.rerender(opts({ rowKeys: rows(55, "e10", "e70") }))
    expect(scrollToIndex).toHaveBeenCalledWith(54, expect.objectContaining({ align: "end" }))
  })

  it("ignores an own send's echo swapping the last row's key in place", () => {
    // The optimistic row carries a client id; the socket echo replaces it with
    // the event id. Same count, same first row, new last key — no row arrives
    // below the old tail, so nothing is unmeasured and re-requesting the last
    // index only lands virtua's deferred scroll a few px above the true bottom
    // (the send bounce).
    const scrollToIndex = vi.fn()
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.current.scrollerRef.current = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800 })
    harness.current.listRef.current = { scrollToIndex } as unknown as VirtualizerHandle
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))
    // The optimistic row appends.
    harness.rerender(opts({ rowKeys: rows(51, "e10", "client_abc") }))
    scrollToIndex.mockClear()

    harness.rerender(opts({ rowKeys: rows(51, "e10", "e60") }))
    expect(scrollToIndex).not.toHaveBeenCalled()
  })

  it("does not re-request the tail for a reader who scrolled away", () => {
    const scrollToIndex = vi.fn()
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.current.scrollerRef.current = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800 })
    harness.current.listRef.current = { scrollToIndex } as unknown as VirtualizerHandle
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))
    act(() => harness.current.disableAutoScroll())
    scrollToIndex.mockClear()

    harness.rerender(opts({ rowKeys: rows(50, "e10", "e70") }))
    expect(scrollToIndex).not.toHaveBeenCalled()
  })
})

describe("useTimelineScroll — scroll position", () => {
  it("a programmatic pin keeps follow armed — its own scroll event reads as no movement", () => {
    // The pin (initial convergence, re-pin) jumps scrollTop to the bottom and
    // syncs the scroll-up baseline in the same write, so the `scroll` event it
    // triggers reads top === prevTop and never disarms follow. This is what
    // replaces the old programmatic time-window: no window, no arbitration.
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 0 })
    harness.current.scrollerRef.current = el
    act(() => harness.current.scrollToBottom({ force: true }))
    expect(el.scrollTop).toBe(5000)
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    // The scroll event the pin triggered now fires (scrollTop already at 5000).
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
  })

  it("does not disarm follow when content shrinks and clamps scrollTop down (composer collapse on send)", () => {
    // Sending a message clears the composer, so it shrinks back to one line:
    // scrollHeight drops and the browser clamps scrollTop down on its own. That
    // is NOT a user scroll-up — follow must stay armed so the freshly-sent
    // message still pins above the composer instead of hiding behind it.
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 4200 })
    harness.current.scrollerRef.current = el
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    // Composer collapses: scrollHeight shrinks, scrollTop clamped down, leaving us
    // briefly off the bottom — but it's content shrink, not a user gesture.
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 4200 })
    el.scrollTop = 3200
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
  })

  it("disarms follow when scrollTop drops with no gesture stamp (desktop scrollbar drag)", () => {
    // The desktop bug: dragging the scrollbar scrolls without firing
    // wheel/touch/pointer on the scroller, so the gesture stamp stays 0. Follow
    // must still disarm from the scrollTop decrease itself — otherwise it stays
    // armed and the next composer resize snaps the user back to the bottom.
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 11122, clientHeight: 991, scrollTop: 10131 })
    harness.current.scrollerRef.current = el
    // Establish the baseline at the bottom (re-arms follow).
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    // User drags the scrollbar up ~348px — no gesture event, just scrollTop.
    el.scrollTop = 9783
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })

  it("detaches on a light user scroll-up even within the at-bottom band (no snap-back)", () => {
    // A small wheel/trackpad nudge inside the at-bottom band must disarm follow —
    // otherwise the re-pin snaps the user straight back to the tail and they
    // can't scroll up a little to read. Gesture-gated so keyboard-driven scroll
    // changes (no scroller gesture) never count as a user scroll-up.
    const userInteractedAtRef = { current: 0 }
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10"), userInteractedAtRef }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 4170 })
    el.style.setProperty("--composer-height", "70px")
    harness.current.scrollerRef.current = el
    // distance = 5000 - 4170 - 800 = 30, inside the 32 + 70 band → following.
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    // A light scroll up to distance = 60 — still inside the band — but with a
    // real gesture. It must detach instead of being re-armed and snapped back.
    userInteractedAtRef.current = performance.now()
    el.scrollTop = 4140
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })
})

describe("useTimelineScroll — observer attaches when the scroller mounts late", () => {
  it("leaves a detached reader's scrollTop alone when the viewport resizes (keyboard open/close)", () => {
    // The scroller resizes at its BOTTOM edge (keyboard, composer chrome), so
    // an untouched scrollTop keeps what the user positioned at the top of the
    // viewport in place. The old delta-shift anchored the bottom edge instead,
    // pushing the message a replier had parked at the top out of the viewport
    // on every composer open.
    const observers: MockResizeObserver[] = []
    class MockResizeObserver {
      targets: Element[] = []
      constructor(public cb: ResizeObserverCallback) {
        observers.push(this)
      }
      observe(t: Element) {
        this.targets.push(t)
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver)
    try {
      const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
      const content = document.createElement("div")
      harness.current.contentRef.current = content
      const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 2000 })
      act(() => harness.current.registerScroller(el))
      act(() => harness.current.disableAutoScroll())
      el.scrollTop = 2000
      // Keyboard opens: the scroller shrinks 800 → 500 and the observer fires
      // with a viewport entry.
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 500 })
      act(() =>
        observers[0].cb([{ target: el } as unknown as ResizeObserverEntry], observers[0] as unknown as ResizeObserver)
      )
      expect(el.scrollTop).toBe(2000)
      // And closes again: still hands-off.
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 800 })
      act(() =>
        observers[0].cb([{ target: el } as unknown as ResizeObserverEntry], observers[0] as unknown as ResizeObserver)
      )
      expect(el.scrollTop).toBe(2000)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("useTimelineScroll — cold-load settle across a stream switch", () => {
  it("holdSettleForRestore stops the settle without revealing; revealSettle then drops the mask", () => {
    // The anchor-restore handoff: the restore engages while the settle mask is
    // still up, cancels the pin-to-bottom loop (which would fight the anchor
    // scroll), keeps the mask, and reveals itself once positioned. A settle
    // that kept ticking after the handoff would reveal at the TAIL — the
    // tail-flash-then-jump bounce this exists to remove.
    const rafCallbacks: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {})
    const runFrame = () => act(() => rafCallbacks.shift()?.(performance.now()))
    try {
      const harness = renderScrollHook(opts({ rowKeys: [], resetKey: "stream_a" }))
      const content = document.createElement("div")
      harness.current.contentRef.current = content
      const el = makeScrollerDiv({ scrollHeight: 1000, clientHeight: 800 })
      act(() => harness.current.registerScroller(el))

      harness.rerender(opts({ rowKeys: rows(10, "a1"), resetKey: "stream_a" }))
      expect(harness.current.isInitialSettling).toBe(true)

      act(() => harness.current.holdSettleForRestore())

      // Height is stable, so an un-cancelled settle would converge and reveal
      // within SETTLE_STABLE_FRAMES ticks. The handed-off loop must not.
      runFrame()
      runFrame()
      runFrame()
      runFrame()
      expect(harness.current.isInitialSettling).toBe(true)

      act(() => harness.current.revealSettle())
      expect(harness.current.isInitialSettling).toBe(false)
    } finally {
      raf.mockRestore()
      caf.mockRestore()
    }
  })

  it("a converged settle parks its reveal while the landing decision is pending; releaseDeferredReveal drops the mask", () => {
    // The read-state hydration race (INV-70): the settle converges off pure
    // DOM height in a few frames, but a marker landing may still be waiting
    // on async inputs. Revealing at convergence painted the tail and let the
    // divider jump happen in full view — so a pending landing parks the
    // reveal, and the landing decision releases it.
    const rafCallbacks: FrameRequestCallback[] = []
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {})
    const runFrame = () => act(() => rafCallbacks.shift()?.(performance.now()))
    try {
      const landingPendingRef = { current: true }
      const harness = renderScrollHook(opts({ rowKeys: [], resetKey: "stream_a", landingPendingRef }))
      const content = document.createElement("div")
      harness.current.contentRef.current = content
      const el = makeScrollerDiv({ scrollHeight: 1000, clientHeight: 800 })
      act(() => harness.current.registerScroller(el))

      harness.rerender(opts({ rowKeys: rows(10, "a1"), resetKey: "stream_a", landingPendingRef }))
      expect(harness.current.isInitialSettling).toBe(true)

      // Stable height → the settle converges within SETTLE_STABLE_FRAMES
      // ticks — but the landing is pending, so the mask must stay up.
      runFrame()
      runFrame()
      runFrame()
      runFrame()
      expect(harness.current.isInitialSettling).toBe(true)

      // The landing decides "tail": release the parked reveal.
      landingPendingRef.current = false
      act(() => harness.current.releaseDeferredReveal())
      expect(harness.current.isInitialSettling).toBe(false)
    } finally {
      raf.mockRestore()
      caf.mockRestore()
    }
  })
})

describe("useTimelineScroll — parked reveal while the landing target is missing", () => {
  // A ?m= target still backfilling: dropping the mask on the failsafe paints
  // the tail a beat before the landing jumps away from it.
  function parkAwaitingTarget() {
    const rafCallbacks: FrameRequestCallback[] = []
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb)
      return rafCallbacks.length
    })
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {})
    const landingPendingRef = { current: true }
    const landingTargetMissingRef = { current: true }
    const settled = (itemCount: number) =>
      opts({
        rowKeys: rows(itemCount, "a1"),
        resetKey: "stream_a",
        landingPendingRef,
        landingTargetMissingRef,
      })
    const harness = renderScrollHook(settled(0))
    harness.current.contentRef.current = document.createElement("div")
    act(() => harness.current.registerScroller(makeScrollerDiv({ scrollHeight: 1000, clientHeight: 800 })))
    harness.rerender(settled(10))
    for (let i = 0; i < 4; i++) act(() => rafCallbacks.shift()?.(performance.now()))
    return { harness, landingTargetMissingRef }
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("drops the mask on the next failsafe tick once the target is a row", () => {
    const { harness, landingTargetMissingRef } = parkAwaitingTarget()
    act(() => vi.advanceTimersByTime(3000))
    expect(harness.current.isInitialSettling).toBe(true)

    landingTargetMissingRef.current = false
    act(() => vi.advanceTimersByTime(1500))
    expect(harness.current.isInitialSettling).toBe(false)
  })

  it("stops waiting after the cap, so a fetch paused offline can't hold the mask", () => {
    const { harness } = parkAwaitingTarget()
    act(() => vi.advanceTimersByTime(9000))
    expect(harness.current.isInitialSettling).toBe(true)
    act(() => vi.advanceTimersByTime(3000))
    expect(harness.current.isInitialSettling).toBe(false)
  })
})

describe("useTimelineScroll — cold-load settle mask", () => {
  it("should pin to the bottom and lift the mask when the scroller mounts after the rows are in", () => {
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(performance.now())
      return 0
    })
    try {
      const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
      expect(harness.current.isInitialSettling).toBe(true)
      const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 0 })
      act(() => harness.current.registerScroller(el))
      expect({ scrollTop: el.scrollTop, isInitialSettling: harness.current.isInitialSettling }).toEqual({
        scrollTop: 5000,
        isInitialSettling: false,
      })
    } finally {
      raf.mockRestore()
    }
  })
})

function dispatchTouch(el: HTMLElement, type: "touchstart" | "touchmove", clientY: number) {
  const event = new Event(type)
  Object.defineProperty(event, "touches", { value: [{ clientY }] })
  el.dispatchEvent(event)
}

describe("useTimelineScroll — gesture direction on touch", () => {
  function mountFollowing(scrollTop: number) {
    const userInteractedAtRef = { current: 0 }
    const harness = renderScrollHook(opts({ rowKeys: [], userInteractedAtRef }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop })
    act(() => harness.current.registerScroller(el))
    act(() => harness.current.handleScroll())
    return { harness, el }
  }

  it("should keep follow armed when a downward touch drag reverses 2-3px at lift-off", () => {
    const { harness, el } = mountFollowing(4190)

    dispatchTouch(el, "touchstart", 500)
    dispatchTouch(el, "touchmove", 400)
    dispatchTouch(el, "touchmove", 403)
    act(() => harness.current.handleScroll())

    expect(harness.current.isFollowingTailRef.current).toBe(true)
  })

  it("should disarm follow when an upward touch drag lands while the content height changes", () => {
    const { harness, el } = mountFollowing(4190)

    dispatchTouch(el, "touchstart", 400)
    dispatchTouch(el, "touchmove", 500)
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 5040 })
    el.scrollTop = 4210
    act(() => harness.current.handleScroll())

    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })
})

describe("useTimelineScroll — shift guards", () => {
  it("should not shift when a row keeps its index while the first row and the count change", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: ["a", "b", "c", "d"] }))
    act(() => harness.current.disableAutoScroll())

    harness.rerender(opts({ rowKeys: ["z", "b", "c", "d", "e"] }))

    expect(harness.current.shift).toBe(false)
  })

  it("should not shift while following when the window's first and last rows both move", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))

    harness.rerender(opts({ rowKeys: rows(52, "e0", "e61") }))

    expect(harness.current.shift).toBe(false)
  })

  it("should shift on an older-page prepend when rendered under StrictMode", () => {
    const harness = renderScrollHookWith(opts({ rowKeys: [] }), (node) => <StrictMode>{node}</StrictMode>)
    harness.rerender(opts({ rowKeys: rows(50, "e10") }))
    act(() => harness.current.disableAutoScroll())

    harness.rerender(opts({ rowKeys: rows(60, "e0") }))

    expect(harness.current.shift).toBe(true)
  })
})

describe("useTimelineScroll — jump mode", () => {
  it("should not re-arm follow when reaching the tail in jump mode", () => {
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10"), isJumpMode: true, skipInitialScroll: true }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 4200 })
    harness.current.scrollerRef.current = el

    act(() => harness.current.handleScroll())

    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })
})

describe("useTimelineScroll — mid-window backfill while following", () => {
  it("should request the last index when rows land mid-window with first and last keys unchanged while following", () => {
    const scrollToIndex = vi.fn()
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.current.scrollerRef.current = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800 })
    harness.current.listRef.current = { scrollToIndex } as unknown as VirtualizerHandle
    harness.rerender(opts({ rowKeys: ["opening", "recent_1", "recent_2"] }))
    scrollToIndex.mockClear()

    harness.rerender(opts({ rowKeys: ["opening", "mid_1", "mid_2", "recent_1", "recent_2"] }))

    expect(scrollToIndex).toHaveBeenCalledWith(4, expect.objectContaining({ align: "end" }))
  })
})

describe("useTimelineScroll — unobserved pin retry", () => {
  function makeClampedScroller(scrollHeight: number, clientHeight: number) {
    const el = makeScrollerDiv({ scrollHeight, clientHeight, scrollTop: 0 })
    let top = 0
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(v, scrollHeight - clientHeight))
      },
    })
    return el
  }

  it("should re-pin once when a gesture-less drop follows an unobserved pin, then disarm on the next drop", () => {
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10"), skipInitialScroll: true }))
    const el = makeClampedScroller(5000, 800)
    harness.current.scrollerRef.current = el
    act(() => harness.current.scrollToBottom({ force: true }))

    el.scrollTop = 3800
    act(() => harness.current.handleScroll())
    const afterCompensation = { following: harness.current.isFollowingTailRef.current, scrollTop: el.scrollTop }

    el.scrollTop = 3800
    act(() => harness.current.handleScroll())

    expect({ afterCompensation, followingAfterDrag: harness.current.isFollowingTailRef.current }).toEqual({
      afterCompensation: { following: true, scrollTop: 4200 },
      followingAfterDrag: false,
    })
  })
})

describe("useTimelineScroll — settle superseded by a stream switch", () => {
  afterEach(() => vi.restoreAllMocks())

  it("should keep the mask up when a stream switch supersedes an in-flight settle", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1)
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {})
    const harness = renderScrollHook(opts({ rowKeys: [], resetKey: "stream_a" }))
    harness.current.contentRef.current = document.createElement("div")
    act(() => harness.current.registerScroller(makeScrollerDiv({ scrollHeight: 1000, clientHeight: 800 })))
    harness.rerender(opts({ rowKeys: rows(10, "a1"), resetKey: "stream_a" }))

    harness.rerender(opts({ rowKeys: rows(12, "b1"), resetKey: "stream_b" }))

    expect(harness.current.isInitialSettling).toBe(true)
  })
})

describe("useTimelineScroll — observer and viewport pins", () => {
  const observers: { cb: ResizeObserverCallback }[] = []
  class MockResizeObserver {
    constructor(public cb: ResizeObserverCallback) {
      observers.push(this)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  beforeEach(() => {
    observers.length = 0
    vi.stubGlobal("ResizeObserver", MockResizeObserver)
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1)
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {})
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountFollowingWithObserver(userInteractedAtRef?: { current: number }) {
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10"), userInteractedAtRef }))
    const content = document.createElement("div")
    harness.current.contentRef.current = content
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 0 })
    act(() => harness.current.registerScroller(el))
    return { el, content }
  }

  it("should hold a content-resize pin during the gesture grace window and pin once it elapses while still following", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const userInteractedAtRef = { current: 0 }
    const { el, content } = mountFollowingWithObserver(userInteractedAtRef)
    el.scrollTop = 3000

    userInteractedAtRef.current = performance.now()
    act(() => observers[0].cb([{ target: content } as unknown as ResizeObserverEntry], {} as ResizeObserver))
    const duringGrace = el.scrollTop
    act(() => vi.advanceTimersByTime(USER_SCROLL_GRACE_MS))

    expect({ duringGrace, afterGrace: el.scrollTop }).toEqual({ duringGrace: 3000, afterGrace: 5000 })
  })

  it("should pin synchronously on a visualViewport resize while following", () => {
    const visualViewport = new EventTarget()
    vi.stubGlobal("visualViewport", visualViewport)
    const { el } = mountFollowingWithObserver()
    el.scrollTop = 3000

    visualViewport.dispatchEvent(new Event("resize"))

    expect(el.scrollTop).toBe(5000)
  })

  it("should stamp userInteractedAtRef on wheel when the scroller registers after first commit", () => {
    const userInteractedAtRef = { current: 0 }
    const { el } = mountFollowingWithObserver(userInteractedAtRef)

    el.dispatchEvent(new Event("wheel"))

    expect(userInteractedAtRef.current).toBeGreaterThan(0)
  })
})
