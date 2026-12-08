import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import { __resetCollapseCacheForTests } from "./collapse-cache"
import { CollapsibleBody } from "./collapsible-body"
import { MarkdownBlockProvider, useIsInsideCollapsibleBlock, useMarkdownBlockContext } from "./markdown-block-context"

function ScopeProbe({ label }: { label: string }) {
  const scope = useMarkdownBlockContext()
  return <span>{`${label}:${scope?.messageId ?? "none"}`}</span>
}

function NestedProbe() {
  return <span>{`nested:${useIsInsideCollapsibleBlock()}`}</span>
}

function captureResizeObservers() {
  const callbacks: Array<() => void> = []
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        callbacks.push(callback)
      }
      observe() {}
      disconnect() {}
    }
  )
  return () => act(() => callbacks.forEach((callback) => callback()))
}

describe("CollapsibleBody trailing content", () => {
  beforeEach(() => {
    __resetCollapseCacheForTests()
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1000)
    const realComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      const style = realComputedStyle(el)
      return new Proxy(style, {
        get: (target, prop) => {
          if (prop === "lineHeight") return "20px"
          const value = Reflect.get(target, prop)
          return typeof value === "function" ? value.bind(target) : value
        },
      })
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("folds attachments and previews inside the clamp, outside the message's block scope", async () => {
    const user = userEvent.setup()
    render(
      <MarkdownBlockProvider messageId="msg_1">
        <CollapsibleBody
          kind="message"
          content="long body"
          collapseAtHeight={420}
          collapseToHeight={240}
          trailing={<ScopeProbe label="preview" />}
        >
          <ScopeProbe label="body" />
        </CollapsibleBody>
      </MarkdownBlockProvider>
    )

    const clamp = screen.getByText("body:msg_1").parentElement!
    expect(clamp.style.maxHeight).toBe("240px")
    expect(clamp).toContainElement(screen.getByText("preview:none"))

    await user.click(screen.getByRole("button", { name: "Show more" }))
    expect(clamp.style.maxHeight).toBe("")
    expect(screen.getByRole("button", { name: "Collapse" })).toHaveAttribute("aria-expanded", "true")
  })

  it("should keep the fold when a link inside the collapsed body is clicked", async () => {
    const user = userEvent.setup()
    render(
      <MarkdownBlockProvider messageId="msg_1">
        <CollapsibleBody kind="message" content="long body" collapseAtHeight={420} collapseToHeight={240}>
          <a href="#mention" onClick={(event) => event.preventDefault()}>
            @ariadne
          </a>
        </CollapsibleBody>
      </MarkdownBlockProvider>
    )

    await user.click(screen.getByRole("link", { name: "@ariadne" }))

    expect({
      clamp: screen.getByRole("link", { name: "@ariadne" }).parentElement!.style.maxHeight,
      toggle: screen.getByRole("button", { name: "Show more" }).getAttribute("aria-expanded"),
    }).toEqual({ clamp: "240px", toggle: "false" })
  })

  it("takes over nested folds while a run clamps the body", () => {
    const group = { collapsed: true, toggleLabel: null, onToggle: () => {} }
    render(
      <MarkdownBlockProvider messageId="msg_1">
        <CollapsibleBody
          kind="message"
          content="long body"
          collapseAtHeight={2000}
          collapseToHeight={240}
          group={group}
        >
          <NestedProbe />
        </CollapsibleBody>
      </MarkdownBlockProvider>
    )

    expect(screen.getByText("nested:true")).toBeInTheDocument()
  })

  it("releases the fold when the body itself shrinks under the threshold", () => {
    const resize = captureResizeObservers()
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(450)
    render(
      <MarkdownBlockProvider messageId="msg_1">
        <CollapsibleBody kind="message" content="body" collapseAtHeight={420} collapseToHeight={240}>
          <span>body</span>
        </CollapsibleBody>
      </MarkdownBlockProvider>
    )
    expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument()

    height.mockReturnValue(200)
    resize()

    expect(screen.queryByRole("button", { name: /Collapse|Show more/ })).not.toBeInTheDocument()
  })

  it("links a folded message, not a folded description, to the long message setting", () => {
    render(
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <SettingsProvider>
          <MarkdownBlockProvider messageId="msg_1">
            <CollapsibleBody kind="message" content="message" collapseAtHeight={420} collapseToHeight={240}>
              <span>message</span>
            </CollapsibleBody>
            <CollapsibleBody kind="description" content="description" threshold={3}>
              <span>description</span>
            </CollapsibleBody>
          </MarkdownBlockProvider>
        </SettingsProvider>
      </MemoryRouter>
    )

    expect({
      toggles: screen.getAllByRole("button", { name: "Show more" }).length,
      links: screen.getAllByRole("link").map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")]),
    }).toEqual({
      toggles: 2,
      links: [["Long message settings", "/w/ws_1/s/stream_1?settings=messages&setting=message-collapse"]],
    })
  })
})
