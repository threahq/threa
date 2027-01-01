import { createRef, type RefObject } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render } from "@testing-library/react"
import { Virtualizer, type VirtualizerHandle } from "virtua"
import { fakeElementSizes } from "@/test/fake-element-sizes"

function list(
  scrollRef: RefObject<HTMLDivElement | null>,
  keys: readonly string[],
  anchorKey?: string,
  listRef?: RefObject<VirtualizerHandle | null>
) {
  return (
    <div ref={scrollRef}>
      <Virtualizer ref={listRef} scrollRef={scrollRef} itemKeys={keys} anchorKey={anchorKey}>
        {keys.map((key) => (
          <div key={key}>{key}</div>
        ))}
      </Virtualizer>
    </div>
  )
}

describe("anchored joins", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("should make room for every join when several land before the browser reports a scroll", async () => {
    const scrollRef = createRef<HTMLDivElement>()
    const { rerender } = render(list(scrollRef, ["a", "b"]))
    await act(async () => {})
    rerender(list(scrollRef, ["new-1", "a", "b"], "a"))
    const room = scrollRef.current!.scrollTop
    expect(room).toBeGreaterThan(0)

    rerender(list(scrollRef, ["new-2", "new-1", "a", "b"], "a"))
    expect(scrollRef.current!.scrollTop).toBe(room * 2)

    rerender(list(scrollRef, ["a", "b"], "a"))
    expect(scrollRef.current!.scrollTop).toBe(0)
  })

  it("should stay on the row it scrolled to when rows join above before the scroll settles", async () => {
    const { measure, settle } = fakeElementSizes()
    const scrollRef = createRef<HTMLDivElement>()
    const listRef = createRef<VirtualizerHandle>()
    const rows = Array.from({ length: 10 }, (_, i) => `row-${i}`)
    const { rerender, getByText } = render(list(scrollRef, rows, undefined, listRef))
    const scroller = scrollRef.current!
    await act(async () => {})
    await act(async () => measure(scroller, 200))
    await settle(scroller, 100)
    await act(async () => listRef.current!.scrollToIndex(6))
    await settle(scroller, 100)
    expect(scroller.scrollTop).toBe(600)

    rerender(list(scrollRef, ["new-2", "new-1", ...rows], "row-6", listRef))
    await act(async () => measure(getByText("row-7").parentElement!, 101))

    expect(scroller.scrollTop).toBe(listRef.current!.getItemOffset(8))

    rerender(list(scrollRef, ["new-2", "new-1", ...rows.slice(0, 5)], "row-4", listRef))
    const place = scroller.scrollTop
    await act(async () => measure(getByText("row-4").parentElement!, 101))

    expect(scroller.scrollTop).toBe(place)
  })
})
