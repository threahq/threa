import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { StrictMode, type ReactNode } from "react"
import type { VirtualizerHandle } from "virtua"
import { act, render } from "@testing-library/react"
import {
  STREAM_COMPOSER_HEIGHT_VAR,
  USER_SCROLL_GRACE_MS,
  scrollByScreen,
  useTimelineScroll,
} from "./use-timeline-scroll"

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

function rows(count: number, first: string, last = "tail"): string[] {
  if (count === 0) return []
  return [first, ...Array.from({ length: Math.max(count - 2, 0) }, (_, i) => `${first}:${i + 1}`), last].slice(0, count)
}

describe("useTimelineScroll — shift (prepend) detection", () => {
  it("shifts when an older page is prepended while reading history", () => {
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.rerender(opts({ rowKeys: rows(50, "e10") }))
    act(() => harness.current.disableAutoScroll())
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

    harness.rerender(opts({ rowKeys: rows(51, "e10", "e60") }))
    expect(scrollToIndex).not.toHaveBeenCalled()

    harness.rerender(opts({ rowKeys: rows(55, "e10", "e70") }))
    expect(scrollToIndex).toHaveBeenCalledWith(54, expect.objectContaining({ align: "end" }))
  })

  it("ignores an own send's echo swapping the last row's key in place", () => {
    const scrollToIndex = vi.fn()
    const harness = renderScrollHook(opts({ rowKeys: [] }))
    harness.current.scrollerRef.current = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800 })
    harness.current.listRef.current = { scrollToIndex } as unknown as VirtualizerHandle
    harness.rerender(opts({ rowKeys: rows(50, "e10", "e59") }))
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
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 0 })
    harness.current.scrollerRef.current = el
    act(() => harness.current.scrollToBottom({ force: true }))
    expect(el.scrollTop).toBe(5000)
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
  })

  it("does not disarm follow when content shrinks and clamps scrollTop down (composer collapse on send)", () => {
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 4200 })
    harness.current.scrollerRef.current = el
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 4200 })
    el.scrollTop = 3200
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
  })

  it("disarms follow when scrollTop drops with no gesture stamp (desktop scrollbar drag)", () => {
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10") }))
    const el = makeScrollerDiv({ scrollHeight: 11122, clientHeight: 991, scrollTop: 10131 })
    harness.current.scrollerRef.current = el
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    el.scrollTop = 9783
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })

  it("detaches on a light user scroll-up even within the at-bottom band (no snap-back)", () => {
    const userInteractedAtRef = { current: 0 }
    const harness = renderScrollHook(opts({ rowKeys: rows(50, "e10"), userInteractedAtRef }))
    const el = makeScrollerDiv({ scrollHeight: 5000, clientHeight: 800, scrollTop: 4170 })
    el.style.setProperty("--composer-height", "70px")
    harness.current.scrollerRef.current = el
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(true)
    userInteractedAtRef.current = performance.now()
    el.scrollTop = 4140
    act(() => harness.current.handleScroll())
    expect(harness.current.isFollowingTailRef.current).toBe(false)
  })
})

describe("useTimelineScroll — observer attaches when the scroller mounts late", () => {
  it("leaves a detached reader's scrollTop alone when the viewport resizes (keyboard open/close)", () => {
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
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 500 })
      act(() =>
        observers[0].cb([{ target: el } as unknown as ResizeObserverEntry], observers[0] as unknown as ResizeObserver)
      )
      expect(el.scrollTop).toBe(2000)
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

      runFrame()
      runFrame()
      runFrame()
      runFrame()
      expect(harness.current.isInitialSettling).toBe(true)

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

  it("should hold a content-resize pin until the gesture grace window elapses when still following", () => {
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

  it("should pin synchronously when the visualViewport resizes while following", () => {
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

describe("scrollByScreen", () => {
  it("should step by most of the part of the screen the composer does not cover", () => {
    const scroller = document.body.appendChild(document.createElement("div"))
    vi.spyOn(scroller, "clientHeight", "get").mockReturnValue(600)
    const scrollBy = vi.fn()
    scroller.scrollBy = scrollBy as typeof scroller.scrollBy
    scrollByScreen(scroller, 1)
    scroller.style.setProperty(STREAM_COMPOSER_HEIGHT_VAR, "200px")
    scrollByScreen(scroller, -1)

    scroller.remove()

    expect(scrollBy.mock.calls).toEqual([[{ top: 510 }], [{ top: -340 }]])
  })
})
