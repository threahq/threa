import { useRef } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, screen } from "@testing-library/react"
import { useKeyboardLift } from "./use-keyboard-lift"

const LAYOUT_HEIGHT = 800

function Pane() {
  const ref = useRef<HTMLDivElement>(null)
  useKeyboardLift(ref, true)
  return (
    <>
      <div ref={ref} data-testid="pane">
        <input aria-label="inside" />
        <input aria-label="also inside" />
      </div>
      <input aria-label="outside" />
    </>
  )
}

function setup({ paneTop = 0, paneBottom = LAYOUT_HEIGHT } = {}) {
  const viewport = Object.assign(new EventTarget(), { height: LAYOUT_HEIGHT, offsetTop: 0 })
  Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true })
  Object.defineProperty(window, "innerHeight", { value: LAYOUT_HEIGHT, configurable: true })
  render(<Pane />)
  const pane = screen.getByTestId("pane")
  vi.spyOn(pane, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, paneTop, 390, paneBottom - paneTop))
  return {
    lift: () => pane.style.paddingBottom,
    keyboard: (height: number, offsetTop = 0) =>
      act(() => {
        Object.assign(viewport, { height, offsetTop })
        viewport.dispatchEvent(new Event("resize"))
      }),
  }
}

describe("useKeyboardLift", () => {
  afterEach(cleanup)

  it("should lift by what the keyboard covers, less what iOS has panned, and drop when it closes", () => {
    const { lift, keyboard } = setup()
    const seen = [lift()]
    act(() => screen.getByLabelText("inside").focus())
    for (const [height, offsetTop] of [
      [500, 0],
      [500, 120],
      [500, 300],
      [LAYOUT_HEIGHT, 0],
    ]) {
      keyboard(height, offsetTop)
      seen.push(lift())
    }
    expect(seen).toEqual(["", "300px", "180px", "", ""])
  })

  it("should not lift where the app already shrank above the keyboard", () => {
    const { lift, keyboard } = setup({ paneBottom: 500 })
    act(() => screen.getByLabelText("inside").focus())
    keyboard(500)
    expect(lift()).toBe("")
  })

  it("should wait for iOS to pan a pane that sits wholly behind the keyboard into view", () => {
    const { lift, keyboard } = setup({ paneTop: 450 })
    act(() => screen.getByLabelText("inside").focus())
    keyboard(400)
    const behind = lift()
    keyboard(400, 200)
    expect({ behind, panned: lift() }).toEqual({ behind: "", panned: "200px" })
  })

  it("should not lift for a field outside the pane, or once focus leaves", () => {
    const { lift, keyboard } = setup()
    act(() => screen.getByLabelText("outside").focus())
    keyboard(500)
    const outside = lift()
    act(() => screen.getByLabelText("inside").focus())
    const inside = lift()
    act(() => screen.getByLabelText("inside").blur())
    expect({ outside, inside, blurred: lift() }).toEqual({ outside: "", inside: "300px", blurred: "" })
  })

  it("should hold the lift while focus moves between two fields in the pane", () => {
    const { lift, keyboard } = setup()
    act(() => screen.getByLabelText("inside").focus())
    keyboard(500)
    const duringMove: string[] = []
    const record = () => duringMove.push(lift())
    document.addEventListener("focusout", record)
    act(() => screen.getByLabelText("also inside").focus())
    document.removeEventListener("focusout", record)
    expect({ duringMove, after: lift() }).toEqual({ duringMove: ["300px"], after: "300px" })
  })
})
