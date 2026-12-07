import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { SyncEngineContext } from "@/sync/sync-engine"
import { SettingsProvider } from "@/contexts"
import * as relativeTimeModule from "@/components/relative-time"
import { spyOnExport } from "@/test/spy"
import type { EmojiEntry, Message } from "@threahq/types"
import { messagesApi } from "@/api/messages"
import * as workspaceEmojiModule from "@/hooks/use-workspace-emoji"
import * as workspacesModule from "@/hooks/use-workspaces"
import { getWorkspaceEmojiIndexes } from "@/stores/actor-lookup"
import { MessageActionDrawer } from "./message-action-drawer"
import type { MessageActionContext } from "./message-actions"

const BODY = "Hello there, this is the body."
const THUMBS_UP: EmojiEntry = {
  shortcode: "+1",
  emoji: "👍",
  type: "native",
  group: "people",
  order: 0,
  aliases: ["+1", "thumbsup"],
  keywords: [],
}
const SENT_AT = "2026-06-01T12:35:00.000Z"

function mountDrawer(context: Partial<MessageActionContext>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      {/* Reactions read the engine on mount; this drawer test never reacts. */}
      <SyncEngineContext.Provider value={{} as never}>
        <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
          <SettingsProvider>
            <MessageActionDrawer
              open
              onOpenChange={() => {}}
              authorName="Alice"
              sentAt={SENT_AT}
              context={{
                contentMarkdown: BODY,
                messageId: "msg_1",
                workspaceId: "ws_1",
                streamId: "stream_1",
                actorType: "user",
                getReplyUrl: () => "/w/ws_1/s/stream_1?m=msg_1",
                ...context,
              }}
            />
          </SettingsProvider>
        </MemoryRouter>
      </SyncEngineContext.Provider>
    </QueryClientProvider>
  )
}

/** Select `[start, end)` of the drawer's rendered body, as a long-press does. */
function selectInBody(start: number, end: number) {
  const node = screen.getByText(BODY).firstChild as Node
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => range.toString(),
    getRangeAt: () => range,
    removeAllRanges: () => {},
    addRange: () => {},
  } as unknown as Selection)
  act(() => {
    document.dispatchEvent(new Event("selectionchange"))
  })
}

beforeEach(() => {
  vi.spyOn(workspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  // The byline renders the send time through RelativeTime, which reads the
  // user's preference context — not mounted here. Key on the date it is handed
  // so the case can check the drawer passes the message's own timestamp.
  spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((({
    date,
    className,
  }: {
    date: Date | string
    className?: string
  }) => <span className={className}>at {String(date)}</span>) as unknown as typeof relativeTimeModule.RelativeTime)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("MessageActionDrawer — the message preview", () => {
  it("shows the send time beside the author, muted like the timeline header", () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn() })

    const preview = screen.getByTestId("expanded-quote-open")
    expect(preview).toHaveTextContent("Alice")
    const previewTime = screen.getByText(`at ${SENT_AT}`)
    expect(previewTime).toHaveClass("text-xs", "text-muted-foreground")

    fireEvent.click(preview)
    expect(screen.getByTestId("expanded-quote-title")).toHaveTextContent("Full message")
    expect(screen.getByText(`at ${SENT_AT}`)).toHaveClass("text-xs", "text-muted-foreground")
  })
})

describe("MessageActionDrawer — settings shortcuts", () => {
  it("links a long message with previews to the setting behind each", () => {
    mountDrawer({ isLongMessage: () => true, hasLinkPreviews: true })

    expect({
      long: screen.getByRole("link", { name: "Long message settings" }).getAttribute("href"),
      previews: screen.getByRole("link", { name: "Link preview settings" }).getAttribute("href"),
    }).toEqual({
      long: "/w/ws_1/s/stream_1?settings=messages&setting=message-collapse",
      previews: "/w/ws_1/s/stream_1?settings=messages&setting=link-preview-count",
    })
  })
})

describe("MessageActionDrawer — sharing a selection", () => {
  it("hands the highlighted span to the share trigger", async () => {
    const onShareWithSelection = vi.fn()
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)

    // fireEvent, not userEvent: a real pointer sequence reaches vaul's drag
    // handling, which reads a computed transform jsdom does not produce.
    fireEvent.click(await screen.findByRole("button", { name: /^share$/i }))

    expect(onShareWithSelection).toHaveBeenCalledWith({ text: "this is", prefixText: "Hello there, " })
  })

  it("offers Quote alone when the row can't share a span", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)

    expect(await screen.findByRole("button", { name: /^quote$/i })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^share$/i })).not.toBeInTheDocument()
  })
})

describe("MessageActionDrawer — offering the selection pill", () => {
  it("waits for the selection to stop moving before offering the pill", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)

    // Mid-drag: the range exists but hasn't settled, so nothing is offered yet.
    expect(screen.queryByTestId("selection-pill")).not.toBeInTheDocument()
    expect(await screen.findByTestId("selection-pill")).toBeInTheDocument()
  })

  it("stands down while a finger is still on the message", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)
    await screen.findByTestId("selection-pill")

    // On the message itself: a bare `document` event reads as a press outside
    // the sheet, which is Radix's dismiss gesture rather than a selection drag.
    fireEvent.pointerDown(screen.getByText(BODY))
    expect(screen.queryByTestId("selection-pill")).not.toBeInTheDocument()

    // pointercancel, not pointerup: vaul's release handler reads a computed
    // transform jsdom never produces, and it only listens for the latter.
    fireEvent.pointerCancel(screen.getByText(BODY))
    await waitFor(() => expect(screen.getByTestId("selection-pill")).toBeInTheDocument())
  })

  it("puts the count in the header and leaves the bottom of the sheet to the message", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    expect(screen.getByTestId("expanded-quote-title")).toHaveTextContent("Full message")

    selectInBody(13, 20)
    await waitFor(() => expect(screen.getByTestId("expanded-quote-title")).toHaveTextContent("7 characters selected"))
    expect(screen.queryByText(/long-press the message/i)).not.toBeInTheDocument()
  })

  it("listens again when the finger lifts somewhere other than the pill", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)
    const pill = await screen.findByTestId("selection-pill")

    // Press the pill, slide off it, lift elsewhere: the release never reaches
    // the pill, so the guard has to come off the document instead. Left stuck,
    // every later selection is ignored and the actions send the old span.
    fireEvent.pointerDown(pill)
    fireEvent.pointerCancel(screen.getByText(BODY))

    selectInBody(0, 5)
    await waitFor(() => expect(screen.getByTestId("expanded-quote-title")).toHaveTextContent("5 characters selected"))
  })

  it("opts the pill out of the sheet's own drag gesture", async () => {
    mountDrawer({ onQuoteReplyWithSelection: vi.fn(), onShareWithSelection: vi.fn() })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)

    // vaul reads a press on the sheet as a drag unless there is highlighted
    // text, and pressing the pill is what collapses the highlight. Without the
    // opt-out a downward drag on the pill drags the sheet shut.
    expect(await screen.findByTestId("selection-pill")).toHaveAttribute("data-vaul-no-drag")
  })

  it("keeps the selection it read when the pill itself is pressed", async () => {
    const onQuoteReplyWithSelection = vi.fn()
    mountDrawer({ onQuoteReplyWithSelection })

    fireEvent.click(screen.getByText(BODY))
    selectInBody(13, 20)
    const pill = await screen.findByTestId("selection-pill")

    // Chrome collapses the selection when a fixed overlay is touched. The click
    // that follows must still carry the span the reader highlighted.
    fireEvent.pointerDown(pill)
    act(() => {
      vi.spyOn(window, "getSelection").mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
        removeAllRanges: () => {},
        addRange: () => {},
      } as unknown as Selection)
      document.dispatchEvent(new Event("selectionchange"))
    })
    fireEvent.click(screen.getByRole("button", { name: /^quote$/i }))

    expect(onQuoteReplyWithSelection).toHaveBeenCalledWith({ text: "this is", prefixText: "Hello there, " })
  })

  it("should keep a drawn emoji in the quoted text when the selection spans it", async () => {
    const onQuoteReplyWithSelection = vi.fn()
    mountDrawer({ contentMarkdown: "Wave 👋 to the team.", onQuoteReplyWithSelection })

    fireEvent.click(screen.getByTestId("expanded-quote-open"))
    const paragraph = screen.getByRole("img", { name: "👋" }).closest("p") as HTMLElement
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => range.toString(),
      getRangeAt: () => range,
      removeAllRanges: () => {},
      addRange: () => {},
    } as unknown as Selection)
    act(() => {
      document.dispatchEvent(new Event("selectionchange"))
    })
    fireEvent.click(await screen.findByRole("button", { name: /^quote$/i }))

    expect(onQuoteReplyWithSelection).toHaveBeenCalledWith({ text: "Wave 👋 to the team.", prefixText: "" })
  })
})

describe("MessageActionDrawer — reactions", () => {
  it("should keep the viewer's own reaction as a removable placeholder when its custom emoji was deleted", async () => {
    const remove = vi.spyOn(messagesApi, "removeReaction").mockResolvedValue({
      message: { id: "msg_1", streamId: "stream_1" } as Message,
      reaction: { emoji: ":gone_parrot:", userId: "usr_me" },
    })
    mountDrawer({
      onReact: vi.fn(),
      currentUserId: "usr_me",
      reactions: { ":gone_parrot:": ["usr_me"], ":others_gone:": ["usr_other"] },
    })

    const mine = await screen.findByRole("button", { name: ":gone_parrot:" })
    fireEvent.click(mine)

    await waitFor(() => expect(remove).toHaveBeenCalled())
    expect({
      text: mine.textContent,
      othersDeleted: screen.queryByRole("button", { name: ":others_gone:" }),
      removed: remove.mock.calls,
    }).toEqual({ text: "", othersDeleted: null, removed: [["ws_1", "msg_1", ":gone_parrot:"]] })
  })

  it("should remove the viewer's reaction under the alias it was stored as", async () => {
    const emoji = getWorkspaceEmojiIndexes("ws_1", [THUMBS_UP], {})
    spyOnExport(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue(() => emoji)
    const add = vi.spyOn(messagesApi, "addReaction")
    const remove = vi.spyOn(messagesApi, "removeReaction").mockResolvedValue({
      message: { id: "msg_1", streamId: "stream_1" } as Message,
      reaction: { emoji: ":thumbsup:", userId: "usr_me" },
    })
    mountDrawer({ onReact: vi.fn(), currentUserId: "usr_me", reactions: { ":thumbsup:": ["usr_me"] } })

    fireEvent.click(screen.getAllByTitle(":+1:")[0])

    await waitFor(() => expect(remove).toHaveBeenCalled())
    expect({ added: add.mock.calls, removed: remove.mock.calls }).toEqual({
      added: [],
      removed: [["ws_1", "msg_1", ":thumbsup:"]],
    })
  })
})
