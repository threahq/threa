import { describe, expect, it } from "vitest"
import { renderHook } from "@testing-library/react"
import { useBoardRevealLatch } from "./use-board-reveal-latch"

describe("useBoardRevealLatch", () => {
  it("holds the first paint until ready, then latches so a later cold rail can't un-paint", () => {
    const { result, rerender } = renderHook(({ ready, posts, ws }) => useBoardRevealLatch(ready, posts, ws), {
      initialProps: { ready: false, posts: true, ws: "ws_1" },
    })
    expect(result.current).toBe(false)
    rerender({ ready: true, posts: true, ws: "ws_1" })
    expect(result.current).toBe(true)
    rerender({ ready: false, posts: true, ws: "ws_1" })
    expect(result.current).toBe(true)
  })

  it("does not latch on a ready state observed with no posts, and re-gates when posts arrive cold", () => {
    const { result, rerender } = renderHook(({ ready, posts, ws }) => useBoardRevealLatch(ready, posts, ws), {
      initialProps: { ready: true, posts: false, ws: "ws_1" },
    })
    expect(result.current).toBe(true)

    rerender({ ready: false, posts: true, ws: "ws_1" })
    expect(result.current).toBe(false)

    rerender({ ready: true, posts: true, ws: "ws_1" })
    expect(result.current).toBe(true)
    rerender({ ready: false, posts: true, ws: "ws_1" })
    expect(result.current).toBe(true)
  })
})
