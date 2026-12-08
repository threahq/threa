import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import { MessageContextMenu } from "./message-context-menu"
import type { MessageActionContext } from "./message-actions"

function createContext(overrides: Partial<MessageActionContext> = {}): MessageActionContext {
  return {
    contentMarkdown: "Hello world",
    actorType: "user",
    getReplyUrl: () => "/panel/draft:stream_1:msg_1",
    ...overrides,
  }
}

function renderMenu(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

describe("MessageContextMenu", () => {
  it("should show trace option for persona messages with sessionId", async () => {
    const user = userEvent.setup()
    renderMenu(
      <MessageContextMenu
        context={createContext({
          actorType: "persona",
          sessionId: "session_123",
          getTraceUrl: () => "/trace/session_123",
        })}
      />
    )

    await user.click(screen.getByRole("button", { name: "Message actions" }))

    const traceLink = screen.getByText("Show trace and sources").closest("a")
    expect(traceLink).toHaveAttribute("href", "/trace/session_123")
  })

  it("should show edit and delete actions for own messages", async () => {
    const user = userEvent.setup()
    renderMenu(
      <MessageContextMenu
        context={createContext({
          authorId: "member_1",
          currentUserId: "member_1",
          onEdit: () => {},
          onDelete: () => {},
        })}
      />
    )

    await user.click(screen.getByRole("button", { name: "Message actions" }))

    expect(screen.getByText("Edit message")).toBeInTheDocument()
    expect(screen.getByText("Delete message")).toBeInTheDocument()
  })

  it("should not show edit or delete actions for other members' messages", async () => {
    const user = userEvent.setup()
    renderMenu(
      <MessageContextMenu
        context={createContext({
          authorId: "member_other",
          currentUserId: "member_1",
        })}
      />
    )

    await user.click(screen.getByRole("button", { name: "Message actions" }))

    expect(screen.queryByText("Edit message")).not.toBeInTheDocument()
    expect(screen.queryByText("Delete message")).not.toBeInTheDocument()
  })
})

describe("MessageContextMenu — settings shortcuts", () => {
  function renderInWorkspace(context: MessageActionContext) {
    return render(
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <SettingsProvider>
          <MessageContextMenu context={context} />
        </SettingsProvider>
      </MemoryRouter>
    )
  }

  it("links a long message with previews to the setting behind each", async () => {
    const user = userEvent.setup()
    renderInWorkspace(createContext({ isLongMessage: () => true, hasLinkPreviews: true, hasCodeBlocks: () => true }))

    await user.click(screen.getByRole("button", { name: "Message actions" }))

    expect({
      long: screen.getByRole("menuitem", { name: "Long message settings" }).getAttribute("href"),
      previews: screen.getByRole("menuitem", { name: "Link preview settings" }).getAttribute("href"),
      code: screen.getByRole("menuitem", { name: "Code block settings" }).getAttribute("href"),
    }).toEqual({
      long: "/w/ws_1/s/stream_1?settings=messages&setting=message-collapse",
      previews: "/w/ws_1/s/stream_1?settings=messages&setting=link-preview-count",
      code: "/w/ws_1/s/stream_1?settings=messages&setting=code-collapse",
    })
  })
})
