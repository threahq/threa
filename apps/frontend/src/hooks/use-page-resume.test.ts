import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { usePageResume } from "./use-page-resume"

let visibilityState: DocumentVisibilityState = "visible"
const originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState")

function setVisibility(state: DocumentVisibilityState) {
  visibilityState = state
  document.dispatchEvent(new Event("visibilitychange"))
}

function blurWindow() {
  window.dispatchEvent(new Event("blur"))
}

function focusWindow() {
  window.dispatchEvent(new Event("focus"))
}

function pageHide() {
  window.dispatchEvent(new Event("pagehide"))
}

function pageShow(persisted: boolean) {
  const event = new Event("pageshow")
  Object.defineProperty(event, "persisted", { value: persisted, configurable: true })
  window.dispatchEvent(event)
}

describe("usePageResume", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    visibilityState = "visible"
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    })
  })

  afterEach(() => {
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    if (originalVisibilityState) {
      Object.defineProperty(document, "visibilityState", originalVisibilityState)
    } else {
      Reflect.deleteProperty(document, "visibilityState")
    }
  })

  it("does not fire when hide is shorter than the threshold", () => {
    const onResume = vi.fn()
    renderHook(() => usePageResume(onResume, 10_000))

    act(() => {
      setVisibility("hidden")
      vi.advanceTimersByTime(5_000)
      setVisibility("visible")
    })

    expect(onResume).not.toHaveBeenCalled()
  })

  it("fires exactly once when hide meets the threshold", () => {
    const onResume = vi.fn()
    renderHook(() => usePageResume(onResume, 10_000))

    act(() => {
      setVisibility("hidden")
      vi.advanceTimersByTime(10_500)
      setVisibility("visible")
    })

    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it("fires when the window regains focus after a long blur (desktop app-switch)", () => {
    const onResume = vi.fn()
    renderHook(() => usePageResume(onResume, 10_000))

    act(() => {
      blurWindow()
      vi.advanceTimersByTime(12_000)
      focusWindow()
    })

    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it("resumes exactly once when a tab switch fires both visibility and focus events", () => {
    const onResume = vi.fn()
    renderHook(() => usePageResume(onResume, 10_000))

    act(() => {
      setVisibility("hidden")
      blurWindow()
      vi.advanceTimersByTime(12_000)
      setVisibility("visible")
      focusWindow()
    })

    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it("fires when the page is restored from bfcache after a long freeze (app reopen)", () => {
    const onResume = vi.fn()
    renderHook(() => usePageResume(onResume, 10_000))

    act(() => {
      pageHide()
      vi.advanceTimersByTime(12_000)
      pageShow(true)
    })

    expect(onResume).toHaveBeenCalledTimes(1)
  })
})
