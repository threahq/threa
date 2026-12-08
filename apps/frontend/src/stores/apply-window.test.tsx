import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { renderHook, act } from "@testing-library/react"
import {
  beginApplyWindow,
  endApplyWindow,
  isApplyWindowOpen,
  resetApplyWindow,
  trackPendingRead,
  trackRead,
  useBatchedValue,
  whenReadsSettled,
} from "./apply-window"

describe("apply window gate", () => {
  beforeEach(() => {
    resetApplyWindow()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetApplyWindow()
  })

  it("refcounts begin/end so nested windows stay open until the last close", () => {
    expect(isApplyWindowOpen()).toBe(false)
    beginApplyWindow()
    beginApplyWindow()
    expect(isApplyWindowOpen()).toBe(true)
    endApplyWindow()
    expect(isApplyWindowOpen()).toBe(true)
    endApplyWindow()
    expect(isApplyWindowOpen()).toBe(false)
  })
})

describe("useBatchedValue", () => {
  beforeEach(() => {
    resetApplyWindow()
  })

  afterEach(() => {
    resetApplyWindow()
  })

  it("freezes at the pre-window value while open, then releases to the latest on close", () => {
    const { result, rerender } = renderHook(({ value }) => useBatchedValue(value), {
      initialProps: { value: "a" },
    })
    expect(result.current).toBe("a")

    act(() => beginApplyWindow())
    rerender({ value: "b" })
    expect(result.current).toBe("a")
    rerender({ value: "c" })
    expect(result.current).toBe("a")

    act(() => endApplyWindow())
    expect(result.current).toBe("c")
  })

  it("takes the new key's value inside a window instead of holding the previous key's", () => {
    const { result, rerender } = renderHook(({ value, key }) => useBatchedValue(value, key), {
      initialProps: { value: "a1", key: "stream_a" },
    })

    act(() => beginApplyWindow())
    rerender({ value: "b1", key: "stream_b" })
    expect(result.current).toBe("b1")
    rerender({ value: "b2", key: "stream_b" })
    expect(result.current).toBe("b1")

    act(() => endApplyWindow())
    expect(result.current).toBe("b2")
  })
})

describe("whenReadsSettled", () => {
  beforeEach(() => {
    resetApplyWindow()
  })

  afterEach(() => {
    vi.useRealTimers()
    resetApplyWindow()
  })

  async function settles(promise: Promise<void>, withinMs: number): Promise<boolean> {
    return Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), withinMs)),
    ])
  }

  it("waits for a tracked read to release", async () => {
    const release = trackPendingRead()
    const settled = whenReadsSettled()
    expect(await settles(settled, 30)).toBe(false)
    release()
    expect(await settles(settled, 100)).toBe(true)
  })

  it("releases a tracked read when it rejects, and never counts one that throws before starting", async () => {
    let rejectRead!: (error: Error) => void
    const read = trackRead(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectRead = reject
        })
    )
    expect(() =>
      trackRead(() => {
        throw new Error("sync")
      })
    ).toThrow("sync")
    const settled = whenReadsSettled()
    expect(await settles(settled, 30)).toBe(false)
    rejectRead(new Error("read failed"))
    await expect(read).rejects.toThrow("read failed")
    expect(await settles(settled, 100)).toBe(true)
  })

  it("releases on the deadline when a reader never settles", async () => {
    vi.useFakeTimers()
    trackPendingRead()
    let settled = false
    const pending = whenReadsSettled().then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(1_900)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await pending
    expect(settled).toBe(true)
  })
})
