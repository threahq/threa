import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useRerenderAt } from "./use-rerender-at"

describe("useRerenderAt", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function countRenders(instant: string) {
    let renders = 0
    renderHook(() => {
      renders++
      useRerenderAt(instant)
    })
    return () => renders
  }

  it("should re-render once when the instant passes and not when it lies beyond the setTimeout ceiling", () => {
    const soon = countRenders(new Date(Date.now() + 60_000).toISOString())
    const farFuture = countRenders(new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString())

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect({ soon: soon(), farFuture: farFuture() }).toEqual({ soon: 2, farFuture: 1 })
  })
})
