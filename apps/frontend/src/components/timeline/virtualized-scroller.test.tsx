import { createRef } from "react"
import { flushSync } from "react-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render } from "@testing-library/react"
import type { VirtualizerHandle } from "virtua"
import { fakeElementSizes } from "@/test/fake-element-sizes"
import { VirtualizedScroller } from "./virtualized-scroller"

describe("VirtualizedScroller", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("should stay on the row it scrolled to when older rows load as a neighbour is measured", async () => {
    const { measure, settle } = fakeElementSizes()
    const scrollerRef = createRef<HTMLDivElement>()
    const listRef = createRef<VirtualizerHandle>()
    const contentRef = createRef<HTMLDivElement>()
    const list = (keys: string[], shift: boolean) => (
      <VirtualizedScroller
        scrollKey="stream"
        items={keys.map((key) => ({ key, node: <p>{key}</p> }))}
        listRef={listRef}
        scrollerRef={scrollerRef}
        contentRef={contentRef}
        registerScroller={(element) => {
          scrollerRef.current = element
        }}
        shift={shift}
        isInitialSettling={false}
        onScroll={() => {}}
        hasRenderedContent
      />
    )
    const loaded = Array.from({ length: 10 }, (_, i) => `loaded-${i}`)
    const older = Array.from({ length: 5 }, (_, i) => `older-${i}`)
    const { rerender, getByText } = render(list(loaded, false))
    const scroller = scrollerRef.current!
    await act(async () => {})
    await act(async () => measure(scroller, 200))
    await settle(scroller, 100)
    await act(async () => listRef.current!.scrollToIndex(6))
    await settle(scroller, 100)
    expect(scroller.scrollTop).toBe(600)

    await act(async () => {
      measure(getByText("loaded-9").parentElement!.parentElement!, 101)
      flushSync(() => rerender(list([...older, ...loaded], true)))
    })
    await act(async () => void scroller.dispatchEvent(new Event("scroll")))

    expect(scroller.scrollTop).toBe(listRef.current!.getItemOffset(6 + older.length))
  })
})
