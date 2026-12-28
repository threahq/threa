import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ANCHOR_LOAD_MAX_MS, useAnchorLoad } from "./use-anchor-load"

describe("useAnchorLoad", () => {
  const opening = {}
  let generation = 0
  let answer: (result: boolean | "superseded") => void = () => {}
  const exitJumpMode = vi.fn()
  const jumpToEvent = vi.fn(() => {
    generation++
    return new Promise<boolean | "superseded">((resolve) => (answer = resolve))
  })
  const cancelPendingJump = vi.fn((expected?: number) => {
    if (expected === undefined || expected === generation) generation++
  })
  const currentJumpGeneration = () => generation

  const load = () => {
    const rendered = renderHook(
      (props: { opening: object }) =>
        useAnchorLoad({ ...props, jumpToEvent, exitJumpMode, cancelPendingJump, currentJumpGeneration }),
      { initialProps: { opening } }
    )
    act(() => rendered.result.current.startAnchorLoad("msg_far"))
    return rendered
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    generation = 0
  })
  afterEach(() => vi.useRealTimers())

  it.each([false, "superseded"] as const)("fails when the history answers %s", async (result) => {
    const rendered = load()
    expect(rendered.result.current.anchorLoad).toBe("loading")
    await act(async () => answer(result))
    expect(rendered.result.current.anchorLoad).toBe("failed")
    act(() => rendered.result.current.startAnchorLoad("msg_far"))
    expect(jumpToEvent).toHaveBeenCalledTimes(1)
  })

  it("stops waiting for a slow answer, so a late window cannot replace the timeline", () => {
    const rendered = load()
    const started = generation
    act(() => vi.advanceTimersByTime(ANCHOR_LOAD_MAX_MS))
    expect(rendered.result.current.anchorLoad).toBe("failed")
    expect(generation).toBeGreaterThan(started)
  })

  it("leaves a newer jump alone when it gives up", () => {
    const rendered = load()
    void jumpToEvent()
    const newer = generation
    act(() => rendered.result.current.giveUpAnchorLoad())
    expect({ generation, exits: exitJumpMode.mock.calls.length }).toEqual({ generation: newer, exits: 0 })
  })

  it("starts clean for the next stream opening", () => {
    const rendered = load()
    const started = generation
    rendered.rerender({ opening: {} })
    expect(rendered.result.current.anchorLoad).toBe("idle")
    expect(generation).toBeGreaterThan(started)
  })
})
