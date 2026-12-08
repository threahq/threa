import { useEffect, useState } from "react"
import { __resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useNavigate } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { Socket } from "socket.io-client"
import type { BoardPost, BoardPostMessage, ConversationWithStaleness, EventType } from "@threahq/types"
import { ConversationPanel } from "./conversation-panel"
import {
  ServicesProvider,
  SidebarProvider,
  PanelProvider,
  PaneScope,
  TraceProvider,
  SKELETON_DELAY_MS,
  isConversationPanel,
  usePanel,
} from "@/contexts"
import * as authModule from "@/auth"
import { TooltipProvider } from "@/components/ui/tooltip"
import { spyOnExport } from "@/test/spy"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the real rail read path
import { db, type CachedEvent } from "@/db"
import { __clearBoardRailRegistry } from "@/hooks/use-board-card-messages"
import * as editorModule from "@/components/editor"
import * as boardStoreModule from "@/stores/board-store"
import * as streamStoreModule from "@/stores/stream-store"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as messageReactionsModule from "@/hooks/use-message-reactions"
import * as syncEngineModule from "@/sync/sync-engine"
import * as userProfileModule from "@/components/user-profile"
import * as contextsModule from "@/contexts"
import * as shareHandoffModule from "@/stores/composer-handoff-store"
import * as boardReplyComposerModule from "@/components/board/board-reply-composer"
import * as queueDraftModule from "@/hooks/use-queue-draft-message"
import { boardReplyDraftKey } from "@/lib/board/draft-keys"
import {
  requestConversationReplyOpen,
  resetConversationReplyOpenStoreCache,
} from "@/stores/conversation-reply-open-store"
import type { BoardViewPost } from "@/hooks/use-stable-board-view"
import { panelIdsOf } from "@/lib/panel-tabs"
import { resetAgentActivityStore } from "@/stores/agent-activity-store"
import { UNREAD_MARKER_TOP_GAP_PX } from "@/hooks/use-scroll-to-message"
import * as virtualizedScrollerModule from "@/components/timeline/virtualized-scroller"
import { useFloatingComposerAnchor } from "@/components/composer/floating-composer-anchor"

const WORKSPACE_ID = "ws_1"
const CONVERSATION_ID = "conv_1"

/** A stashed draft row on disk — what a `?stash=` deep link points at. */
/** The conversation pane as the board's panel host mounts it: scoped to its own tab beside the board. */
function BoardConversationPane({ workspaceId }: { workspaceId: string }) {
  const { layout } = usePanel()
  const panelId = panelIdsOf(layout).find(isConversationPanel)
  if (!panelId) return null
  return (
    <PaneScope panelId={panelId} section={{ ids: [panelId], active: panelId }} splits={[]}>
      <ConversationPanel workspaceId={workspaceId} />
    </PaneScope>
  )
}

function seedStashRow(id: string, scope: string) {
  return db.drafts.put({
    id,
    workspaceId: WORKSPACE_ID,
    scope,
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] },
    attachments: [],
    clientUpdatedAt: 1000,
  } as never)
}

function makeMessage(overrides: Partial<BoardPostMessage> = {}): BoardPostMessage {
  return {
    id: "msg_1",
    streamId: "stream_1",
    authorId: "usr_me",
    authorType: "user",
    contentMarkdown: "Opening message body.",
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: "2026-06-22T12:00:00.000Z",
    editedAt: null,
    ...overrides,
  }
}

function makeConversation(): ConversationWithStaleness {
  const now = "2026-06-22T12:00:00.000Z"
  return {
    id: CONVERSATION_ID,
    streamId: "stream_1",
    workspaceId: WORKSPACE_ID,
    messageIds: ["msg_1", "msg_2"],
    participantIds: ["usr_me"],
    secondaryMessageIds: [],
    topicSummary: "CC Teams tokens",
    summary: null,
    completenessScore: 4,
    confidence: 0.8,
    status: "active",
    parentConversationId: null,
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
    temporalStaleness: 0,
    effectiveCompleteness: 4,
  }
}

function makePost(): BoardPost {
  const conversation = makeConversation()
  return {
    conversation,
    openingMessage: makeMessage({ id: "msg_1" }),
    recentMessages: [makeMessage({ id: "msg_2", contentMarkdown: "Reply two body." })],
    totalReplies: 1,
    streamIds: ["stream_1"],
    hasCapturedMemo: false,
    settlingMessageIds: [],
    isMine: false,
  }
}

function asCached(post: BoardPost): BoardViewPost {
  return { ...post, id: post.conversation.id, workspaceId: WORKSPACE_ID, _lastActivityMs: 0, _cachedAt: 0 }
}

/**
 * jsdom has no layout: give every element a scrollable box and a real scrollTop
 * so the panel's scroll wiring (which reads/writes exactly those three) is
 * observable. Restored per test.
 */
function installScrollMetrics({ scrollHeight = 1000, clientHeight = 300 } = {}) {
  const tops = new WeakMap<HTMLElement, number>()
  const descriptors = {
    scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight"),
    clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
    scrollTop: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop"),
  }
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => scrollHeight })
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => clientHeight })
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      tops.set(this, value)
    },
  })
  return () => {
    for (const [name, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  }
}

/**
 * Opt-in windowing for the scroller stub below, which otherwise renders every
 * row. Keys listed here are left out of the DOM and the stub reports the first
 * RENDERED index through a minimal `VirtualizerHandle` — the shape the panel
 * falls back to when a row it needs to place is outside the window. Off by
 * default: every other test wants real nodes for every row.
 */
let hiddenRowKeys: string[] | null = null

/**
 * A synthetic vertical layout for the panel's rows: every `[data-message-id]`
 * row is `rowHeight` tall, stacked in DOM order, inside a `viewportHeight`
 * scroller whose top edge is at y=0. jsdom returns an all-zero rect for
 * everything, which the timeline scroll engine reads as "already aligned" — so
 * without this, every landing assertion passes vacuously.
 *
 * Unlike `installScrollMetrics` this gives `getBoundingClientRect` real numbers,
 * which is what the refine loop in `useScrollToMessage` steers on. Landed
 * `scrollTop` then names the row the landing chose: with the defaults below,
 * `rowStartScrollTop`/`rowCenterScrollTop` give the top- and centre-aligned
 * positions for a row index; the tail is `rowHeight` times the row count.
 */
function installRowLayout({ rowHeight = 400, viewportHeight = 300 } = {}) {
  const tops = new WeakMap<HTMLElement, number>()
  const descriptors = {
    scrollHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight"),
    clientHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight"),
    scrollTop: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop"),
  }
  const rowsOf = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"))
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return rowsOf(this).length * rowHeight
    },
  })
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => viewportHeight })
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      tops.set(this, value)
    },
  })
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const sc = document.querySelector<HTMLElement>(".overflow-y-auto")
    if (!sc) return originalRect.call(this)
    if (this === sc) return { top: 0, bottom: viewportHeight, height: viewportHeight } as DOMRect
    const row = this.closest("[data-message-id]") as HTMLElement | null
    const index = row ? rowsOf(sc).indexOf(row) : -1
    if (index < 0) return originalRect.call(this)
    const top = index * rowHeight - (tops.get(sc) ?? 0)
    return { top, bottom: top + rowHeight, height: rowHeight } as DOMRect
  }
  return () => {
    HTMLElement.prototype.getBoundingClientRect = originalRect
    for (const [name, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  }
}

/** Landed `scrollTop` for `installRowLayout` row `index` pinned near the top —
 *  the unread-marker landing (`align: "start"`, `UNREAD_MARKER_TOP_GAP_PX`). */
function rowStartScrollTop(index: number, { rowHeight = 400 } = {}) {
  return index * rowHeight - UNREAD_MARKER_TOP_GAP_PX
}

/** Landed `scrollTop` for row `index` centred in the viewport — a `?m=` link. */
function rowCenterScrollTop(index: number, { rowHeight = 400, viewportHeight = 300 } = {}) {
  return index * rowHeight + rowHeight / 2 - viewportHeight / 2
}

const slotClaim: { mounts: number; setHeld: (held: boolean) => void } = { mounts: 0, setHeld: () => {} }

function SlotClaimant() {
  const [held, setHeld] = useState(false)
  slotClaim.setHeld = setHeld
  const anchor = useFloatingComposerAnchor()
  const claim = anchor?.claim
  const release = anchor?.release
  useEffect(() => {
    slotClaim.mounts++
  }, [])
  useEffect(() => {
    if (held) claim?.("mobile-composer")
    else release?.("mobile-composer")
  }, [held, claim, release])
  return <div data-testid="slot-claimant" />
}

function scroller(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".overflow-y-auto")
  if (!el) throw new Error("panel scroller not found")
  return el
}

function mountPanel(opts: {
  cached?: BoardViewPost | null
  /** Per-conversation store rows, for a switch between two open conversations. */
  cachedById?: Record<string, BoardViewPost>
  getBoardPost?: () => Promise<BoardPost>
  getBoardMessages?: () => Promise<BoardPostMessage[]>
  /** `?m=` deep-link target appended to the panel URL. */
  highlightMessageId?: string
  /** `?stash=` drafts-explorer restore param appended to the panel URL. */
  stashParam?: string
  /** Conversation the panel opens on (defaults to the shared fixture id). */
  conversationId?: string
}) {
  const getBoardPost = vi.fn(opts.getBoardPost ?? (async () => makePost()))
  const getBoardMessages = vi.fn(
    opts.getBoardMessages ?? (async () => [makeMessage({ id: "msg_2", contentMarkdown: "Reply two body." })])
  )
  if (opts.cachedById) {
    const byId = opts.cachedById
    vi.spyOn(boardStoreModule, "useBoardPost").mockImplementation(((_workspaceId: string, id: string | null) =>
      id ? (byId[id] ?? null) : null) as never)
  } else {
    vi.spyOn(boardStoreModule, "useBoardPost").mockReturnValue(opts.cached as never)
  }

  const mParam =
    (opts.highlightMessageId ? `&m=${opts.highlightMessageId}` : "") +
    (opts.stashParam ? `&stash=${opts.stashParam}` : "")
  const startId = opts.conversationId ?? CONVERSATION_ID
  // Captures the router's navigate so a test can switch the panel to another
  // conversation in place (initialEntries only apply at mount).
  const nav: {
    openConversation: (id: string) => void
    openMessage: (messageId: string) => void
    workIn: (panelId: string) => void
  } = {
    openConversation: () => {},
    openMessage: () => {},
    workIn: () => {},
  }
  function Navigator() {
    const navigate = useNavigate()
    nav.workIn = usePanel().markCurrentPane
    nav.openConversation = (id) => navigate(`/w/${WORKSPACE_ID}/board?panel=conv:${id}`)
    nav.openMessage = (messageId) => navigate(`/w/${WORKSPACE_ID}/board?panel=conv:${startId}&m=${messageId}`)
    return null
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ServicesProvider services={{ conversations: { getBoardPost, getBoardMessages } as never }}>
          <SidebarProvider>
            <MemoryRouter initialEntries={[`/w/${WORKSPACE_ID}/board?panel=conv:${startId}${mParam}`]}>
              <TraceProvider>
                <PanelProvider>
                  <Navigator />
                  <BoardConversationPane workspaceId={WORKSPACE_ID} />
                </PanelProvider>
              </TraceProvider>
            </MemoryRouter>
          </SidebarProvider>
        </ServicesProvider>
      </TooltipProvider>
    </QueryClientProvider>
  )
  // A fresh element per render: re-rendering the SAME element object lets React
  // bail out of the subtree, and the new store snapshot would never be read.
  const { rerender } = render(tree())
  /** Push a new board-store snapshot (e.g. a `conversation:updated` membership
   *  change) and re-render the mounted panel against it. */
  const setCached = (post: BoardViewPost) => {
    vi.spyOn(boardStoreModule, "useBoardPost").mockReturnValue(post as never)
    rerender(tree())
  }
  return { getBoardPost, getBoardMessages, nav, queryClient, setCached }
}

beforeEach(async () => {
  // The panel seeds its backfill into IDB now, so a leaked conversation's rows
  // would widen the next test's member set.
  hiddenRowKeys = null
  await db.conversationMessages.clear()
  await db.drafts.clear()
  __resetConversationMessageSnapshots()
  // `virtua` measures its viewport through a ResizeObserver, which jsdom's
  // zero-height layout never fires, so the real scroller renders zero rows here.
  // Swap it for a passthrough with the same DOM shape — same scroller element,
  // same `contentRef` box, same row wrappers — so `useTimelineScroll`, the
  // auto-read observer and every row assertion still run against real nodes.
  // The windowing itself is verified in a browser spec.
  vi.spyOn(virtualizedScrollerModule, "VirtualizedScroller").mockImplementation(
    ({
      items,
      registerScroller,
      contentRef,
      onScroll,
      className,
      style,
      scrollerProps,
      itemClassName,
      listRef,
      startMargin,
      footer,
      overlay,
      mask,
      skeleton,
      isInitialSettling,
      scrollKey,
      hasRenderedContent,
    }) => {
      if (items.length === 0) return hasRenderedContent ? <div className="h-full" aria-hidden /> : <>{skeleton}</>
      const hidden = hiddenRowKeys
      const rendered = hidden == null ? items : items.filter((item) => !hidden.includes(item.key))
      if (hidden != null) {
        const topIndex = items.findIndex((item) => !hidden.includes(item.key))
        listRef.current = { findItemIndex: () => topIndex, scrollOffset: 0 } as never
      }
      return (
        <>
          <div
            {...scrollerProps}
            key={scrollKey}
            ref={registerScroller}
            className={["h-full overflow-y-auto overflow-x-hidden overscroll-y-contain", className]
              .filter(Boolean)
              .join(" ")}
            style={{ overflowAnchor: "none", ...style }}
            onScroll={onScroll}
          >
            <div ref={contentRef}>
              {startMargin != null && (
                <div
                  aria-hidden={startMargin.content == null}
                  className="flex flex-col justify-end overflow-hidden"
                  style={{ height: startMargin.heightPx }}
                >
                  {startMargin.content}
                </div>
              )}
              {rendered.map((item) => (
                <div key={item.key} className={itemClassName}>
                  {item.node}
                </div>
              ))}
              {footer}
            </div>
          </div>
          {overlay}
          {isInitialSettling && (
            <div aria-hidden data-testid="settle-mask" className="pointer-events-none absolute inset-0 z-10">
              {mask ?? skeleton}
            </div>
          )}
        </>
      )
    }
  )
  // Default composer stub: the real form (desktop always-open since the
  // thread-semantics ruling) pulls auth/mention providers this harness doesn't
  // mount. Tests that inspect composer props install their own spy.
  vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation(() => (
    <button type="button">Write a reply…</button>
  ))
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue(undefined as never)
  // The panel holds its first paint until read state is decidable for every
  // stream it spans (the reveal gate). In production the workspace unread
  // bootstrap is already in IDB before the panel can mount (CoordinatedLoading
  // gates the app on `idbUnreadState !== undefined`), so the harness seeds the
  // same baseline: the conversation's stream, fully read. Per-STREAM decidability
  // is not guaranteed by that gate — see the "reveals anyway" test above. Tests
  // about the divider install their own frontier over this (installReadState).
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue({
    workspaceId: WORKSPACE_ID,
    readMessageIds: {},
    unreadCounts: { stream_1: 0 },
    _cachedAt: 0,
  } as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamReadStates").mockReturnValue([] as never)
  // The panel resolves its host stream type from the synced IDB row.
  vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue({ id: "stream_1", type: "channel" } as never)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
  vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_usr_me" } as ReturnType<typeof authModule.useUser>)
  // BoardCard hosts the inline branch composer, whose queue hook needs the
  // pending-messages provider — stub the hook so the harness stays lean.
  vi.spyOn(queueDraftModule, "useQueueDraftMessage").mockReturnValue({
    queueDraftMessage: vi.fn().mockResolvedValue({ clientId: "client_1" }),
    currentUserId: "usr_me",
  } as unknown as ReturnType<typeof queueDraftModule.useQueueDraftMessage>)
  vi.spyOn(messageReactionsModule, "useMessageReactions").mockReturnValue({
    addReaction: vi.fn(),
    removeReaction: vi.fn(),
    toggleReaction: vi.fn(),
    toggleByEmoji: vi.fn(),
  } as unknown as ReturnType<typeof messageReactionsModule.useMessageReactions>)
  // The panel declares its conversation's streams to the SyncEngine (own slot).
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    setBoardStreamIds: vi.fn(),
    setPanelStreamIds: vi.fn(),
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({ openUserProfile: vi.fn(), openBotProfile: vi.fn() })
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { timezone: "UTC", locale: "en-US" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
})

afterEach(() => {
  resetConversationReplyOpenStoreCache()
  vi.restoreAllMocks()
})

// 43 cases, each mounting the real panel tree (INV-39) with IDB seeding and a
// user-event session. In isolation the file is comfortably inside the 5s
// default and passes repeatedly; in a full-suite run on a loaded machine
// individual cases starve past it — a different one each time, which is
// contention, not a hang. This raise reduces that but does not eliminate it, so
// a failure here still deserves a look rather than a re-run. Every assertion is
// unchanged.
vi.setConfig({ testTimeout: 20_000 })

describe("ConversationPanel", () => {
  let restoreRect: (() => void) | null = null
  afterEach(() => {
    restoreRect?.()
    restoreRect = null
  })

  it("holds the column at the skeleton until read state is decidable (one reveal, not three)", async () => {
    // The workspace unread bootstrap hasn't landed: the divider can't be placed
    // yet, so painting rows now would show them once and then re-paint with the
    // marker. Nothing from the conversation renders until it resolves.
    vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue(undefined as never)
    mountPanel({ cached: asCached(makePost()) })

    await waitFor(() => expect(document.querySelector(".animate-pulse")).toBeTruthy())
    expect(screen.queryByText("Opening message body.")).toBeNull()
  })

  it("should reveal the rows without a divider when a spanned thread leg's read state can never resolve", async () => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue({
      workspaceId: WORKSPACE_ID,
      readMessageIds: {},
      unreadCounts: {},
      _cachedAt: 0,
    } as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamReadStates").mockReturnValue([] as never)
    mountPanel({ cached: asCached(makePost()) })

    await waitFor(() => expect(document.querySelector(".animate-pulse")).toBeTruthy())
    expect(await screen.findByText("Opening message body.", undefined, { timeout: 5000 })).toBeTruthy()
  })

  it("should give the reply composer the thread when a thread-anchored conversation has no replies yet", async () => {
    let lastActiveStreamId: string | null | undefined
    vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation((props) => {
      lastActiveStreamId = props.lastActiveStreamId
      return <></>
    })
    const post = makePost()
    post.conversation = { ...post.conversation, streamId: "stream_thread", messageIds: ["msg_1"] }
    post.openingMessage = makeMessage({ id: "msg_1", streamId: "stream_1" })
    post.recentMessages = []
    post.totalReplies = 0
    mountPanel({ cached: asCached(post), getBoardMessages: async () => [] })

    await screen.findByText("Opening message body.")
    expect(lastActiveStreamId).toBe("stream_thread")
  })

  it("should keep the reply composer mounted when a mobile composer takes the floating slot", async () => {
    slotClaim.mounts = 0
    vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation(() => <SlotClaimant />)
    mountPanel({ cached: asCached(makePost()) })
    await screen.findByText("Opening message body.")

    act(() => slotClaim.setHeld(true))

    const claimant = await screen.findByTestId("slot-claimant")
    expect({ hidden: claimant.closest("div.hidden") !== null, mounts: slotClaim.mounts }).toEqual({
      hidden: true,
      mounts: 1,
    })
  })

  it("opens the reply composer for a ?stash= deep link whose row belongs to its reply scope", async () => {
    // The drafts explorer deep-links a stashed board reply to the panel; the
    // collapsed resting affordance mounts no composer, so the panel itself must
    // open the form for the stash restore to have a consumer.
    await seedStashRow("draft_owned", boardReplyDraftKey(CONVERSATION_ID))
    let captured: number | undefined
    vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation((props) => {
      captured = props.openReplySignal
      return <></>
    })
    mountPanel({ cached: asCached(makePost()), stashParam: "draft_owned" })
    await screen.findByText("Opening message body.")
    await waitFor(() => expect(captured).toBe(1))
  })

  it("flashes the ?m= deep-link target row and leaves the others unhighlighted", async () => {
    mountPanel({ cached: asCached(makePost()), highlightMessageId: "msg_2" })
    const replyBody = await screen.findByText("Reply two body.")
    expect(replyBody.closest(".animate-highlight-flash")).toBeTruthy()

    const openingBody = screen.getByText("Opening message body.")
    expect(openingBody.closest(".animate-highlight-flash")).toBeNull()
  })

  it("shares a conversation row with a conversation-aware pointer (conversationId in the handoff)", async () => {
    const user = userEvent.setup()
    // Give the share picker one selectable target channel.
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
      { id: "stream_target", type: "channel", slug: "general", displayName: null, visibility: "public" },
    ] as never)
    const queueSpy = vi.spyOn(shareHandoffModule, "queueShareHandoff").mockImplementation(() => {})

    mountPanel({ cached: asCached(makePost()) })
    await screen.findByText("Opening message body.")

    const [firstRowMenu] = screen.getAllByRole("button", { name: "Message actions" })
    await user.click(firstRowMenu)
    await user.click(await screen.findByText("Share message"))

    // The cross-stream picker opens; selecting a target queues the share.
    await user.click(await screen.findByText("#general"))

    expect(queueSpy).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "stream_target",
      expect.objectContaining({ messageId: "msg_1", conversationId: CONVERSATION_ID })
    )
  })

  it("shows a not-found state when the conversation is gone/unreadable", async () => {
    mountPanel({
      cached: null,
      getBoardPost: async () => {
        throw new Error("404")
      },
    })
    expect(await screen.findByText("Couldn't open this conversation")).toBeTruthy()
    // `notFound` is terminal with `post` null, so a readiness signal keyed only on
    // `post` latches the phase at "skeleton" and shimmers the header forever above
    // a state that has already resolved. The skeleton only appears once
    // SKELETON_DELAY_MS has elapsed, so the assertion has to outlive that timer to
    // mean anything.
    await new Promise((resolve) => setTimeout(resolve, SKELETON_DELAY_MS + 150))
    expect(document.querySelectorAll(".animate-pulse").length).toBe(0)
  })

  it("lets the author edit their own row in place, swapping the body for the editor", async () => {
    // The shared row hosts the timeline's MessageEditForm; stub the real
    // tiptap editor to a textarea (name = ariaLabel) so we assert the wiring,
    // not the editor internals.
    spyOnExport(editorModule, "RichEditor").mockReturnValue((({
      ariaLabel,
      placeholder,
    }: {
      ariaLabel: string
      placeholder?: string
    }) => <textarea aria-label={ariaLabel} placeholder={placeholder} />) as unknown as typeof editorModule.RichEditor)
    vi.spyOn(editorModule, "DocumentEditorModal").mockImplementation(
      (() => null) as unknown as typeof editorModule.DocumentEditorModal
    )
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      update: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)

    const user = userEvent.setup()
    mountPanel({ cached: asCached(makePost()) })
    await screen.findByText("Opening message body.")

    const [firstRowMenu] = screen.getAllByRole("button", { name: "Message actions" })
    await user.click(firstRowMenu)
    await user.click(await screen.findByText("Edit message"))

    // The inline editor takes over the row; the rendered body is gone.
    expect(screen.getByRole("textbox", { name: "Edit message" })).toBeTruthy()
    expect(screen.queryByText("Opening message body.")).toBeNull()
  })

  it("offers a standalone Delete message action that confirms then deletes the row", async () => {
    const deleteMessage = vi.fn().mockResolvedValue({})
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      delete: deleteMessage,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)

    const user = userEvent.setup()
    mountPanel({ cached: asCached(makePost()) })
    await screen.findByText("Opening message body.")

    const [firstRowMenu] = screen.getAllByRole("button", { name: "Message actions" })
    await user.click(firstRowMenu)
    await user.click(await screen.findByText("Delete message"))

    // The owner-only action opens the same confirm dialog as clear-to-empty.
    await user.click(await screen.findByRole("button", { name: "Delete" }))
    await waitFor(() => expect(deleteMessage).toHaveBeenCalledWith(WORKSPACE_ID, "msg_1"))
  })

  /**
   * The panel's read state comes from the workspace caches (INV-62: read state
   * lives in stream_read_state, never on membership) — seed a frontier row and
   * the unread singleton so `deriveRowState` resolves for real. `frontier` is a
   * live box so a test can flip rows to read mid-session (what auto-read does).
   */
  function installReadState(initial: { lastReadAt: string | null }) {
    const box = { lastReadAt: initial.lastReadAt }
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamReadStates").mockImplementation((() => [
      {
        id: `${WORKSPACE_ID}:stream_1`,
        workspaceId: WORKSPACE_ID,
        streamId: "stream_1",
        lastReadEventId: "evt_1",
        lastReadSequence: null,
        lastReadAt: box.lastReadAt,
        _cachedAt: 0,
      },
    ]) as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockImplementation((() => ({
      workspaceId: WORKSPACE_ID,
      readMessageIds: {},
      unreadCounts: {},
      _cachedAt: 0,
    })) as never)
    return box
  }

  /** Two rows from another author, an hour apart, so a frontier can split them.
   *  The backfill returns the same rows, so the server path can't quietly
   *  replace the unread reply with the default own-authored fixture. */
  function unreadFixture() {
    const reply = makeMessage({
      id: "msg_2",
      authorId: "usr_other",
      contentMarkdown: "Reply two body.",
      createdAt: "2026-06-22T12:00:00.000Z",
    })
    return { cached: asCached(postWithUnread()), getBoardMessages: async () => [reply] }
  }

  function postWithUnread(): BoardPost {
    const post = makePost()
    post.openingMessage = makeMessage({
      id: "msg_1",
      authorId: "usr_other",
      createdAt: "2026-06-22T11:00:00.000Z",
    })
    post.recentMessages = [
      makeMessage({
        id: "msg_2",
        authorId: "usr_other",
        contentMarkdown: "Reply two body.",
        createdAt: "2026-06-22T12:00:00.000Z",
      }),
    ]
    return post
  }

  /**
   * True adjacency, not just ordering: the divider must follow `afterMessageId`
   * and precede `messageId`. Asserting only "the divider comes before the row"
   * passes for a divider misplaced any number of rows earlier, which is the
   * failure this helper exists to catch.
   */
  function dividerIsRightBefore(messageId: string, afterMessageId: string | null) {
    const divider = screen.getByText("New")
    const row = document.querySelector(`[data-message-id="${messageId}"]`)
    if (!row) throw new Error(`row ${messageId} not rendered`)
    const followsTarget = (divider.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    if (!followsTarget) return false
    if (afterMessageId === null) return true
    const previous = document.querySelector(`[data-message-id="${afterMessageId}"]`)
    if (!previous) throw new Error(`row ${afterMessageId} not rendered`)
    return (divider.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
  }

  it("opens at the unread divider instead of the tail when unread rows exist", async () => {
    installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installRowLayout()
    try {
      mountPanel(unreadFixture())
      await screen.findByText("Reply two body.")

      // msg_2 (row 1) pinned near the top, not the tail (scrollTop 800).
      await waitFor(() => expect(scroller().scrollTop).toBe(rowStartScrollTop(1)))
      expect(dividerIsRightBefore("msg_2", "msg_1")).toBe(true)
    } finally {
      restore()
    }
  })

  it("lets the ?m= deep link win over the unread marker", async () => {
    installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installRowLayout()
    try {
      // Deep link to the READ row while msg_2 is the marker: only one of the two
      // can own the viewport, and the explicit link is the user's intent.
      mountPanel({ ...unreadFixture(), highlightMessageId: "msg_1" })
      await screen.findByText("Reply two body.")

      // msg_1 (row 0) centred; the marker's own landing (scrollTop 344) lost.
      await waitFor(() => expect(scroller().scrollTop).toBe(rowCenterScrollTop(0)))
      // The divider still draws — the marker is a landmark, not a scroll claim.
      expect(dividerIsRightBefore("msg_2", "msg_1")).toBe(true)
    } finally {
      restore()
    }
  })

  it("shows the N-new banner while the divider sits above the viewport, and dismissing it tails the bottom", async () => {
    installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installRowLayout()
    try {
      const user = userEvent.setup()
      mountPanel(unreadFixture())
      await screen.findByText("Reply two body.")
      await waitFor(() => expect(scroller().scrollTop).toBe(rowStartScrollTop(1)))

      // The reader scrolls past the marker row, which puts it above the viewport.
      // `pointerDown` first: without a real gesture the landing's refine loop
      // keeps re-pinning row 1 on its own for MAX_MS, and the banner-click
      // assertion below would hold whether or not the click did anything.
      const el = scroller()
      await new Promise((r) => setTimeout(r, 200))
      act(() => fireEvent.pointerDown(el))
      el.scrollTop = 600
      act(() => fireEvent.scroll(el))

      const banner = await screen.findByRole("button", { name: "1 new message" })
      await user.click(banner)
      await waitFor(() => expect(el.scrollTop).toBe(rowStartScrollTop(1)))

      await user.click(screen.getByRole("button", { name: "Dismiss unread marker" }))
      await waitFor(() => expect(el.scrollTop).toBe(800))
      await waitFor(() => expect(screen.queryByText("New")).toBeNull())
    } finally {
      restore()
    }
  })

  it("re-scrolls to the marker when the panel returns to a conversation it already opened at", async () => {
    // The body is not keyed on the conversation, so a switch away and back keeps
    // the same mount: the one-shot must reset per conversation, or the revisit
    // re-latches the same message id, matches the stale ref, and scrolls nowhere
    // at all (skipInitialScroll suppresses the tail scroll too).
    installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installRowLayout()
    try {
      const second = postWithUnread()
      second.conversation = { ...second.conversation, id: "conv_2", messageIds: ["msg_9"] }
      second.openingMessage = makeMessage({
        id: "msg_9",
        authorId: "usr_other",
        contentMarkdown: "Second conversation opener.",
        // Below the frontier: B is fully read, so its marker is null and the
        // one-shot effect early-returns without ever touching the ref.
        createdAt: "2026-06-22T11:00:00.000Z",
      })
      second.recentMessages = []
      second.totalReplies = 0
      const { nav } = mountPanel({
        cachedById: { [CONVERSATION_ID]: asCached(postWithUnread()), conv_2: asCached(second) },
        getBoardMessages: async () => [
          makeMessage({
            id: "msg_2",
            authorId: "usr_other",
            contentMarkdown: "Reply two body.",
            createdAt: "2026-06-22T12:00:00.000Z",
          }),
        ],
      })
      await screen.findByText("Reply two body.")
      await waitFor(() => expect(scroller().scrollTop).toBe(rowStartScrollTop(1)))

      act(() => nav.openConversation("conv_2"))
      await screen.findByText("Second conversation opener.")

      act(() => nav.openConversation(CONVERSATION_ID))
      await screen.findByText("Reply two body.")
      await waitFor(() => expect(scroller().scrollTop).toBe(rowStartScrollTop(1)))
    } finally {
      restore()
    }
  })

  it("keeps the divider in place when auto-read marks the rows read (R6)", async () => {
    // The regression the whole chunk exists to avoid: auto-read starts clearing
    // the live unread the moment the panel paints. A marker latched anywhere but
    // in render would move to the tail or vanish on that commit.
    const frontier = installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installScrollMetrics()
    try {
      mountPanel(unreadFixture())
      await screen.findByText("Reply two body.")
      expect(dividerIsRightBefore("msg_2", "msg_1")).toBe(true)

      // Everything is read now; force a re-render through an unrelated signal.
      frontier.lastReadAt = "2026-06-22T23:00:00.000Z"
      act(() => requestConversationReplyOpen(WORKSPACE_ID, CONVERSATION_ID))

      await waitFor(() => expect(screen.getByText("New")).toBeTruthy())
      expect(dividerIsRightBefore("msg_2", "msg_1")).toBe(true)
    } finally {
      restore()
    }
  })

  it("should land a new ?m= in the same conversation after the reader has scrolled", async () => {
    installReadState({ lastReadAt: "2026-06-22T11:30:00.000Z" })
    const restore = installRowLayout()
    try {
      const { nav } = mountPanel(unreadFixture())
      await screen.findByText("Reply two body.")
      await waitFor(() => expect(scroller().scrollTop).toBe(rowStartScrollTop(1)))

      const el = scroller()
      await new Promise((r) => setTimeout(r, 200))
      act(() => fireEvent.pointerDown(el))
      el.scrollTop = 600
      act(() => fireEvent.scroll(el))

      act(() => nav.workIn(`conv:${CONVERSATION_ID}`))
      act(() => nav.openMessage("msg_1"))
      await waitFor(() => expect(el.scrollTop).toBe(rowCenterScrollTop(0)))
    } finally {
      restore()
    }
  })

  it("should lift the settle mask when ?m= names a message outside the conversation", async () => {
    const restore = installRowLayout()
    try {
      mountPanel({ cached: asCached(makePost()), highlightMessageId: "msg_elsewhere" })
      await screen.findByText("Reply two body.")

      await waitFor(() => expect(screen.queryByTestId("settle-mask")).toBeNull(), { timeout: 3000 })
    } finally {
      restore()
    }
  })

  it("keeps the deep-linked row when the backfill lands", async () => {
    const restore = installRowLayout()
    try {
      const post = makePost()
      // Rail is short of the server's count → the panel backfills, growing the
      // row list after first paint.
      post.conversation.messageIds = ["msg_1", "msg_2", "msg_3", "msg_4"]
      post.totalReplies = 3
      mountPanel({
        cached: asCached(post),
        highlightMessageId: "msg_2",
        getBoardMessages: async () => [
          makeMessage({ id: "msg_2", contentMarkdown: "Reply two body." }),
          makeMessage({ id: "msg_3", contentMarkdown: "Backfilled reply three." }),
          makeMessage({ id: "msg_4", contentMarkdown: "Backfilled reply four." }),
        ],
      })
      await screen.findByText("Backfilled reply four.")

      // msg_2 (row 1) stays centred; the three rows the backfill appended below
      // it must not drag the viewport to the new tail (scrollTop 1600).
      await waitFor(() => expect(scroller().scrollTop).toBe(rowCenterScrollTop(1)))
    } finally {
      restore()
    }
  })
})

/** A non-message event on the conversation's stream, seeded into IDB so the panel
 *  reads it off the same rail the board card does. */
function cachedStreamEvent(eventType: EventType, seconds: number, payload: Record<string, unknown>): CachedEvent {
  return {
    id: `${eventType}_${seconds}`,
    workspaceId: WORKSPACE_ID,
    streamId: "stream_1",
    sequence: String(seconds),
    _sequenceNum: seconds,
    eventType,
    payload,
    actorId: "persona_1",
    actorType: "persona",
    createdAt: `2026-06-22T12:00:${String(seconds).padStart(2, "0")}.000Z`,
    _cachedAt: seconds,
  }
}

describe("ConversationPanel event rows", () => {
  beforeEach(async () => {
    __clearBoardRailRegistry()
    resetAgentActivityStore()
    await db.events.clear()
  })
  afterEach(async () => {
    __clearBoardRailRegistry()
    resetAgentActivityStore()
    await db.events.clear()
  })

  it("shows a delegation card for its conversation's delegation, and not another's", async () => {
    await db.events.bulkPut([
      cachedStreamEvent("delegation:created", 30, {
        delegationId: "dlg_1",
        title: "Add rate limiting",
        brief: "Token bucket.",
        contextRefs: [],
        sourceConversationId: CONVERSATION_ID,
      }),
      cachedStreamEvent("delegation:status_changed", 40, { delegationId: "dlg_1", status: "running" }),
      cachedStreamEvent("delegation:created", 50, {
        delegationId: "dlg_2",
        title: "Somebody else's task",
        brief: "Not here.",
        contextRefs: [],
        sourceConversationId: "conv_other",
      }),
    ])
    mountPanel({ cached: asCached(makePost()) })
    expect(await screen.findByText("Add rate limiting")).toBeTruthy()
    expect(screen.getByText(/· Running$/)).toBeTruthy()
    expect(screen.queryByText("Somebody else's task")).toBeNull()
  })

  it("offers Redirect on a running agent trace, which bumps the panel composer's open signal", async () => {
    const user = userEvent.setup()
    const socket = { on: () => socket, off: () => socket, emit: () => socket } as unknown as Socket
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    let openReplySignal: number | undefined
    vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation((props) => {
      openReplySignal = props.openReplySignal
      return <div data-testid="panel-composer" />
    })
    await db.events.bulkPut([
      cachedStreamEvent("agent_session:started", 30, {
        sessionId: "sess_run",
        triggerMessageId: "msg_1",
        personaName: "Ariadne",
      }),
    ])
    mountPanel({ cached: asCached(makePost()) })

    const redirect = await screen.findByRole("button", { name: "Redirect" })
    const before = openReplySignal ?? 0
    await user.click(redirect)
    await waitFor(() => expect(openReplySignal ?? 0).toBeGreaterThan(before))
  })
})

/** A `message_created` row on the conversation's stream, seeded into IDB so the
 *  panel reads it off the same rail the board card does. */
function cachedMessageEvent(messageId: string, contentMarkdown: string, seconds: number, deletedAt?: string) {
  const event = cachedStreamEvent("message_created", seconds, { messageId, contentMarkdown, reactions: {}, deletedAt })
  return { ...event, id: `evt_${messageId}`, actorId: "usr_me", actorType: "user" as const }
}

function postWithDeletedReply(): BoardPost {
  const post = makePost()
  post.conversation.messageIds = ["msg_1", "msg_2", "msg_3"]
  post.openingMessage = makeMessage({ id: "msg_1", createdAt: "2026-06-22T12:00:10.000Z" })
  post.recentMessages = [
    makeMessage({ id: "msg_2", contentMarkdown: "Reply two body.", createdAt: "2026-06-22T12:00:20.000Z" }),
  ]
  post.totalReplies = 1
  return post
}

/**
 * The call count once it stops moving: polls until two consecutive reads agree,
 * so "no further fetch" is decided by the query actually going idle rather than
 * by a fixed sleep.
 */
async function stableCallCount(spy: { mock: { calls: unknown[] } }): Promise<number> {
  let last = -1
  let repeats = 0
  await waitFor(() => {
    const count = spy.mock.calls.length
    repeats = count === last ? repeats + 1 : 0
    last = count
    expect(repeats).toBeGreaterThan(0)
  })
  return last
}

describe("ConversationPanel backfill merge", () => {
  beforeEach(async () => {
    __clearBoardRailRegistry()
    await db.events.clear()
  })
  afterEach(async () => {
    __clearBoardRailRegistry()
    await db.events.clear()
  })

  it("renders every member, whichever cache holds its body", async () => {
    // Membership comes from the conversation; bodies come from whichever layer has
    // them. msg_3 rides the rail, msg_2 and msg_9 come off the backfill.
    const post = makePost()
    post.conversation.messageIds = ["msg_1", "msg_2", "msg_3", "msg_9"]
    post.totalReplies = 3
    await db.events.bulkPut([
      cachedMessageEvent("msg_1", "Opening message body.", 10),
      cachedMessageEvent("msg_3", "Live reply the snapshot predates.", 30),
    ])
    mountPanel({
      cached: asCached(post),
      getBoardMessages: async () => [
        makeMessage({ id: "msg_2", contentMarkdown: "Reply two body.", createdAt: "2026-06-22T12:00:20.000Z" }),
        makeMessage({ id: "msg_9", contentMarkdown: "Backfilled member.", createdAt: "2026-06-22T12:00:40.000Z" }),
      ],
    })

    expect(await screen.findByText("Backfilled member.")).toBeTruthy()
    expect(screen.getByText("Live reply the snapshot predates.")).toBeTruthy()
    expect(screen.getByText("Reply two body.")).toBeTruthy()
  })

  it("never renders a backfilled row the membership doesn't list", async () => {
    // Membership is the rendering authority: a fetched snapshot supplies bodies,
    // never members, so a row the conversation no longer lists stays invisible.
    const post = makePost()
    post.conversation.messageIds = ["msg_1", "msg_2", "msg_3"]
    post.totalReplies = 2
    await db.events.bulkPut([
      cachedMessageEvent("msg_1", "Opening message body.", 10),
      cachedMessageEvent("msg_2", "Reply two body.", 20),
    ])
    mountPanel({
      cached: asCached(post),
      getBoardMessages: async () => [
        makeMessage({ id: "msg_2", contentMarkdown: "Reply two body.", createdAt: "2026-06-22T12:00:20.000Z" }),
        makeMessage({ id: "msg_9", contentMarkdown: "Moved away.", createdAt: "2026-06-22T12:00:40.000Z" }),
      ],
    })
    expect(await screen.findByText("Reply two body.")).toBeTruthy()

    await act(async () => {
      await db.events.bulkPut([cachedMessageEvent("msg_3", "Reply three body.", 30)])
    })
    expect(await screen.findByText("Reply three body.")).toBeTruthy()
    expect(screen.queryByText("Moved away.")).toBeNull()
  })

  it("a response that predates a re-file cannot resurrect the moved row, and does not loop", async () => {
    // The race: the fetch left the server BEFORE `msg_9` was re-filed elsewhere,
    // so its rows name a non-member. It must not render, and because
    // `hasUnknownMembers` reads membership (all local) there is no refetch loop.
    const post = makePost()
    post.conversation.messageIds = ["msg_1", "msg_2"]
    post.totalReplies = 1
    const { getBoardMessages } = mountPanel({
      cached: asCached(post),
      getBoardMessages: async () => [
        makeMessage({ id: "msg_1", contentMarkdown: "Opening message body." }),
        makeMessage({ id: "msg_2", contentMarkdown: "Reply two body.", createdAt: "2026-06-22T12:00:20.000Z" }),
        makeMessage({ id: "msg_9", contentMarkdown: "Re-filed elsewhere.", createdAt: "2026-06-22T12:00:40.000Z" }),
      ],
    })

    expect(await screen.findByText("Reply two body.")).toBeTruthy()
    expect(await stableCallCount(getBoardMessages)).toBe(1)
    expect(screen.queryByText("Re-filed elsewhere.")).toBeNull()
  })
})

describe("ConversationPanel deleted messages", () => {
  beforeEach(async () => {
    __clearBoardRailRegistry()
    await db.events.clear()
  })
  afterEach(async () => {
    __clearBoardRailRegistry()
    await db.events.clear()
  })

  it("shows a tombstone, not the pre-deletion body, when the conversation is backfilled from the server", async () => {
    // No rail rows: the panel takes the server backfill path. The body is included
    // on the wire row deliberately — the panel must render the tombstone off
    // `deletedAt` alone, not trust the payload to be blank.
    const post = postWithDeletedReply()
    mountPanel({
      cached: asCached({ ...post, totalReplies: 2 }),
      getBoardMessages: async () => [
        makeMessage({ id: "msg_2", contentMarkdown: "Reply two body.", createdAt: "2026-06-22T12:00:20.000Z" }),
        makeMessage({
          id: "msg_3",
          contentMarkdown: "The deleted body.",
          createdAt: "2026-06-22T12:00:30.000Z",
          deletedAt: "2026-06-22T12:05:00.000Z",
        }),
      ],
    })

    expect(await screen.findByText("This message was deleted")).toBeTruthy()
    expect(screen.queryByText("The deleted body.")).toBeNull()
  })
})

describe("ConversationPanel settling mark", () => {
  function settlingPost(ids: string[]): BoardViewPost {
    return asCached({ ...makePost(), settlingMessageIds: ids })
  }
  function partsFor(messageId: string) {
    const row = document.querySelector(`[data-message-id="${messageId}"]`) as HTMLElement | null
    if (!row) throw new Error(`no row for ${messageId}`)
    return {
      row,
      rail: row.querySelector(".border-dashed") as HTMLElement | null,
      content: row.querySelector(".message-content") as HTMLElement | null,
    }
  }

  it("marks a settling row and leaves its settled neighbour untouched", async () => {
    // msg_1 provisional, msg_2 settled — one panel mount proves both directions
    // and that the mark rides the row, not the surface.
    mountPanel({ cached: settlingPost(["msg_1"]) })
    await screen.findByText("Opening message body.")
    await screen.findByText("Reply two body.")

    const settling = partsFor("msg_1")
    expect(settling.row.hasAttribute("data-settling")).toBe(true)
    expect(settling.rail?.className).toContain("border-muted-foreground/40")
    expect(settling.content?.className).toContain("opacity-70")

    const settled = partsFor("msg_2")
    expect(settled.row.hasAttribute("data-settling")).toBe(false)
    expect(settled.rail?.className).toContain("border-transparent")
    expect(settled.content?.className).not.toContain("opacity-")
  })
})

describe("backfill invalidation — mounted panel", () => {
  function withMembers(messageIds: string[]): BoardViewPost {
    const post = makePost()
    return asCached({ ...post, conversation: { ...post.conversation, messageIds } })
  }
  const bothMessages = async () => [
    makeMessage({ id: "msg_1" }),
    makeMessage({ id: "msg_2", contentMarkdown: "Reply two body." }),
  ]
  /** The mount-time fetch and the cold-start invalidation it answers both settle
   *  before the assertions below, which are about what the MEMBERSHIP CHANGE adds:
   *  wait until the response has landed in the store (the gate's "locally present"
   *  condition), then let any in-flight refetch drain. */
  async function settledCallCount(spy: ReturnType<typeof vi.fn>): Promise<number> {
    await waitFor(async () =>
      expect((await db.conversationMessages.toArray()).map((row) => row.messageId).sort()).toEqual(["msg_1", "msg_2"])
    )
    return await stableCallCount(spy)
  }

  it("refetches when a membership change gains an id in neither the rail nor the store", async () => {
    const { getBoardMessages, setCached } = mountPanel({
      cached: withMembers(["msg_1", "msg_2"]),
      getBoardMessages: bothMessages,
    })
    const baseline = await settledCallCount(getBoardMessages)

    act(() => setCached(withMembers(["msg_1", "msg_2", "msg_3"])))

    await waitFor(() => expect(getBoardMessages.mock.calls.length).toBeGreaterThan(baseline))
  })
})

describe("ConversationPanel — archived is read-only (INV-62)", () => {
  /** Per-id stream rows, so the anchor and its root can differ. */
  function seedStreams(rows: Record<string, Record<string, unknown>>) {
    vi.spyOn(streamStoreModule, "useStreamFromStore").mockImplementation(((
      workspaceId: string | undefined,
      id: string | undefined
    ) => (workspaceId === WORKSPACE_ID && id ? (rows[id] ?? undefined) : undefined)) as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation(((
      _workspaceId: string | undefined,
      select: (streams: unknown[]) => unknown
    ) => select(Object.entries(rows).map(([id, row]) => ({ id, ...row })))) as never)
  }

  /** Captures the docked composer's gating props without mounting the editor. */
  function captureComposer() {
    const captured: { disabled?: boolean; disabledReason?: string } = {}
    vi.spyOn(boardReplyComposerModule, "BoardReplyComposer").mockImplementation((props) => {
      captured.disabled = props.disabled
      captured.disabledReason = props.disabledReason
      return props.disabled && props.disabledReason ? (
        <div data-testid="composer-notice">{props.disabledReason}</div>
      ) : (
        <div data-testid="composer-form" />
      )
    })
    return captured
  }

  it("gates the composer and the sub-topic affordance when the anchor stream is archived", async () => {
    seedStreams({ stream_1: { id: "stream_1", type: "channel", archivedAt: "2026-01-01T00:00:00.000Z" } })
    const captured = captureComposer()
    const user = userEvent.setup()
    mountPanel({ cached: asCached(makePost()) })
    await screen.findByText("Opening message body.")

    expect(captured.disabled).toBe(true)
    expect(captured.disabledReason).toBe("This conversation has been archived. It can be read but not extended.")
    expect(screen.getByTestId("composer-notice")).toBeTruthy()
    expect(screen.queryByTestId("composer-form")).toBeNull()

    await user.click(screen.getAllByRole("button", { name: "Message actions" })[0]!)
    expect(screen.queryByText("New sub-topic")).toBeNull()
  })

  it("seals from the post's verdict when the anchor stream row is absent entirely", async () => {
    // Cold load with no resolvable chain: an absent anchor means "unknown", so
    // the post's effective-root verdict still applies.
    seedStreams({})
    const captured = captureComposer()
    mountPanel({ cached: asCached({ ...makePost(), rootArchived: true }) })
    await screen.findByText("Opening message body.")

    expect(captured.disabled).toBe(true)
    expect(captured.disabledReason).toBe(
      "The stream this conversation belongs to has been archived. It can be read but not extended."
    )
  })
})
