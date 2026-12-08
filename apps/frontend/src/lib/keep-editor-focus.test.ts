import { describe, it, expect, vi } from "vitest"
import { keepEditorFocusProps } from "./keep-editor-focus"

/** Build a mousedown-like event whose target/currentTarget we control. */
function mouseEvent(target: Element, currentTarget: Element) {
  return {
    target,
    currentTarget,
    preventDefault: vi.fn(),
  } as unknown as React.MouseEvent<HTMLElement>
}

describe("keepEditorFocusProps", () => {
  it("prevents Radix auto-focus on open and close when enabled", () => {
    const props = keepEditorFocusProps(true)
    const openEvent = { preventDefault: vi.fn() } as unknown as Event
    const closeEvent = { preventDefault: vi.fn() } as unknown as Event

    props.onOpenAutoFocus?.(openEvent)
    props.onCloseAutoFocus?.(closeEvent)

    expect(openEvent.preventDefault).toHaveBeenCalledOnce()
    expect(closeEvent.preventDefault).toHaveBeenCalledOnce()
  })

  it("keeps editor focus when a button inside the popover is pressed", () => {
    const content = document.createElement("div")
    const button = document.createElement("button")
    content.appendChild(button)

    const event = mouseEvent(button, content)
    keepEditorFocusProps(true).onMouseDown?.(event)

    expect(event.preventDefault).toHaveBeenCalledOnce()
  })

  it("should let a native input inside the popover take focus when enabled", () => {
    const content = document.createElement("div")
    const dateInput = document.createElement("input")
    dateInput.type = "date"
    content.appendChild(dateInput)

    const event = mouseEvent(dateInput, content)
    keepEditorFocusProps(true).onMouseDown?.(event)

    expect(event.preventDefault).not.toHaveBeenCalled()
  })
})
