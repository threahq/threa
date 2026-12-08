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
})

describe("MessageActionDrawer — reactions", () => {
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
