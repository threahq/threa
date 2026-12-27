import { describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import type { VirtualizerHandle } from "virtua"
import { BoardNewAbove } from "./board-new-above"

const ROW_PX = 300
const SCREEN_PX = 600
const ROWS = ["h:Today", "n1", "n2", "n3", "a", "b", "c"].map((key) => ({
  key,
  place: key.startsWith("h:") ? null : key,
}))

function mount(initial: string[], firstOnScreen: string) {
  const scroller = document.createElement("div")
  Object.defineProperty(scroller, "clientHeight", { value: SCREEN_PX })
  const scrollTo = (key: string, by = 0) => {
    scroller.scrollTop = ROWS.findIndex((row) => row.key === key) * ROW_PX + by
    scroller.dispatchEvent(new Event("scroll"))
  }
  scrollTo(firstOnScreen)
  const list = {
    getItemOffset: (index: number) => index * ROW_PX,
    getItemSize: () => ROW_PX,
  } as unknown as VirtualizerHandle
  const onJump = vi.fn()
  let arrive: (id: string) => void
  function Harness() {
    const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set(initial))
    const [dismissed, setDismissed] = useState(false)
    arrive = (id) => {
      setUnseen((ids) => new Set([...ids, id]))
      setDismissed(false)
    }
    return (
      <BoardNewAbove
        unseen={unseen}
        dismissed={dismissed}
        rows={ROWS}
        listRef={{ current: list }}
        scrollerRef={{ current: scroller }}
        onSeen={(ids) => setUnseen((current) => new Set([...current].filter((id) => !ids.includes(id))))}
        onJump={onJump}
        onDismiss={() => setDismissed(true)}
      />
    )
  }
  render(<Harness />)
  return {
    scroller,
    onJump,
    scrollTo: (key: string, by?: number) => act(() => scrollTo(key, by)),
    arrive: (id: string) => act(() => arrive(id)),
  }
}

const pill = () => screen.queryByRole("button", { name: /new$/ })?.textContent ?? null

describe("BoardNewAbove", () => {
  it("should count down as each card's top scrolls into view, and stay gone when they are above again", () => {
    const { scrollTo } = mount(["n1", "n2", "n3"], "a")
    expect(pill()).toBe("3 new")
    expect(screen.getByRole("status")).toHaveTextContent("3 updates above")
    scrollTo("n3", 100)
    expect(pill()).toBe("3 new")
    scrollTo("n3")
    expect(pill()).toBe("2 new")
    scrollTo("n1")
    expect(pill()).toBeNull()
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    scrollTo("b")
    expect(pill()).toBeNull()
  })

  it("should not show for cards that are in view or below", () => {
    mount(["n3", "a", "c"], "n3")
    expect(pill()).toBeNull()
  })

  it("should hide on dismiss without scrolling, until something newer arrives", async () => {
    const user = userEvent.setup()
    const { scroller, arrive, onJump } = mount(["n2"], "a")
    const before = scroller.scrollTop
    await user.click(screen.getByRole("button", { name: "Dismiss new marker" }))
    expect(pill()).toBeNull()
    expect(scroller.scrollTop).toBe(before)
    expect(onJump).not.toHaveBeenCalled()
    arrive("n1")
    expect(pill()).toBe("2 new")
  })

  it("should jump when tapped", async () => {
    const user = userEvent.setup()
    const { onJump } = mount(["n1"], "a")
    await user.click(screen.getByRole("button", { name: "1 new" }))
    expect(onJump).toHaveBeenCalledTimes(1)
  })
})
