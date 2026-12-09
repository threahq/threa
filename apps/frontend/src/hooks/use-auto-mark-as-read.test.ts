import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook as baseRenderHook, act } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { useAutoMarkAsRead } from "./use-auto-mark-as-read"
import { ReadCommitQueue, ReadCommitQueueContext } from "@/sync/read-commit-queue"
import * as useUnreadCountsModule from "./use-unread-counts"
import * as useMobileModule from "./use-mobile"
import * as usePointerModule from "./use-pointer"

const mockMarkAsRead = vi.fn()

// The hook reports into the workspace ReadCommitQueue; give every render a
// real queue wired straight to the markAsRead mock so the tests exercise the
// actual debounce/flush pipeline.
let queue: ReadCommitQueue
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ReadCommitQueueContext.Provider, { value: queue }, children)
const renderHook: typeof baseRenderHook = (cb, opts) => baseRenderHook(cb, { wrapper, ...opts })

let unreadCount = 1
let activityCount = 0
let hasFocus = true
let visibilityState: DocumentVisibilityState = "visible"
// Device shape — drives the phone-like focus relaxation. Defaults are a desktop
// (fine pointer, wide viewport): focus is required. Touch/tablet tests flip these.
let isMobileViewport = false
let isCoarsePointer = false

const originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState")

function restoreProperty(target: object, key: PropertyKey, descriptor?: PropertyDescriptor) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor)
    return
  }
  Reflect.deleteProperty(target, key)
}

async function commitDebounced() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500)
  })
}

describe("useAutoMarkAsRead", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockMarkAsRead.mockReset()
    vi.useFakeTimers()

    unreadCount = 1
    activityCount = 0
    hasFocus = true
    visibilityState = "visible"
    isMobileViewport = false
    isCoarsePointer = false

    queue = new ReadCommitQueue({
      commitRef: {
        current: async (streamId, lastEventId, opts) => {
          mockMarkAsRead(streamId, lastEventId, opts)
          return { applied: true }
        },
      },
    })

    vi.spyOn(useMobileModule, "useIsMobile").mockImplementation(() => isMobileViewport)
    vi.spyOn(usePointerModule, "useCoarsePointer").mockImplementation(() => isCoarsePointer)

    vi.spyOn(useUnreadCountsModule, "useStreamUnreadState").mockImplementation(() => ({
      unreadCount,
      activityCount,
      inInbox: unreadCount > 0,
    }))

    vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus)

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    })
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    queue.dispose()
    vi.useRealTimers()
    vi.restoreAllMocks()

    restoreProperty(document, "visibilityState", originalVisibilityState)
  })

  it("marks the stream as read when the page is visible and focused", () => {
    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_123", "event_123", { partial: false })
  })

  it("does not mark the stream as read while the tab is visible but the window is unfocused", () => {
    hasFocus = false

    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).not.toHaveBeenCalled()
  })

  it("marks read on a phone-like device (coarse + narrow) that is visible but reports no focus", () => {
    // Mobile browsers / installed PWAs routinely report `document.hasFocus()` ===
    // false while the page is the foreground the user is looking at (and the
    // resume `focus` event often never fires). On a phone-like device, visible
    // must be enough — otherwise auto-mark wedges off and a stream the user is
    // clearly reading stays unread (a persisted mark-unread divider stuck red
    // across a cold app resume).
    hasFocus = false
    isMobileViewport = true
    isCoarsePointer = true

    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_123", "event_123", { partial: false })
  })

  it("does NOT mark read on a coarse-but-wide device (tablet / iPad split view) while unfocused", () => {
    // A coarse pointer alone is not "phone-like": an iPad in Split View / Stage
    // Manager is coarse but wide, and an unfocused pane there means the user is
    // working in the OTHER app — exactly the false-positive the focus gate
    // exists to prevent. The relaxation requires BOTH coarse and a phone-width
    // viewport, so a wide coarse device stays focus-gated.
    hasFocus = false
    isCoarsePointer = true
    isMobileViewport = false

    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).not.toHaveBeenCalled()
  })

  it("waits until the tab is visible and focused again before sending the read event", () => {
    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))

    act(() => {
      vi.advanceTimersByTime(250)
      visibilityState = "hidden"
      hasFocus = false
      document.dispatchEvent(new Event("visibilitychange"))
      window.dispatchEvent(new Event("blur"))
    })

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).not.toHaveBeenCalled()

    act(() => {
      visibilityState = "visible"
      document.dispatchEvent(new Event("visibilitychange"))
    })

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).not.toHaveBeenCalled()

    act(() => {
      hasFocus = true
      window.dispatchEvent(new Event("focus"))
    })

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_123", "event_123", { partial: false })
  })

  it("passes partial through so a mid-window read does not zero the badge", () => {
    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123", { partial: true }))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_123", "event_123", { partial: true })
  })

  it("flushes a pending mark when the stream switches mid-debounce (glance triage)", () => {
    // The frontier counted the rows as seen; the debounce is network
    // coalescing, not a dwell requirement. Switching away inside the window
    // must commit the old stream's mark — dropping it left glanced streams
    // unread on the server while the local viewing-pin showed them read.
    const { rerender } = renderHook(({ streamId, lastEventId }) => useAutoMarkAsRead("ws_123", streamId, lastEventId), {
      initialProps: { streamId: "stream_a", lastEventId: "event_a" },
    })

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(mockMarkAsRead).not.toHaveBeenCalled()

    rerender({ streamId: "stream_b", lastEventId: "event_b" })
    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_a", "event_a", { partial: false })

    // The new stream's own mark still debounces normally.
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(mockMarkAsRead).toHaveBeenLastCalledWith("stream_b", "event_b", { partial: false })
    expect(mockMarkAsRead).toHaveBeenCalledTimes(2)
  })

  it("does NOT flush when attention drops mid-debounce (blur still cancels)", () => {
    renderHook(() => useAutoMarkAsRead("ws_123", "stream_a", "event_a"))

    act(() => {
      vi.advanceTimersByTime(250)
      visibilityState = "hidden"
      hasFocus = false
      document.dispatchEvent(new Event("visibilitychange"))
      window.dispatchEvent(new Event("blur"))
    })

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(mockMarkAsRead).not.toHaveBeenCalled()
  })

  it("heals an undismissable activity at the watermark when no frontier advance exists (born-read member_added)", () => {
    // Being added to a stream born-reads the member_added event — the watermark
    // IS the tail, so the frontier never advances and lastEventId stays
    // undefined. The MEMBER_ADDED activity row still lights the sidebar, and
    // its only dismissal is the mark this hook fires. The heal anchors the
    // mark at the watermark itself: monotonic no-op advance, activity clear
    // runs. Partial, so nothing is optimistically zeroed.
    unreadCount = 0
    activityCount = 1

    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", undefined, { readPointerEventId: "event_watermark" }))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).toHaveBeenCalledWith("stream_123", "event_watermark", { partial: true })
  })

  it("should flush the pending mark when the pane becomes covered mid-debounce", () => {
    const { rerender } = renderHook(
      ({ enabled, covered }) => useAutoMarkAsRead("ws_123", "stream_123", "event_123", { enabled, covered }),
      { initialProps: { enabled: true, covered: false } }
    )

    act(() => {
      vi.advanceTimersByTime(250)
    })
    expect(mockMarkAsRead).not.toHaveBeenCalled()

    rerender({ enabled: false, covered: true })

    expect(mockMarkAsRead.mock.calls).toEqual([["stream_123", "event_123", { partial: false }]])
  })

  it("should re-fire the committed mark when an activity arrives while the frontier is unchanged", async () => {
    const { rerender } = renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", "event_123"))
    await commitDebounced()

    unreadCount = 0
    activityCount = 1
    rerender()
    await commitDebounced()

    expect(mockMarkAsRead.mock.calls).toEqual([
      ["stream_123", "event_123", { partial: false }],
      ["stream_123", "event_123", { partial: false }],
    ])
  })

  it("should re-fire the committed mark when a partial read becomes full at the same event", async () => {
    const { rerender } = renderHook(
      ({ partial }) => useAutoMarkAsRead("ws_123", "stream_123", "event_123", { partial }),
      { initialProps: { partial: true } }
    )
    await commitDebounced()

    rerender({ partial: false })
    await commitDebounced()

    expect(mockMarkAsRead.mock.calls).toEqual([
      ["stream_123", "event_123", { partial: true }],
      ["stream_123", "event_123", { partial: false }],
    ])
  })

  it("should commit one stream:read on a fully-read open with nothing elevated, and again when the stream is reopened", async () => {
    unreadCount = 0
    activityCount = 0
    const { rerender } = renderHook(({ streamId }) => useAutoMarkAsRead("ws_123", streamId, `${streamId}_tail`), {
      initialProps: { streamId: "stream_a" },
    })
    await commitDebounced()

    rerender({ streamId: "stream_b" })
    await commitDebounced()
    rerender({ streamId: "stream_a" })
    await commitDebounced()

    expect(mockMarkAsRead.mock.calls).toEqual([
      ["stream_a", "stream_a_tail", { partial: false }],
      ["stream_b", "stream_b_tail", { partial: false }],
      ["stream_a", "stream_a_tail", { partial: false }],
    ])
  })

  it("does NOT heal while real unread remains — the frontier path owns that mark", () => {
    unreadCount = 2
    activityCount = 1

    renderHook(() => useAutoMarkAsRead("ws_123", "stream_123", undefined, { readPointerEventId: "event_watermark" }))

    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(mockMarkAsRead).not.toHaveBeenCalled()
  })
})
