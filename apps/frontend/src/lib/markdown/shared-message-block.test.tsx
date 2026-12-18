import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { messagesApi } from "@/api/messages"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { sharedMessageSlotKey } from "@threahq/types"
import { SlotsProvider } from "@/components/slots/context"
import { db } from "@/db"

function renderMarkdown(
  content: string,
  slotMap: Parameters<typeof SlotsProvider>[0]["map"] = null,
  messageId?: string
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_dst"]}>
        <Routes>
          <Route
            path="/w/:workspaceId/s/:streamId"
            element={
              <SlotsProvider map={slotMap}>
                <MarkdownContent content={content} messageId={messageId} />
              </SlotsProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("MarkdownContent — sharedMessage paragraph swap", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.spyOn(messagesApi, "listUnsharedReferences").mockResolvedValue({ references: [] })
    await db.events.clear()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await db.events.clear()
  })

  it("should prompt beside the pointer card when the carrying message's share went out unrecorded", async () => {
    vi.spyOn(messagesApi, "listUnsharedReferences").mockResolvedValue({
      references: [
        { messageId: "msg_container", streamId: "stream_dst", sourceMessageId: "msg_abc", flavor: "pointer" },
      ],
    })
    renderMarkdown("Shared a message from [Ariadne](shared-message:stream_src/msg_abc)", null, "msg_container")

    expect(await screen.findByRole("status")).toHaveTextContent("Readers can't see the shared message")
    const card = document.querySelector('[data-type="shared-message"]')
    expect(card?.contains(screen.getByRole("button", { name: "Share it" }))).toBe(false)
  })

  it("replaces the 'Shared a message from X' paragraph with a pointer card", () => {
    const markdown = "Shared a message from [Ariadne](shared-message:stream_src/msg_abc)"
    renderMarkdown(markdown)

    const card = document.querySelector('[data-type="shared-message"]')
    expect(card).not.toBeNull()
    expect(screen.queryByText(/Shared a message from/)).toBeNull()
    expect(screen.getByText("Ariadne")).toBeInTheDocument()
  })

  it("should keep a paragraph as prose when shared-message prefix is followed by extra text", () => {
    renderMarkdown(
      "Shared a message from [Ariadne](shared-message:stream_src/msg_abc) about the launch\n\nFYI Shared a message from [Bo](shared-message:stream_src/msg_def)"
    )

    expect({
      cards: document.querySelectorAll('[data-type="shared-message"]').length,
      paragraphs: [...document.querySelectorAll("p")].map((p) => p.textContent),
    }).toEqual({
      cards: 0,
      paragraphs: ["Shared a message from Ariadne about the launch", "FYI Shared a message from Bo"],
    })
  })

  it("renders the source message body when the hydration map has an ok entry", () => {
    const markdown = "Shared a message from [Ariadne](shared-message:stream_src/msg_abc)"
    renderMarkdown(markdown, {
      [sharedMessageSlotKey("msg_abc")]: {
        type: "sharedMessage",
        state: "ok",
        messageId: "msg_abc",
        streamId: "stream_src",
        authorId: "usr_1",
        authorName: "Ariadne",
        authorType: "user",
        contentJson: { type: "doc", content: [] },
        contentMarkdown: "hi from the source",
        editedAt: null,
        createdAt: "2026-04-23T10:00:00Z",
        attachments: [],
      },
    })

    expect(screen.getByText("hi from the source")).toBeInTheDocument()
  })

  it("renders the source message body from local IDB when hydration is absent", async () => {
    await db.events.put({
      id: "evt_cached",
      workspaceId: "ws_1",
      streamId: "stream_src",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created",
      payload: { messageId: "msg_abc", contentMarkdown: "local idb snippet" },
      actorId: "usr_42",
      actorType: "user",
      createdAt: "2026-04-23T10:00:00Z",
      _cachedAt: Date.now(),
    })

    const markdown = "Shared a message from [Ariadne](shared-message:stream_src/msg_abc)"
    renderMarkdown(markdown)

    await waitFor(() => {
      expect(screen.getByText("local idb snippet")).toBeInTheDocument()
    })
  })

  it("links a conversation-origin pointer's head back to the conversation panel (deep-linked to the message)", () => {
    renderMarkdown("Shared a message from [Ariadne](shared-message:stream_src/msg_abc/conv_xyz)", {
      [sharedMessageSlotKey("msg_abc")]: okSlot({ sourceReadable: true }),
    })
    const href = screen.getByRole("link", { name: "Open shared message" }).getAttribute("href") ?? ""
    expect(href).toContain("/w/ws_1/board?")
    expect(href).toContain("conv_xyz")
    expect(href).toContain("m=msg_abc")
    expect(href).not.toContain("/s/stream_src")
  })

  it("leaves a grant-only viewer with the body's own links and no link into the source stream", () => {
    renderMarkdown("Shared a message from [Ariadne](shared-message:stream_src/msg_abc)", {
      [sharedMessageSlotKey("msg_abc")]: okSlot({
        contentMarkdown: "see [the PR](https://github.com/example/repo/pull/1)",
        sourceReadable: false,
      }),
    })

    const links = screen.getAllByRole("link")
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://github.com/example/repo/pull/1"])
    expect(document.querySelector('[data-type="shared-message"]')?.closest("a")).toBeNull()
  })
})

function okSlot(overrides: { contentMarkdown?: string; sourceReadable: boolean }) {
  return {
    type: "sharedMessage" as const,
    state: "ok" as const,
    messageId: "msg_abc",
    streamId: "stream_src",
    authorId: "usr_1",
    authorName: "Ariadne",
    authorType: "user",
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "hi from the source",
    editedAt: null,
    createdAt: "2026-04-23T10:00:00Z",
    attachments: [],
    ...overrides,
  }
}
