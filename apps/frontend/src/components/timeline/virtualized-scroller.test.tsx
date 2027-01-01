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

  async function renderScrolledToRow(row: number) {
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
    await act(async () => listRef.current!.scrollToIndex(row))
    await settle(scroller, 100)
    expect(scroller.scrollTop).toBe(row * 100)
    return {
      scroller,
      loadOlder: () => flushSync(() => rerender(list([...older, ...loaded], true))),
      measureRow: (key: string, height: number) => measure(getByText(key).parentElement!.parentElement!, height),
      scrollToRow: (index: number) => listRef.current!.scrollToIndex(index),
      offsetOf: (key: string) => listRef.current!.getItemOffset([...older, ...loaded].indexOf(key)),
    }
  }

  it("should stay on the row it scrolled to when older rows load as a neighbour is measured", async () => {
    const { scroller, loadOlder, measureRow, offsetOf } = await renderScrolledToRow(6)

    await act(async () => {
      measureRow("loaded-9", 101)
      loadOlder()
    })
    await act(async () => void scroller.dispatchEvent(new Event("scroll")))

    expect(scroller.scrollTop).toBe(offsetOf("loaded-6"))
  })

  it("should stay on the row it scrolled to when older rows are measured before the browser reports the scroll", async () => {
    const { scroller, loadOlder, measureRow, offsetOf } = await renderScrolledToRow(6)

    await act(async () => loadOlder())
    await act(async () => measureRow("older-0", 130))
    await act(async () => void scroller.dispatchEvent(new Event("scroll")))

    expect(scroller.scrollTop).toBe(offsetOf("loaded-6"))
  })

  it("should stay on the row it scrolled to when older rows load before the browser reports that scroll", async () => {
    const { scroller, scrollToRow, loadOlder, offsetOf } = await renderScrolledToRow(2)

    await act(async () => scrollToRow(6))
    await act(async () => loadOlder())
    await act(async () => void scroller.dispatchEvent(new Event("scroll")))

    expect(scroller.scrollTop).toBe(offsetOf("loaded-6"))
  })

  it("should stay at the end when a row above shrinks and the browser clamps the scroll first", async () => {
    const { scroller, measureRow } = await renderScrolledToRow(8)
    const rows = scroller.querySelector<HTMLElement>("[data-timeline-rows] > *")!
    const end = () => Number.parseFloat(rows.style.height) - 200
    let top = scroller.scrollTop
    const landings = new Set<number>()
    Object.defineProperty(scroller, "scrollTop", {
      get: () => (top = Math.min(top, end())),
      set: (next: number) => {
        top = Math.min(next, end())
        landings.add(top)
      },
    })

    await act(async () => measureRow("loaded-0", 50))

    expect(end()).toBe(750)
    expect([...landings]).toEqual([750])
  })
})
