import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@/test"
import { DraftActionDrawer } from "./draft-action-drawer"
import type { DraftActionContext } from "./draft-actions"

const writeText = vi.fn(async () => {})
const onDelete = vi.fn()

function renderDrawer(overrides: Partial<DraftActionContext> = {}) {
  const context: DraftActionContext = {
    contentMarkdown: "**bold** body",
    contentStatus: "ready",
    href: "/w/ws_1/s/stream_1",
    isStashed: true,
    onDelete,
    ...overrides,
  }
  return render(
    <MemoryRouter>
      <DraftActionDrawer open onOpenChange={() => {}} context={context} label="General" preview="bold body" />
    </MemoryRouter>
  )
}

describe("DraftActionDrawer", () => {
  beforeEach(() => {
    writeText.mockClear()
    onDelete.mockClear()
    Object.assign(navigator, { clipboard: { writeText } })
  })

  it("copies the draft's markdown", async () => {
    renderDrawer()

    fireEvent.click(await screen.findByRole("button", { name: "Copy as Markdown" }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("**bold** body"))
  })

  it("disables copy while a sealed draft is still decrypting", async () => {
    renderDrawer({ contentMarkdown: "", contentStatus: "decrypting" })

    expect(await screen.findByRole("button", { name: "Copy as Markdown" })).toBeDisabled()
    expect(writeText).not.toHaveBeenCalled()
  })
})
