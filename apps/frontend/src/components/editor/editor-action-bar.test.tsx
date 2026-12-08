import { describe, it, expect, vi, beforeEach } from "vitest"
import { useEffect, useState } from "react"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { TooltipProvider } from "@/components/ui/tooltip"
import { EditorActionBar, type EditorFormatFoot } from "./editor-action-bar"
import * as contextsModule from "@/contexts"

function renderBar(props: Partial<React.ComponentProps<typeof EditorActionBar>> = {}) {
  const editorHandle = {
    focus: vi.fn(),
    focusAfterQuoteReply: vi.fn(),
    insertMention: vi.fn(),
    insertSlash: vi.fn(),
    insertEmoji: vi.fn(),
    openSnippetEditor: vi.fn(),
    insertFiles: vi.fn(() => true),
    insertDroppedLink: vi.fn(),
    cancelPendingInlineUpload: vi.fn(),
    removeAttachmentReferences: vi.fn(),
    insertTranscribedText: vi.fn(),
    setDictationInterim: vi.fn(),
    insertDictationChunk: vi.fn(),
    replaceDictationChunkText: vi.fn(() => true),
    lockDictationChunk: vi.fn(),
    lockAllDictationChunks: vi.fn(),
    getDictationChunkText: vi.fn(() => null),
    getEditor: vi.fn(() => null),
  }

  const onFormatOpenChange = vi.fn()
  const onMobileExpandedChange = vi.fn()
  const onDesktopExpandClick = vi.fn()

  const bar = (override: Partial<React.ComponentProps<typeof EditorActionBar>>) => (
    <TooltipProvider>
      <EditorActionBar
        editorHandle={editorHandle}
        formatOpen={false}
        onFormatOpenChange={onFormatOpenChange}
        onMobileExpandedChange={onMobileExpandedChange}
        onDesktopExpandClick={onDesktopExpandClick}
        trailingContent={<button type="button">Send</button>}
        {...props}
        {...override}
      />
    </TooltipProvider>
  )
  const { rerender } = render(bar({}))

  return {
    editorHandle,
    onFormatOpenChange,
    onMobileExpandedChange,
    onDesktopExpandClick,
    rerender: (override: Partial<React.ComponentProps<typeof EditorActionBar>>) => rerender(bar(override)),
  }
}

describe("EditorActionBar", () => {
  it("supports keyboard activation for the format toggle", async () => {
    const user = userEvent.setup()
    const { onFormatOpenChange } = renderBar({ showExpand: false, showAttach: false })

    const button = screen.getByRole("button", { name: "Formatting" })
    button.focus()
    await user.keyboard("{Enter}")

    expect(onFormatOpenChange).toHaveBeenCalledWith(true)
  })
})

describe("action side", () => {
  describe("folded (phone foot)", () => {
    beforeEach(() => {
      vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
        preferences: { keyboardShortcuts: {} },
        isLoading: false,
      } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    })
    const folded = (): EditorFormatFoot => ({
      chromeId: "composer-a",
      editor: null,
      linkPopoverOpen: false,
      onLinkPopoverOpenChange: vi.fn(),
      sendButton: <button type="button">Send</button>,
    })

    it("acts from the + menu rows without moving focus off the editor, and closes after each row", async () => {
      const user = userEvent.setup()
      const editorEl = document.createElement("div")
      editorEl.contentEditable = "true"
      editorEl.tabIndex = 0
      document.body.appendChild(editorEl)
      editorEl.focus()
      const footMenu = { onAttach: vi.fn(), onOpenAside: vi.fn(), onSchedule: vi.fn(), onOpenDrafts: vi.fn() }
      const onMobileExpandedChange = vi.fn()
      renderBar({ formatFoot: folded(), footMenu, onMobileExpandedChange })

      const rows: Array<[string, () => unknown]> = [
        ["Attach files", () => expect(footMenu.onAttach).toHaveBeenCalled()],
        ["Open an aside", () => expect(footMenu.onOpenAside).toHaveBeenCalled()],
        ["Schedule", () => expect(footMenu.onSchedule).toHaveBeenCalled()],
        ["Drafts", () => expect(footMenu.onOpenDrafts).toHaveBeenCalled()],
        ["Expand editor", () => expect(onMobileExpandedChange).toHaveBeenCalledWith(true)],
      ]
      for (const [name, assertCalled] of rows) {
        await user.click(screen.getByRole("button", { name: "More" }))
        await user.click(screen.getByRole("button", { name }))
        assertCalled()
        expect(screen.queryByTestId("composer-foot-menu")).toBeNull()
        expect(document.activeElement).toBe(editorEl)
      }
      editorEl.remove()
    })

    it("links the + menu to the composer settings and closes on the way there", async () => {
      const user = userEvent.setup()
      render(
        <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
          <contextsModule.SettingsProvider>
            <TooltipProvider>
              <EditorActionBar
                editorHandle={null}
                formatOpen={false}
                onFormatOpenChange={vi.fn()}
                formatFoot={folded()}
                footMenu={{ onAttach: vi.fn() }}
                trailingContent={null}
              />
            </TooltipProvider>
          </contextsModule.SettingsProvider>
        </MemoryRouter>
      )

      await user.click(screen.getByRole("button", { name: "More" }))
      const link = screen.getByRole("link", { name: "Composer settings" })
      expect(link).toHaveAttribute("href", "/w/ws_1/s/stream_1?settings=keyboard&setting=send-key")
      await user.click(link)
      expect(screen.queryByTestId("composer-foot-menu")).toBeNull()
    })

    it("names what is waiting on the + and counts it on the rows", async () => {
      const user = userEvent.setup()
      renderBar({
        formatFoot: folded(),
        footMenu: {
          onAttach: vi.fn(),
          onSchedule: vi.fn(),
          scheduledCount: 1,
          onOpenDrafts: vi.fn(),
          draftCount: 2,
        },
      })

      await user.click(screen.getByRole("button", { name: "More (2 saved drafts, 1 scheduled)" }))
      expect(screen.getByRole("button", { name: "Drafts (2 saved)" })).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Schedule (1 pending)" })).toBeInTheDocument()
    })

    it("disables the + menu rows along with the bar", async () => {
      const user = userEvent.setup()
      renderBar({ formatFoot: folded(), footMenu: { onAttach: vi.fn(), onSchedule: vi.fn() }, disabled: true })
      expect(screen.getByRole("button", { name: "More" })).toBeDisabled()
      expect(screen.getByRole("button", { name: "Formatting" })).toBeDisabled()
      await user.click(screen.getByRole("button", { name: "More" }))
      expect(screen.queryByTestId("composer-foot-menu")).toBeNull()
    })

    it("keeps the trailing slot mounted (hidden) while formatting, so a mic take survives Aa", async () => {
      const mounts = vi.fn()
      function Mic() {
        const [takes, setTakes] = useState(0)
        useEffect(() => {
          mounts()
          setTakes(1)
        }, [])
        return <button type="button" aria-label="Dictate" data-takes={takes} />
      }
      const props = { formatFoot: folded(), footMenu: { onAttach: vi.fn() }, trailingContent: <Mic /> }
      const { rerender } = render(
        <TooltipProvider>
          <EditorActionBar editorHandle={null} formatOpen={false} onFormatOpenChange={vi.fn()} {...props} />
        </TooltipProvider>
      )
      expect(screen.getByRole("button", { name: "Dictate" })).toBeVisible()

      rerender(
        <TooltipProvider>
          <EditorActionBar editorHandle={null} formatOpen onFormatOpenChange={vi.fn()} {...props} />
        </TooltipProvider>
      )
      const mic = screen.getByRole("button", { name: "Dictate", hidden: true })
      expect(mic).not.toBeVisible()
      expect(mic).toHaveAttribute("data-takes", "1")

      rerender(
        <TooltipProvider>
          <EditorActionBar editorHandle={null} formatOpen={false} onFormatOpenChange={vi.fn()} {...props} />
        </TooltipProvider>
      )
      // Still hidden behind the marks' slide-out, then back, never remounted.
      expect(screen.getByRole("button", { name: "Dictate", hidden: true })).not.toBeVisible()
      await waitFor(() => expect(screen.getByRole("button", { name: "Dictate" })).toBeVisible())
      expect(mounts).toHaveBeenCalledTimes(1)
    })
  })
})
