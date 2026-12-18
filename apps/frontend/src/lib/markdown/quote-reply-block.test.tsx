import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import { DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD, type UnsharedReference } from "@threahq/types"
import { messagesApi } from "@/api/messages"
import { db } from "@/db"
import { seedStream } from "@/test/workspace-rows"
import { QuoteReplyBlock } from "./quote-reply-block"
import { MarkdownBlockProvider, composeBlockCollapseKey, hashMarkdownBlock } from "./markdown-block-context"
import * as preferencesModule from "@/contexts/preferences-context"
import * as hooksModule from "@/hooks"
import * as userProfileModule from "@/components/user-profile"
import * as lineMeasureModule from "./use-measured-line-count"

let currentPrefs: { blockquoteCollapseEnabled?: boolean; blockquoteCollapseThreshold?: number } | null = {
  blockquoteCollapseThreshold: DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD,
}

let measure: lineMeasureModule.MeasuredLines = { lineCount: 1, lineHeightPx: 20 }

function buildPreferencesContext() {
  if (!currentPrefs) return null
  return {
    preferences: currentPrefs,
    resolvedTheme: "light",
    isLoading: false,
    updatePreference: vi.fn(),
    updateAccessibility: vi.fn(),
    updateKeyboardShortcut: vi.fn(),
    resetKeyboardShortcut: vi.fn(),
    resetAllKeyboardShortcuts: vi.fn(),
  } as unknown as ReturnType<typeof preferencesModule.usePreferences>
}

function renderQuoteReply(ui: React.ReactElement, messageId = "msg_container", workspaceId = "ws_test") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/${workspaceId}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId"
            element={<MarkdownBlockProvider messageId={messageId}>{ui}</MarkdownBlockProvider>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return queryClient
}

function clampStyle(): string | undefined {
  const el = document.querySelector<HTMLElement>('[style*="max-height"]')
  return el?.style.maxHeight || undefined
}

describe("QuoteReplyBlock collapse behavior", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(preferencesModule, "usePreferencesOptional").mockImplementation(() => buildPreferencesContext())
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: () => "Alex",
      getActorInitials: () => "AL",
      getActorAvatar: () => ({ fallback: "AL" }),
      getUser: () => undefined,
      getPersona: () => undefined,
      getBot: () => undefined,
    } as unknown as ReturnType<typeof hooksModule.useActors>)
    vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({
      openUserProfile: vi.fn(),
    } as unknown as ReturnType<typeof userProfileModule.useUserProfile>)
    vi.spyOn(lineMeasureModule, "useMeasuredLineCount").mockImplementation(() => ({ ...measure, remeasure: () => {} }))
    vi.spyOn(messagesApi, "listUnsharedReferences").mockResolvedValue({ references: [] })
    currentPrefs = { blockquoteCollapseThreshold: DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD }
    measure = { lineCount: 1, lineHeightPx: 20 }
    await db.markdownBlockCollapse.clear()
  })

  afterEach(async () => {
    await db.markdownBlockCollapse.clear()
  })

  it("collapses long quote replies by default and clamps to threshold + half a line", () => {
    currentPrefs = { blockquoteCollapseThreshold: 4 }
    measure = { lineCount: 12, lineHeightPx: 20 }
    renderQuoteReply(
      <QuoteReplyBlock
        authorName="Alex"
        authorId="user_alex"
        actorType="user"
        streamId="stream_src"
        messageId="msg_src"
      >
        <p>A quoted reply long enough to fold.</p>
      </QuoteReplyBlock>
    )

    const toggle = screen.getByRole("button", { name: /expand 12 lines/i })
    expect(toggle).toHaveAttribute("aria-expanded", "false")
    expect(clampStyle()).toBe(`${(4 + 0.5) * 20}px`)
  })

  it("expanding drops the clamp and persists the choice under the source-message namespace", async () => {
    const user = userEvent.setup()
    currentPrefs = { blockquoteCollapseThreshold: 2 }
    measure = { lineCount: 9, lineHeightPx: 20 }
    const containerId = "msg_container_qr"
    renderQuoteReply(
      <QuoteReplyBlock
        authorName="Alex"
        authorId="user_alex"
        actorType="user"
        streamId="stream_src"
        messageId="msg_src"
      >
        <p>Quoted content that folds.</p>
      </QuoteReplyBlock>,
      containerId
    )

    await user.click(screen.getByRole("button", { name: /expand 9 lines/i }))

    await waitFor(() => {
      expect(clampStyle()).toBeUndefined()
      expect(screen.getByRole("button", { name: /collapse quote reply/i })).toHaveAttribute("aria-expanded", "true")
    })

    const key = composeBlockCollapseKey(
      containerId,
      "quote-reply",
      hashMarkdownBlock("Quoted content that folds.", "stream_src/msg_src")
    )
    const row = await db.markdownBlockCollapse.get(key)
    expect(row?.collapsed).toBe(false)
    expect(row?.kind).toBe("quote-reply")
  })

  it("renders the outermost quote reply as a card and nested replies as a compact rail", () => {
    renderQuoteReply(
      <QuoteReplyBlock
        authorName="Alex"
        authorId="user_alex"
        actorType="user"
        streamId="stream_src"
        messageId="msg_src"
      >
        <p>Outer reply text.</p>
        <QuoteReplyBlock
          authorName="Bea"
          authorId="user_bea"
          actorType="user"
          streamId="stream_inner"
          messageId="msg_inner"
        >
          <p>Inner reply text.</p>
        </QuoteReplyBlock>
      </QuoteReplyBlock>,
      "msg_nested_card"
    )

    expect(screen.getByText("Outer reply text.")).toBeInTheDocument()
    expect(screen.getByText("Inner reply text.")).toBeInTheDocument()
    expect(screen.getByText("Bea")).toBeInTheDocument()

    expect(document.querySelectorAll(".lucide-quote")).toHaveLength(1)

    expect(document.querySelectorAll(".bg-muted\\/30")).toHaveLength(1)
  })

  it("offers a jump to the source only from the head, when the source stream is one the viewer has", async () => {
    await seedStream("ws_test", "stream_src")
    renderQuoteReply(
      <QuoteReplyBlock
        authorName="Alex"
        authorId="user_alex"
        actorType="user"
        streamId="stream_src"
        messageId="msg_src"
      >
        <p>
          see <a href="https://github.com/example/repo/pull/1">the PR</a>
        </p>
      </QuoteReplyBlock>
    )

    const jump = await screen.findByRole("link", { name: "Open quoted message" })
    expect(jump.getAttribute("href")).toBe("/w/ws_test/s/stream_src?m=msg_src")
    expect(screen.getByRole("link", { name: "the PR" }).closest("a[href^='/w/']")).toBeNull()
  })

  it("leaves a reader outside the source stream with the quote's own links and no jump into the source", async () => {
    renderQuoteReply(
      <QuoteReplyBlock
        authorName="Alex"
        authorId="user_alex"
        actorType="user"
        streamId="stream_hidden"
        messageId="msg_src"
      >
        <p>
          see <a href="https://github.com/example/repo/pull/1">the PR</a>
        </p>
      </QuoteReplyBlock>
    )

    await waitFor(() =>
      expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
        "https://github.com/example/repo/pull/1",
      ])
    )
  })
})

describe("QuoteReplyBlock unshared-reference prompt", () => {
  const unsharedQuote: UnsharedReference = {
    messageId: "msg_container",
    streamId: "stream_dst",
    sourceMessageId: "msg_src",
    flavor: "quote",
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(preferencesModule, "usePreferencesOptional").mockImplementation(() => buildPreferencesContext())
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorAvatar: () => ({ fallback: "AL" }),
    } as unknown as ReturnType<typeof hooksModule.useActors>)
    vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({
      openUserProfile: vi.fn(),
    } as unknown as ReturnType<typeof userProfileModule.useUserProfile>)
    vi.spyOn(lineMeasureModule, "useMeasuredLineCount").mockImplementation(() => ({
      lineCount: 1,
      lineHeightPx: 20,
      remeasure: () => {},
    }))
  })

  const quote = (
    <QuoteReplyBlock authorName="Alex" authorId="user_alex" actorType="user" streamId="stream_src" messageId="msg_src">
      <p>Quoted line.</p>
    </QuoteReplyBlock>
  )

  it("should share the carrying message's references and drop the prompt when Share it succeeds", async () => {
    const user = userEvent.setup()
    vi.spyOn(messagesApi, "listUnsharedReferences")
      .mockResolvedValueOnce({ references: [unsharedQuote] })
      .mockResolvedValue({ references: [] })
    const share = vi.spyOn(messagesApi, "shareReferences").mockResolvedValue(undefined)
    renderQuoteReply(quote)

    expect(await screen.findByRole("status")).toHaveTextContent("Readers can't open the quoted message")
    await user.click(screen.getByRole("button", { name: "Share it" }))

    await waitFor(() => expect(screen.queryByTestId("unshared-reference-prompt")).not.toBeInTheDocument())
    expect(share).toHaveBeenCalledWith("ws_test", "msg_container")
  })

  it("should keep the prompt and say why when Share it fails", async () => {
    const user = userEvent.setup()
    vi.spyOn(messagesApi, "listUnsharedReferences").mockResolvedValue({ references: [unsharedQuote] })
    vi.spyOn(messagesApi, "shareReferences").mockRejectedValue(new Error("You can no longer read the source"))
    const toastError = vi.spyOn(toast, "error").mockReturnValue("" as ReturnType<typeof toast.error>)
    renderQuoteReply(quote)

    await user.click(await screen.findByRole("button", { name: "Share it" }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't share"))
    expect(screen.getByTestId("unshared-reference-prompt")).toBeInTheDocument()
  })
})
