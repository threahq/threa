import { describe, it, expect } from "vitest"
import { isClearInboxShortcutEvent, resolveClearInboxTargetStreamId } from "./inbox-clear-shortcut"

function keydownOn(target: HTMLElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, "target", { value: target })
  return event
}

describe("isClearInboxShortcutEvent", () => {
  it("matches a plain E on a non-editable target", () => {
    const event = keydownOn(document.body)
    expect(isClearInboxShortcutEvent(event, "e")).toBe(true)
  })

  it("rejects a held modifier", () => {
    const event = keydownOn(document.body, { ctrlKey: true })
    expect(isClearInboxShortcutEvent(event, "e")).toBe(false)
  })

  it.each(["INPUT", "TEXTAREA", "SELECT"] as const)("rejects a focused <%s>", (tag) => {
    const el = document.createElement(tag)
    const event = keydownOn(el)
    expect(isClearInboxShortcutEvent(event, "e")).toBe(false)
  })

  it("rejects a target inside an open dialog", () => {
    const dialog = document.createElement("div")
    dialog.setAttribute("role", "dialog")
    const child = document.createElement("div")
    dialog.appendChild(child)
    document.body.appendChild(dialog)
    const event = keydownOn(child)
    expect(isClearInboxShortcutEvent(event, "e")).toBe(false)
    dialog.remove()
  })
})

describe("resolveClearInboxTargetStreamId", () => {
  const isInInbox = (streamId: string) => streamId === "stream_inbox" || streamId === "stream_hover"

  it("prefers the hovered row when it's still in the Inbox", () => {
    expect(
      resolveClearInboxTargetStreamId({ hoveredStreamId: "stream_hover", activeStreamId: "stream_inbox", isInInbox })
    ).toBe("stream_hover")
  })

  it("ignores a stale hover target that's no longer in the Inbox, falling back to the open stream", () => {
    const isInInboxOnlyActive = (streamId: string) => streamId === "stream_inbox"
    expect(
      resolveClearInboxTargetStreamId({
        hoveredStreamId: "stream_stale_hover",
        activeStreamId: "stream_inbox",
        isInInbox: isInInboxOnlyActive,
      })
    ).toBe("stream_inbox")
  })
})
