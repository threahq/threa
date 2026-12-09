import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type React from "react"
import { useLongPress } from "./use-long-press"

function touch(x: number, y: number) {
  return { touches: [{ clientX: x, clientY: y }], target: null } as unknown as React.TouchEvent
}

describe("useLongPress pressed feedback", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("never shows pressed for a touch that turns into a scroll", () => {
    const { result } = renderHook(() => useLongPress({ onLongPress: () => {} }))

    act(() => result.current.handlers.onTouchStart(touch(100, 100)))
    act(() => vi.advanceTimersByTime(50))
    expect(result.current.isPressed).toBe(false)
    act(() => result.current.handlers.onTouchMove(touch(100, 140)))
    act(() => vi.advanceTimersByTime(500))

    expect(result.current.isPressed).toBe(false)
  })

  it("shows pressed once the touch is held in place", () => {
    const { result } = renderHook(() => useLongPress({ onLongPress: () => {} }))

    act(() => result.current.handlers.onTouchStart(touch(100, 100)))
    act(() => vi.advanceTimersByTime(200))

    expect(result.current.isPressed).toBe(true)
  })
})
