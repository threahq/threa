import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, renderHook } from "@testing-library/react"
import type { VirtualizerHandle } from "virtua"
import { useScrollToRow } from "./use-scroll-to-row"

describe("useScrollToRow", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  function renderRows(rowKeys: string[]) {
    const scrollToIndex = vi.fn()
    const listRef = { current: { scrollToIndex } as unknown as VirtualizerHandle }
    const { result, rerender } = renderHook(({ rowKeys }) => useScrollToRow(listRef, rowKeys), {
      initialProps: { rowKeys },
    })
    return {
      scrollTo: (index: number) => result.current(index),
      load: (rowKeys: string[]) => rerender({ rowKeys }),
      aims: () => scrollToIndex.mock.calls.map(([index]) => index),
    }
  }

  it("should follow the row when older rows load above it before the scroll is painted", () => {
    const rows = renderRows(["c", "d", "e"])
    rows.scrollTo(1)
    rows.load(["a", "b", "c", "d", "e"])
    rows.load(["z", "a", "b", "c", "d", "e"])

    expect(rows.aims()).toEqual([1, 3, 4])
  })

  it("should leave the view alone when rows load after the scroll is painted, land below the row or replace it", () => {
    const painted = renderRows(["c", "d", "e"])
    painted.scrollTo(1)
    vi.advanceTimersToNextFrame()
    painted.load(["a", "b", "c", "d", "e"])

    const below = renderRows(["c", "d", "e"])
    below.scrollTo(1)
    below.load(["c", "d", "e", "f"])

    const replaced = renderRows(["c", "d", "e"])
    replaced.scrollTo(1)
    replaced.load(["x", "y"])

    expect({ painted: painted.aims(), below: below.aims(), replaced: replaced.aims() }).toEqual({
      painted: [1],
      below: [1],
      replaced: [1],
    })
  })
})
