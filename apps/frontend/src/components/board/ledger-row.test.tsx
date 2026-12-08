import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MediaGalleryProvider, PanelProvider, ServicesProvider, TraceProvider } from "@/contexts"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { RenderableMessage } from "@/components/message/message-item"
import * as contextsModule from "@/contexts"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as messageReactionsModule from "@/hooks/use-message-reactions"
import * as userProfileModule from "@/components/user-profile"
import * as syncEngineModule from "@/sync/sync-engine"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import * as conversationsModule from "@/hooks/use-conversations"
import * as memosModule from "@/hooks/use-memos"
import { LedgerBranchRow, LedgerEventGroup, LedgerRow } from "./ledger-row"
import { boardBranchReplyDraftKey } from "@/lib/board/draft-keys"
import { __clearBoardDraftsRegistry } from "@/hooks/use-scope-draft-preview"
// eslint-disable-next-line no-restricted-imports -- seeds IDB directly to drive the real board-drafts snapshot
import { db } from "@/db"

const WS = "ws_1"
const STREAM = "stream_1"
const CONV = "conv_1"

function message(overrides: Partial<RenderableMessage> = {}): RenderableMessage {
  return {
    id: "msg_1",
    authorId: "usr_other",
    authorType: "user",
    contentMarkdown: "Ledger rows compress a message to one line",
    reactions: {},
    createdAt: "2026-07-28T10:04:00.000Z",
    ...overrides,
  }
}

function renderRow(overrides: Partial<Parameters<typeof LedgerRow>[0]> = {}) {
  const onToggle = overrides.onToggle ?? vi.fn()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const result = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ServicesProvider services={{ conversations: {} as never }}>
          <MemoryRouter initialEntries={[`/w/${WS}/board`]}>
            <MediaGalleryProvider>
              <TraceProvider>
                <PanelProvider>
                  <LedgerRow
                    workspaceId={WS}
                    streamId={STREAM}
                    message={message()}
                    authorName="Pierre"
                    currentUserId="usr_me"
                    expanded={false}
                    leadLineLength={80}
                    conversationId={CONV}
                    conversationRootStreamId={STREAM}
                    {...overrides}
                    onToggle={onToggle}
                  />
                </PanelProvider>
              </TraceProvider>
            </MediaGalleryProvider>
          </MemoryRouter>
        </ServicesProvider>
      </TooltipProvider>
    </QueryClientProvider>
  )
  return { ...result, onToggle }
}

beforeEach(() => {
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue(undefined as never)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({ openUserProfile: vi.fn(), openBotProfile: vi.fn() })
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    setBoardStreamIds: vi.fn(),
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(messageReactionsModule, "useMessageReactions").mockReturnValue({
    addReaction: vi.fn(),
    removeReaction: vi.fn(),
    toggleReaction: vi.fn(),
    toggleByEmoji: vi.fn(),
  } as unknown as ReturnType<typeof messageReactionsModule.useMessageReactions>)
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { timezone: "UTC", locale: "en-US", timeFormat: "24h" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
})

afterEach(() => vi.restoreAllMocks())

describe("LedgerRow collapsed", () => {
  it("shows the lead line, the time and the artifact chips", () => {
    renderRow({
      message: message({
        attachments: [{ id: "att_1", filename: "spec.pdf" } as never],
        linkPreviews: [
          { url: "https://example.com/postgres", contentType: "website", title: "Postgres upsert docs" } as never,
        ],
      }),
    })
    expect(screen.getByText("Ledger rows compress a message to one line")).toBeInTheDocument()
    expect(screen.getByText(/^\d{2}:\d{2}$/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Open 1 attachment" })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Postgres upsert docs" })).toHaveAttribute(
      "href",
      "https://example.com/postgres"
    )
  })

  it("renders a tombstone with no chips and no expand affordance", () => {
    renderRow({
      message: message({ contentMarkdown: "", deletedAt: "2026-07-28T11:00:00.000Z", attachments: [] }),
    })
    expect(screen.getByText("This message was deleted")).toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
  })

  it("opens a memo link chip in place instead of navigating to the memory page", async () => {
    const user = userEvent.setup()
    vi.spyOn(memosModule, "useMemoDetail").mockReturnValue({
      data: undefined,
      isLoading: true,
    } as unknown as ReturnType<typeof memosModule.useMemoDetail>)
    renderRow({
      message: message({
        linkPreviews: [
          {
            url: `${window.location.origin}/w/${WS}/memos/memo_1`,
            contentType: "memo_link",
          } as never,
        ],
      }),
    })
    // Not a link at all — a dialog trigger.
    expect(screen.queryByRole("link", { name: "memo" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "memo" }))
    // The dialog resolves the memo in place; the row never navigated.
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(memosModule.useMemoDetail).toHaveBeenCalledWith(WS, "memo_1")
  })

  it("keeps the link chip outside the expand button (no nested interactive element)", () => {
    renderRow({
      message: message({
        linkPreviews: [{ url: "https://example.com/x", contentType: "website", title: "Docs" } as never],
      }),
    })
    const rowButton = screen.getByRole("button", { name: /Pierre/ })
    expect(rowButton.querySelector("a")).toBeNull()
    expect(rowButton.querySelector("button")).toBeNull()
  })
})

describe("LedgerRow toggle", () => {
  it("renders the full message body when expanded, and minimizes from the header strip", async () => {
    const user = userEvent.setup()
    const { onToggle } = renderRow({ expanded: true })
    expect(screen.getByText("Ledger rows compress a message to one line")).toBeInTheDocument()
    expect(screen.getByText("Pierre")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Collapse message" }))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe("LedgerRow actions", () => {
  it("opens the shared message menu on right-click", async () => {
    const user = userEvent.setup()
    renderRow({ onNewSubtopic: vi.fn(), onMoveToSubtopic: vi.fn() })
    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("button", { name: /Pierre:/ }) })
    expect(await screen.findByRole("menuitem", { name: /New sub-topic/i })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /Move to sub-topic/i })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /Label message/i })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: /Save for later/i })).toBeInTheDocument()
  })
})

describe("LedgerRow touch long-press", () => {
  beforeEach(() => {
    vi.spyOn(touchCapableModule, "useTouchCapable").mockReturnValue(true)
  })
  afterEach(() => vi.useRealTimers())

  it("opens the action drawer from a long press on the row's own expand button", () => {
    vi.useFakeTimers()
    const { onToggle } = renderRow({ onNewSubtopic: vi.fn() })
    const rowButton = screen.getByRole("button", { name: /Pierre:/ })

    fireEvent.touchStart(rowButton, { touches: [{ clientX: 10, clientY: 10 }] })
    act(() => vi.advanceTimersByTime(500))

    expect(screen.getByRole("button", { name: /New sub-topic/i })).toBeInTheDocument()
    // The synthetic click that follows the hold must not also expand the row.
    fireEvent.click(rowButton)
    expect(onToggle).not.toHaveBeenCalled()
  })

  it("still toggles on the next real tap when the hold produced no synthetic click", () => {
    vi.useFakeTimers()
    const { onToggle } = renderRow({ onNewSubtopic: vi.fn() })
    const rowButton = screen.getByRole("button", { name: /Pierre:/ })

    fireEvent.touchStart(rowButton, { touches: [{ clientX: 10, clientY: 10 }] })
    act(() => vi.advanceTimersByTime(500))
    fireEvent.touchCancel(rowButton)
    // No click follows this hold (drawer dismissed / touchcancel / scroll-away).
    act(() => vi.advanceTimersByTime(1000))

    fireEvent.click(rowButton)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe("LedgerRow attachment chip", () => {
  function renderWithGallery(attachment: Record<string, unknown>) {
    const openMedia = vi.fn()
    vi.spyOn(contextsModule, "useMediaGallery").mockReturnValue({
      mediaAttachmentId: null,
      openMedia,
      closeMedia: vi.fn(),
    })
    const rendered = renderRow({ message: message({ attachments: [attachment as never] }) })
    return { ...rendered, openMedia }
  }

  it("opens the gallery for a previewable first attachment", async () => {
    const user = userEvent.setup()
    const { openMedia, onToggle } = renderWithGallery({
      id: "att_pdf",
      filename: "spec.pdf",
      mimeType: "application/pdf",
    })
    await user.click(screen.getByRole("button", { name: "Open 1 attachment" }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(openMedia).toHaveBeenCalledWith("att_pdf")
  })

  it("only expands for a file the gallery cannot open — no ?media= param", async () => {
    const user = userEvent.setup()
    const { openMedia, onToggle } = renderWithGallery({
      id: "att_zip",
      filename: "build.zip",
      mimeType: "application/zip",
    })
    await user.click(screen.getByRole("button", { name: "Open 1 attachment" }))
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(openMedia).not.toHaveBeenCalled()
  })
})

describe("LedgerRow settling", () => {
  it("offers the settling pair instead of Move to sub-topic, and wears the settling texture", async () => {
    const user = userEvent.setup()
    const mutate = vi.fn()
    vi.spyOn(conversationsModule, "useSettleConversationMessage").mockReturnValue({
      mutate,
      isPending: false,
    } as unknown as ReturnType<typeof conversationsModule.useSettleConversationMessage>)
    renderRow({ message: message({ settling: true }), onMoveToSubtopic: vi.fn(), onNewSubtopic: vi.fn() })

    const rowButton = screen.getByRole("button", { name: /Pierre:/ })
    expect(rowButton.closest("[data-ledger-row]")).toHaveAttribute("data-settling")
    expect(rowButton.closest("[data-ledger-row]")).toHaveClass("opacity-70")

    await user.pointer({ keys: "[MouseRight]", target: rowButton })
    expect(await screen.findByRole("menuitem", { name: "Keep here" })).toBeInTheDocument()
    expect(screen.getByRole("menuitem", { name: "Not this topic…" })).toBeInTheDocument()
    expect(screen.queryByRole("menuitem", { name: /Move to sub-topic/i })).not.toBeInTheDocument()

    await user.click(screen.getByRole("menuitem", { name: "Keep here" }))
    expect(mutate).toHaveBeenCalledWith({ messageId: "msg_1", conversationId: CONV }, expect.anything())
  })
})

describe("LedgerBranchRow", () => {
  function renderBranchRows(...rows: Array<Partial<Parameters<typeof LedgerBranchRow>[0]>>) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/w/${WS}/board`]}>
            {(rows.length ? rows : [{}]).map((overrides, i) => (
              <div key={i} data-row-index={i}>
                <LedgerBranchRow
                  workspaceId={WS}
                  title="GPU budget"
                  conversationIds={["conv_child"]}
                  messageIds={["msg_1"]}
                  messageCount={2}
                  lastMessage={message({ contentMarkdown: "We went with the 5090s." })}
                  leadLineLength={80}
                  settling={false}
                  onToggle={vi.fn()}
                  {...overrides}
                />
              </div>
            ))}
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    )
  }
  const renderBranchRow = (overrides: Partial<Parameters<typeof LedgerBranchRow>[0]> = {}) =>
    renderBranchRows(overrides)

  beforeEach(async () => {
    __clearBoardDraftsRegistry()
    await db.drafts.clear()
    await db.composerLoaded.clear()
  })

  it("shows a draft chip when the branch's tail reply holds an unsent draft", async () => {
    await db.drafts.add({
      id: "draft_1",
      workspaceId: WS,
      scope: boardBranchReplyDraftKey("conv_child"),
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "half a reply" }] }] },
      attachments: [],
      clientUpdatedAt: 1000,
    } as never)

    const { container } = renderBranchRow()
    await waitFor(() => expect(container.querySelector("[data-branch-draft-chip]")).not.toBeNull())
    expect(screen.getByRole("button", { name: /GPU budget, 2 messages, unsent draft/ })).toBeInTheDocument()
  })
})

describe("LedgerEventGroup", () => {
  const events = [
    { key: "e1", icon: null, label: "memo captured" },
    { key: "e2", icon: null, label: "thread split" },
    { key: "e3", icon: null, label: "call" },
  ]

  // Expansion is the surface's state (the card's ledger expansion set), so the
  // group is controlled — the harness stands in for that owner.
  function ControlledGroup() {
    const [expanded, setExpanded] = useState(false)
    return <LedgerEventGroup events={events} expanded={expanded} onToggle={() => setExpanded((e) => !e)} />
  }

  it("coalesces to one composite row, expands to the individual rows, and re-coalesces", async () => {
    const user = userEvent.setup()
    render(<ControlledGroup />)
    const summary = screen.getByRole("button", { name: /3 events/ })
    expect(summary).toHaveTextContent("3 events — memo captured · thread split · call")
    await user.click(summary)
    // Expanded: the three rows, plus the summary row that folds them back — the
    // individual rows keep their own tap affordance, so collapsing has its own.
    expect(screen.getByText("memo captured")).toBeInTheDocument()
    expect(screen.getByText("thread split")).toBeInTheDocument()
    expect(screen.getByText("call")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "3 events" }))
    expect(screen.getByRole("button", { name: /3 events —/ })).toBeInTheDocument()
  })
})
