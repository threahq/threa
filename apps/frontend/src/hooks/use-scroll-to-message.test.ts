import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, cleanup, renderHook } from "@testing-library/react"
import type { VirtualizerHandle } from "virtua"
import { isReflowScroll, readHold, useScrollToMessage } from "./use-scroll-to-message"

function scrollerWithRowAt(rowTop: number, scrollTop = 800): HTMLElement {
  const el = document.createElement("div")
  const row = document.createElement("div")
  row.dataset.messageId = "msg_held"
  el.appendChild(row)
  Object.defineProperty(el, "scrollTop", { value: scrollTop })
  el.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 400, height: 600 })
  row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100 + rowTop, width: 400, height: 40 })
  return el
}

describe("readHold", () => {
  const hold = {
    id: "msg_held",
    offsetPx: 120,
    takenAt: 1000,
    contentTop: 920,
    scrollHeightPx: 2000,
    scrollTopPx: 800,
  }
  const row = (offsetPx: number) => ({ id: "msg_held", offsetPx })

  it("tells a held row, a reflow above it, and an unstamped scroll apart", () => {
    expect({
      held: readHold(scrollerWithRowAt(120), hold, 500),
      reflow: readHold(scrollerWithRowAt(260), hold, 500),
      reflowWithVirtualizerShift: readHold(scrollerWithRowAt(520, 272), hold, 500),
      scrolled: readHold(scrollerWithRowAt(-340, 1260), hold, 500),
      unlandedSeed: readHold(scrollerWithRowAt(-340, 1260), { ...hold, contentTop: null }, 500),
    }).toEqual({
      held: { state: "held", row: row(120) },
      reflow: { state: "reflowed", row: row(260) },
      reflowWithVirtualizerShift: { state: "reflowed", row: row(520) },
      scrolled: { state: "scrolled", row: row(-340) },
      unlandedSeed: { state: "reflowed", row: row(-340) },
    })
  })

  it("treats a scroll that rides a content-size change as a reflow, not a reader jump", () => {
    const scrolledHold = { ...hold, offsetPx: -340, contentTop: 920, scrollTopPx: 1260 }
    const held = readHold(scrollerWithRowAt(120), hold, 500)
    expect({
      held,
      pureScroll: isReflowScroll(readHold(scrollerWithRowAt(-340, 1260), scrolledHold, 500), scrolledHold, 1260, 2000),
      virtualizerShift: isReflowScroll(
        readHold(scrollerWithRowAt(-352, 1272), scrolledHold, 500),
        scrolledHold,
        1272,
        2012
      ),
      readerScrollWhileContentLoads: isReflowScroll(
        readHold(scrollerWithRowAt(-480, 1400), scrolledHold, 500),
        scrolledHold,
        1400,
        2032
      ),
    }).toEqual({
      held: { state: "held", row: row(120) },
      pureScroll: false,
      virtualizerShift: true,
      readerScrollWhileContentLoads: false,
    })
  })

  it("voids the hold after a gesture, and when the row unmounts", () => {
    expect({
      gesture: readHold(scrollerWithRowAt(120), hold, 1500),
      unmounted: readHold(document.createElement("div"), hold, 500),
    }).toEqual({ gesture: { state: "void" }, unmounted: { state: "void" } })
  })
})

function renderClampedScroller(rowContentTop: number) {
  const el = document.createElement("div")
  const row = document.createElement("div")
  row.dataset.messageId = "msg_target"
  el.appendChild(row)
  const layout = { rowContentTop, scrollHeight: 1200 }
  let scrollTop = 300
  Object.defineProperties(el, {
    clientHeight: { get: () => 600 },
    scrollHeight: { get: () => layout.scrollHeight },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, layout.scrollHeight - 600))
      },
    },
  })
  el.getBoundingClientRect = () => DOMRect.fromRect({ y: 100, width: 400, height: 600 })
  row.getBoundingClientRect = () =>
    DOMRect.fromRect({ y: 100 + layout.rowContentTop - scrollTop, width: 400, height: 40 })
  const userInteractedAtRef = { current: 0 }
  const { result } = renderHook(() =>
    useScrollToMessage({
      findIndex: () => 0,
      findLiveIndex: () => 0,
      scrollerRef: { current: el },
      listRef: { current: null },
      disableAutoScroll: vi.fn(),
      isFollowingTailRef: { current: false },
      userInteractedAtRef,
      programmaticScrollAtRef: { current: 0 },
    })
  )
  return { el, row, layout, result, userInteractedAtRef }
}

describe("useScrollToMessage at scroll boundaries", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it.each([
    { boundary: "tail", rowContentTop: 1160, expectedScrollTop: 600, expectedOffset: 560 },
    { boundary: "head", rowContentTop: 0, expectedScrollTop: 0, expectedOffset: 0 },
  ])("should reveal a visible target promptly when start alignment is clamped at the $boundary", (scenario) => {
    const { el, row, result } = renderClampedScroller(scenario.rowContentTop)
    const onFirstSettle = vi.fn()

    act(() => {
      result.current.scrollToMessage("msg_target", { align: "start", onFirstSettle })
      vi.advanceTimersByTime(180)
    })

    expect({
      scrollTop: el.scrollTop,
      offset: row.getBoundingClientRect().top - el.getBoundingClientRect().top,
      settled: onFirstSettle.mock.calls,
      hold: result.current.detachedHoldRef.current && {
        id: result.current.detachedHoldRef.current.id,
        offsetPx: result.current.detachedHoldRef.current.offsetPx,
      },
    }).toEqual({
      scrollTop: scenario.expectedScrollTop,
      offset: scenario.expectedOffset,
      settled: [[]],
      hold: { id: "msg_target", offsetPx: scenario.expectedOffset },
    })
  })

  it("should keep correcting late reflow after a clamped settle until the user takes over", () => {
    const { el, layout, result, userInteractedAtRef } = renderClampedScroller(1160)
    const onFirstSettle = vi.fn()
    act(() => {
      result.current.scrollToMessage("msg_target", { align: "start", onFirstSettle })
      vi.advanceTimersByTime(180)
    })
    expect(onFirstSettle.mock.calls).toEqual([[]])

    act(() => {
      layout.rowContentTop += 300
      layout.scrollHeight += 300
      vi.advanceTimersByTime(60)
    })
    expect(el.scrollTop).toBe(900)

    act(() => {
      userInteractedAtRef.current = performance.now()
      el.dispatchEvent(new Event("wheel"))
      el.scrollTop = 700
      layout.rowContentTop += 300
      layout.scrollHeight += 300
      vi.advanceTimersByTime(1200)
    })
    expect({
      scrollTop: el.scrollTop,
      settled: onFirstSettle.mock.calls,
      active: result.current.scrollAbortRef.current,
    }).toEqual({
      scrollTop: 700,
      settled: [[]],
      active: null,
    })
  })
})

describe("useScrollToMessage refine loop", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  function renderLoop({ rowMounted }: { rowMounted: boolean }) {
    const el = document.createElement("div")
    const row = document.createElement("div")
    row.dataset.messageId = "msg_target"
    if (rowMounted) el.appendChild(row)
    const layout = { rowContentTop: 2000, liveIndex: 5 }
    let scrollTop = 0
    Object.defineProperties(el, {
      clientHeight: { get: () => 600 },
      scrollHeight: { get: () => 10_000 },
      scrollTop: {
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, 10_000 - 600))
        },
      },
    })
    el.getBoundingClientRect = () => DOMRect.fromRect({ y: 100, width: 400, height: 600 })
    row.getBoundingClientRect = () =>
      DOMRect.fromRect({ y: 100 + layout.rowContentTop - scrollTop, width: 400, height: 40 })
    const isFollowingTailRef = { current: false }
    const userInteractedAtRef = { current: 0 }
    const scrollToIndex = vi.fn()
    const { result } = renderHook(() =>
      useScrollToMessage({
        findIndex: () => 5,
        findLiveIndex: () => layout.liveIndex,
        scrollerRef: { current: el },
        listRef: { current: { scrollToIndex } as unknown as VirtualizerHandle },
        disableAutoScroll: () => {
          isFollowingTailRef.current = false
        },
        isFollowingTailRef,
        userInteractedAtRef,
        programmaticScrollAtRef: { current: 0 },
      })
    )
    return { el, layout, result, scrollToIndex, isFollowingTailRef, userInteractedAtRef }
  }

  it("should call onFirstSettle exactly once when the loop times out or is aborted without landing", () => {
    const timedOut = renderLoop({ rowMounted: false })
    const onTimeoutSettle = vi.fn()
    act(() => {
      timedOut.result.current.scrollToMessage("msg_target", { onFirstSettle: onTimeoutSettle })
      vi.advanceTimersByTime(1500)
    })

    const wheeled = renderLoop({ rowMounted: false })
    const onAbortSettle = vi.fn()
    act(() => {
      wheeled.result.current.scrollToMessage("msg_target", { onFirstSettle: onAbortSettle })
      vi.advanceTimersByTime(120)
      wheeled.el.dispatchEvent(new Event("wheel"))
      vi.advanceTimersByTime(1500)
    })

    expect({ timeout: onTimeoutSettle.mock.calls, abort: onAbortSettle.mock.calls }).toEqual({
      timeout: [[]],
      abort: [[]],
    })
  })

  it("should scroll to the live index when the window shifts under a running loop", () => {
    const { layout, result, scrollToIndex } = renderLoop({ rowMounted: false })
    act(() => {
      result.current.scrollToMessage("msg_target")
    })
    act(() => {
      layout.liveIndex = 9
      vi.advanceTimersByTime(60)
    })

    expect(scrollToIndex.mock.calls.map((call) => call[0])).toEqual([5, 9])
  })

  it("should stop correcting when the shared gesture stamp is set with no wheel event on the scroller", () => {
    const { el, layout, result, userInteractedAtRef } = renderLoop({ rowMounted: true })
    act(() => {
      result.current.scrollToMessage("msg_target")
    })
    const afterFirstCorrection = el.scrollTop
    act(() => {
      userInteractedAtRef.current = performance.now() + 1
      layout.rowContentTop += 500
      vi.advanceTimersByTime(1500)
    })

    expect({ scrollTop: el.scrollTop, active: result.current.scrollAbortRef.current }).toEqual({
      scrollTop: afterFirstCorrection,
      active: null,
    })
  })

  it("should keep follow disarmed after a correction when follow was re-armed between ticks", () => {
    const { layout, result, isFollowingTailRef } = renderLoop({ rowMounted: true })
    act(() => {
      result.current.scrollToMessage("msg_target")
    })
    act(() => {
      isFollowingTailRef.current = true
      layout.rowContentTop += 500
      vi.advanceTimersByTime(60)
    })

    expect(isFollowingTailRef.current).toBe(false)
  })
})
