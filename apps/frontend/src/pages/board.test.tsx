import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { VirtualizerHandle } from "virtua"
import { Fragment, createElement, createRef, useContext, useLayoutEffect, type ReactNode } from "react"
import { BoardFeed, type BoardFeedHandle } from "@/components/board/board-feed"
import * as boardFeedListModule from "@/components/board/board-feed-list"
import { FeedRowHoldContext } from "@/components/board/feed-row-hold"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { BoardPost, BoardPostMessage, BoardView, ConversationWithStaleness } from "@threahq/types"
import { BoardPage } from "./board"
import * as boardStoreModule from "@/stores/board-store"
import { ServicesProvider, SidebarProvider, PanelProvider, MediaGalleryProvider, TraceProvider } from "@/contexts"
import { TooltipProvider } from "@/components/ui/tooltip"
import { workspaceKeys } from "@/hooks/use-workspaces"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as messageReactionsModule from "@/hooks/use-message-reactions"
import * as syncEngineModule from "@/sync/sync-engine"
import * as userProfileModule from "@/components/user-profile"
import * as contextsModule from "@/contexts"
import * as queueDraftModule from "@/hooks/use-queue-draft-message"
import * as boardViewsModule from "@/hooks/use-board-views"
import * as elementWidthModule from "@/hooks/use-element-width"
import * as boardExclusionsStoreModule from "@/stores/board-exclusions-store"
import { notifyComposePosted } from "@/stores/board-flash-store"
// eslint-disable-next-line no-restricted-imports -- test seeds IDB directly to drive the real rail read path
import { db } from "@/db"
import { resetConversationMessageSnapshots, seedConversationMessages } from "@/stores/conversation-messages-store"
import { __clearBoardDraftsRegistry } from "@/hooks/use-scope-draft-preview"
import { UNFILTERED_BOARD, boardViewKey } from "@/lib/board/filter-state"
import { saveBoardPlace } from "@/lib/board/place-storage"
import { boardReplyDraftKey, boardBranchReplyDraftKey, boardSubtopicDraftKey } from "@/lib/board/draft-keys"

const WORKSPACE_ID = "ws_1"

function makeConversation(overrides: Partial<ConversationWithStaleness> = {}): ConversationWithStaleness {
  const now = "2026-06-22T12:00:00.000Z"
  return {
    id: "conv_1",
    streamId: "stream_1",
    workspaceId: WORKSPACE_ID,
    messageIds: ["msg_1", "msg_2", "msg_3"],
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
    ...overrides,
  }
}

function makeOpeningMessage(overrides: Partial<BoardPostMessage> = {}): BoardPostMessage {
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

function makePost(
  convOverrides: Partial<ConversationWithStaleness> = {},
  msgOverrides: Partial<BoardPostMessage> | null = {},
  recentMessages: BoardPostMessage[] = [],
  totalReplies?: number
): BoardPost & { workspaceId: string } {
  const conversation = makeConversation(convOverrides)
  const openingMessage =
    msgOverrides === null ? null : makeOpeningMessage({ streamId: conversation.streamId, ...msgOverrides })
  return {
    workspaceId: WORKSPACE_ID,
    conversation,
    openingMessage,
    recentMessages,
    totalReplies: totalReplies ?? Math.max(0, conversation.messageIds.length - 1),
    streamIds: [
      ...new Set([
        conversation.streamId,
        ...(openingMessage ? [openingMessage.streamId] : []),
        ...recentMessages.map((m) => m.streamId),
      ]),
    ],
    settlingMessageIds: [],
    isMine: false,
  }
}

function makeBoardView(overrides: Partial<BoardView> = {}): BoardView {
  return {
    id: "boardview_1",
    name: "Channels, mine",
    baseLens: "mine",
    scopeStreamIds: [],
    scopeStreamTypes: ["channel"],
    scopeLabelIds: [],
    excludeStreamIds: [],
    excludeStreamTypes: [],
    excludeLabelIds: [],
    sortOrder: 0,
    ...overrides,
  }
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function mountBoard(
  posts: BoardPost[],
  opts: {
    nextCursor?: string | null
    fail?: boolean
    failMessages?: boolean
    entry?: string
    boardViews?: BoardView[]
    boardMessages?: BoardPostMessage[]
    page?: ReactNode
  } = {}
) {
  const {
    nextCursor = null,
    fail = false,
    failMessages = false,
    entry = `/w/${WORKSPACE_ID}/board`,
    boardViews,
    boardMessages = [],
    page = <BoardPage />,
  } = opts
  const listByWorkspace = vi.fn(async () => {
    if (fail) throw new Error("boom")
    return { posts, nextCursor }
  })
  const getBoardMessages = vi.fn(async () => {
    if (failMessages) throw new Error("boom")
    return boardMessages
  })
  vi.spyOn(boardStoreModule, "useBoardPosts").mockReturnValue(posts as never)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(workspaceKeys.bootstrap(WORKSPACE_ID), {
    boardViews: boardViews ?? [],
  })
  const buildTree = () => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ServicesProvider services={{ conversations: { listByWorkspace, getBoardMessages } as never }}>
          <SidebarProvider>
            <MemoryRouter initialEntries={[entry]}>
              <TraceProvider>
                <PanelProvider>
                  <MediaGalleryProvider>
                    <LocationProbe />
                    <Routes>
                      <Route path="/w/:workspaceId/board" element={page} />
                    </Routes>
                  </MediaGalleryProvider>
                </PanelProvider>
              </TraceProvider>
            </MemoryRouter>
          </SidebarProvider>
        </ServicesProvider>
      </TooltipProvider>
    </QueryClientProvider>
  )
  const { rerender } = render(buildTree())
  const rerenderWith = (nextPosts: BoardPost[]) => {
    vi.spyOn(boardStoreModule, "useBoardPosts").mockReturnValue(nextPosts as never)
    rerender(buildTree())
  }
  return { listByWorkspace, tree: buildTree(), rerender, rerenderWith }
}

beforeEach(async () => {
  localStorage.clear()
  await db.events.clear()
  await db.conversationMessages.clear()
  resetConversationMessageSnapshots()
  vi.spyOn(boardFeedListModule, "BoardFeedList").mockImplementation(({ children }) =>
    createElement(Fragment, null, children)
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue(undefined as never)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_me")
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
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    setBoardStreamIds: vi.fn(),
    setPanelStreamIds: vi.fn(),
  } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)
  vi.spyOn(userProfileModule, "useUserProfile").mockReturnValue({ openUserProfile: vi.fn(), openBotProfile: vi.fn() })
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { timezone: "UTC", locale: "en-US" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue({
    preferences: { boardDefaultLens: "all" },
  } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("BoardPage", () => {
  it("shows only the viewer's own conversations on the Mine lens", async () => {
    const mine = { ...makePost({ id: "conv_mine" }, { contentMarkdown: "My own topic." }), isMine: true }
    const notMine = { ...makePost({ id: "conv_other" }, { contentMarkdown: "Someone else's topic." }), isMine: false }
    mountBoard([mine, notMine], { entry: `/w/${WORKSPACE_ID}/board?lens=mine` })

    expect(await screen.findByText("My own topic.")).toBeTruthy()
    expect(screen.queryByText("Someone else's topic.")).toBeNull()
  })

  it("lands the bare `/board` entry alias on the viewer's home-lens preference", async () => {
    vi.mocked(contextsModule.usePreferencesOptional).mockReturnValue({
      preferences: { boardDefaultLens: "mine" },
    } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
    const mine = { ...makePost({ id: "conv_mine" }, { contentMarkdown: "My own topic." }), isMine: true }
    const notMine = { ...makePost({ id: "conv_other" }, { contentMarkdown: "Someone else's topic." }), isMine: false }
    mountBoard([mine, notMine], { entry: `/w/${WORKSPACE_ID}/board` })

    expect(await screen.findByText("My own topic.")).toBeTruthy()
    expect(screen.queryByText("Someone else's topic.")).toBeNull()
  })

  it("bounces bare `/board` to the saved-view home when one is set", async () => {
    vi.mocked(contextsModule.usePreferencesOptional).mockReturnValue({
      preferences: { boardDefaultLens: "all", boardDefaultViewId: "boardview_1" },
    } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
    mountBoard([], { boardViews: [makeBoardView()] })
    const probe = await screen.findByTestId("location")
    await vi.waitFor(() => expect(probe.textContent).toBe(`/w/${WORKSPACE_ID}/board?lens=mine&is=channel`))
  })

  it("has the backfilled older leads in the card's FIRST revealed frame", async () => {
    const older = [
      makeOpeningMessage({ id: "m3", contentMarkdown: "Older lead three." }),
      makeOpeningMessage({ id: "m4", contentMarkdown: "Older lead four." }),
    ]
    const newest = makeOpeningMessage({ id: "m5", contentMarkdown: "Newest reply body." })
    await seedConversationMessages(WORKSPACE_ID, "conv_1", [...older, newest])
    await db.events.put({
      id: "evt_m5",
      workspaceId: WORKSPACE_ID,
      streamId: "stream_1",
      sequence: "50",
      _sequenceNum: 50,
      eventType: "message_created",
      payload: { messageId: "m5", contentMarkdown: "Newest reply body.", reactions: {} },
      actorId: "usr_me",
      actorType: "user",
      createdAt: "2026-06-22T12:00:00.000Z",
      _cachedAt: 50,
    })

    mountBoard([makePost({ messageIds: ["m1", "m3", "m4", "m5"] }, { id: "m1" }, [newest])], {
      boardMessages: [...older, newest],
    })

    await screen.findByText("Newest reply body.")
    expect(screen.getByText("Older lead three.")).toBeTruthy()
    expect(screen.getByText("Older lead four.")).toBeTruthy()
  })

  it("should list hand-picked filters under the header", async () => {
    mountBoard([], { entry: `/w/${WORKSPACE_ID}/board?lens=mine&in=stream_9`, boardViews: [makeBoardView()] })

    expect(await screen.findByRole("button", { name: "Board view: Custom" })).toBeTruthy()
    const line = within(screen.getByRole("group", { name: "Board filters" }))
    expect(line.getByRole("button", { name: "Remove Unknown stream from the board scope" })).toBeTruthy()
    expect(line.getByRole("link", { name: "Clear" }).getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/board?lens=all`)
  })

  it("should not repeat a saved view's filters under the header", async () => {
    mountBoard([], { entry: `/w/${WORKSPACE_ID}/board?lens=mine&is=channel`, boardViews: [makeBoardView()] })

    expect(await screen.findByRole("button", { name: "Board view: Channels, mine" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Filter, 1 on" })).toBeTruthy()
    expect(screen.queryByRole("group", { name: "Board filters" })).toBeNull()
  })

  it("should hold the filter line back until the saved views have loaded", async () => {
    vi.spyOn(boardViewsModule, "useBoardViews").mockReturnValue({
      data: undefined,
      isFetched: false,
      isPaused: false,
    } as never)
    mountBoard([], { entry: `/w/${WORKSPACE_ID}/board?lens=mine&is=channel` })

    expect(await screen.findByRole("button", { name: "Filter, 1 on" })).toBeTruthy()
    expect(screen.queryByRole("group", { name: "Board filters" })).toBeNull()
  })

  it.each([
    ["offline", { isFetched: false, isPaused: true }],
    ["after a failed load", { isFetched: true, isPaused: false }],
  ])("should list hand-picked filters when saved views are unavailable %s", async (_state, query) => {
    vi.spyOn(boardViewsModule, "useBoardViews").mockReturnValue({ data: undefined, ...query } as never)
    mountBoard([], { entry: `/w/${WORKSPACE_ID}/board?lens=all&in=stream_9` })

    expect(await screen.findByRole("group", { name: "Board filters" })).toBeTruthy()
  })

  it("should move the view menu and filters out of a header too narrow for them", async () => {
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(340)
    mountBoard([], { entry: `/w/${WORKSPACE_ID}/board?lens=all` })

    const filter = await screen.findByRole("button", { name: "Filter" })
    const header = screen.getByRole("heading", { name: "Board" }).closest("header")
    expect(header).not.toContainElement(filter)
    expect(header).not.toContainElement(screen.getByRole("button", { name: "Board view: All" }))
  })

  it("shows an error state with a retry, not the empty state, when the fetch fails", async () => {
    mountBoard([], { fail: true })
    expect(await screen.findByText("Couldn't load the board")).toBeTruthy()
    expect(screen.getByText("Try again")).toBeTruthy()
    expect(screen.queryByText("Nothing on the board yet")).toBeNull()
  })

  it("should say it is empty when opened again after every conversation it had fetched is gone", async () => {
    const { rerender, rerenderWith } = mountBoard([makePost({}, { contentMarkdown: "Last one." })])
    await screen.findByText("Last one.")
    rerender(<Fragment />)
    rerenderWith([])
    expect(await screen.findByText("Nothing on the board yet")).toBeInTheDocument()
  })

  it("should load older cards by itself, and after a failure only when asked to", async () => {
    const user = userEvent.setup()
    vi.mocked(boardFeedListModule.BoardFeedList).mockImplementation(({ listRef, onRowShown, children }) => {
      useLayoutEffect(() => {
        listRef.current = {
          scrollSize: 0,
          findItemIndex: () => 0,
          getItemOffset: () => 0,
          getItemSize: () => 0,
        } as unknown as VirtualizerHandle
        onRowShown?.()
      }, [listRef, onRowShown])
      return createElement(Fragment, null, children)
    })
    const { listByWorkspace } = mountBoard([makePost()], { nextCursor: "older" })
    listByWorkspace.mockRejectedValueOnce(new Error("boom"))

    expect(await screen.findByText("Couldn't load more.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()
    expect(listByWorkspace).toHaveBeenCalledTimes(2)

    let finishRetry!: (page: { posts: BoardPost[]; nextCursor: string | null }) => void
    listByWorkspace.mockReturnValueOnce(new Promise((resolve) => (finishRetry = resolve)))
    await user.click(screen.getByRole("button", { name: "Retry" }))
    expect(await screen.findByText("Loading older conversations…")).toBeInTheDocument()
    expect(screen.queryByText("Couldn't load more.")).toBeNull()

    act(() => finishRetry({ posts: [], nextCursor: null }))
    await waitFor(() => expect(screen.queryByText("Loading older conversations…")).toBeNull())
    expect(listByWorkspace).toHaveBeenCalledTimes(3)
  })

  describe("when a reply lands on the second of two cards", () => {
    const ROW_PX = 300

    async function replyToSecondCard(screenPx: number, held = false) {
      vi.mocked(boardFeedListModule.BoardFeedList).mockImplementation(({ listRef, scrollRef, rows, children }) => {
        const hold = useContext(FeedRowHoldContext)
        useLayoutEffect(() => (held ? hold?.("conv_second") : undefined), [hold])
        useLayoutEffect(() => {
          const scroller = scrollRef.current!
          Object.defineProperty(scroller, "clientHeight", { configurable: true, value: screenPx })
          const top = rows.findIndex((row) => row.key === "conv_first") * ROW_PX
          scroller.scrollTop = top
          listRef.current = {
            findItemIndex: (offset: number) => Math.floor(offset / ROW_PX),
            getItemOffset: (index: number) => index * ROW_PX,
            getItemSize: () => ROW_PX,
          } as unknown as VirtualizerHandle
        }, [rows])
        return createElement(Fragment, null, children)
      })
      const first = makePost(
        { id: "conv_first", messageIds: ["m_first"], lastActivityAt: "2026-06-22T12:00:00.000Z" },
        { id: "m_first", contentMarkdown: "First card body." }
      )
      const second = (messageIds: string[], lastActivityAt: string) =>
        makePost(
          { id: "conv_second", messageIds, lastActivityAt },
          { id: "m_second", contentMarkdown: "Second card body." }
        )
      const { rerenderWith } = mountBoard([first, second(["m_second"], "2026-06-22T11:00:00.000Z")])
      await screen.findByText("First card body.")
      await db.events.put({
        id: "evt_reply",
        workspaceId: WORKSPACE_ID,
        streamId: "stream_1",
        sequence: "60",
        _sequenceNum: 60,
        eventType: "message_created",
        payload: { messageId: "m_second_reply", contentMarkdown: "A reply.", reactions: {} },
        actorId: "usr_other",
        actorType: "user",
        createdAt: "2026-06-22T14:00:00.020Z",
        _cachedAt: 60,
      })
      await act(async () => {
        rerenderWith([second(["m_second", "m_second_reply"], "2026-06-22T14:00:00.000Z"), first])
      })
    }

    const cardOrder = () => screen.getAllByText(/^(First|Second) card body\.$/).map((body) => body.textContent)

    it.each([
      ["on screen", ROW_PX * 2, false],
      ["held by an open composer", ROW_PX, true],
    ])("should leave the card in place and count nothing while it is %s", async (_, screenPx, held) => {
      await replyToSecondCard(screenPx, held)
      await screen.findByText("A reply.")
      expect(cardOrder()).toEqual(["First card body.", "Second card body."])
      expect(screen.queryByRole("button", { name: /new$/ })).toBeNull()
    })

    it("should move the card above and count it when it is off screen, until dismissed", async () => {
      const user = userEvent.setup()
      await replyToSecondCard(ROW_PX)
      expect(await screen.findByRole("button", { name: "1 new" })).toBeInTheDocument()
      expect(screen.getByText("1 update above")).toHaveAttribute("role", "status")
      expect(cardOrder()).toEqual(["Second card body.", "First card body."])

      await user.click(screen.getByRole("button", { name: "Dismiss new marker" }))
      expect(screen.queryByRole("button", { name: "1 new" })).toBeNull()
      expect(cardOrder()).toEqual(["Second card body.", "First card body."])
    })
  })
})

describe("BoardFeed coming back to a remembered card", () => {
  it("should show an asked-for card instead of the remembered one while still landing", async () => {
    const activity = { asked: "2026-06-22T12:00:00.000Z", left: "2026-06-22T11:00:00.000Z" }
    saveBoardPlace(WORKSPACE_ID, boardViewKey("page", UNFILTERED_BOARD), {
      cards: [{ id: "conv_left", placedMs: Date.parse(activity.left), offsetPx: 40 }],
      settledMs: Date.parse(activity.asked),
      unseen: [],
      unseenDismissed: false,
    })
    const scrollToIndex = vi.fn()
    vi.mocked(boardFeedListModule.BoardFeedList).mockImplementation(({ listRef, landing, rows, children }) => {
      useLayoutEffect(() => {
        listRef.current = {
          findItemIndex: () => 0,
          getItemOffset: () => 0,
          getItemSize: () => 0,
          scrollToIndex,
        } as unknown as VirtualizerHandle
      }, [listRef])
      return createElement(
        Fragment,
        null,
        createElement("p", null, `Landing on ${landing?.id ?? "nothing"} of ${rows.length}`),
        children
      )
    })
    const feed = createRef<BoardFeedHandle>()
    mountBoard(
      [
        makePost(
          { id: "conv_asked", messageIds: ["m_asked"], lastActivityAt: activity.asked },
          { id: "m_asked", contentMarkdown: "Asked-for card." }
        ),
        makePost(
          { id: "conv_left", messageIds: ["m_left"], lastActivityAt: activity.left },
          { id: "m_left", contentMarkdown: "Remembered card." }
        ),
      ],
      { page: <BoardFeed ref={feed} workspaceId={WORKSPACE_ID} selection={UNFILTERED_BOARD} /> }
    )
    await screen.findByText("Landing on conv_left of 4")

    let revealed: Promise<string> | undefined
    act(() => {
      revealed = feed.current!.revealCard("conv_asked")
    })
    expect(await revealed).toBe("shown")

    expect(screen.getByText("Landing on nothing of 4")).toBeInTheDocument()
    expect(scrollToIndex.mock.calls).toEqual([[1, { align: "start" }]])
  })
})

describe("BoardPage view rules", () => {
  it("should land bare /board on the home lens when the saved-view list fails to load", async () => {
    vi.mocked(contextsModule.usePreferencesOptional).mockReturnValue({
      preferences: { boardDefaultLens: "mine", boardDefaultViewId: "boardview_1" },
    } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
    vi.spyOn(boardViewsModule, "useBoardViews").mockReturnValue({
      data: undefined,
      isError: true,
    } as unknown as ReturnType<typeof boardViewsModule.useBoardViews>)
    mountBoard([])

    const probe = await screen.findByTestId("location")
    await vi.waitFor(() => expect(probe.textContent).toBe(`/w/${WORKSPACE_ID}/board?lens=mine`))
  })

  it("should drop a card when its root is archived in the local index even though the cached post says rootArchived false", async () => {
    vi.mocked(workspaceStoreModule.useWorkspaceStreams).mockReturnValue([
      {
        id: "stream_1",
        workspaceId: WORKSPACE_ID,
        type: "channel",
        slug: "general",
        archivedAt: "2026-06-22T13:00:00.000Z",
      },
    ] as never)
    const archived = {
      ...makePost({ id: "conv_archived" }, { contentMarkdown: "Archived root topic." }),
      rootArchived: false,
    }
    const live = makePost({ id: "conv_live", streamId: "stream_2" }, { contentMarkdown: "Live root topic." })
    mountBoard([archived, live], { entry: `/w/${WORKSPACE_ID}/board?lens=all` })

    expect(await screen.findByText("Live root topic.")).toBeTruthy()
    expect(screen.queryByText("Archived root topic.")).toBeNull()
  })

  it("should show a muted stream's cards when the view is scoped to it with ?in=", async () => {
    vi.spyOn(boardExclusionsStoreModule, "useBoardMutedStreamIds").mockReturnValue(new Set(["stream_1"]))
    mountBoard([makePost({}, { contentMarkdown: "Muted stream topic." })], {
      entry: `/w/${WORKSPACE_ID}/board?lens=all&in=stream_1`,
    })

    expect(await screen.findByText("Muted stream topic.")).toBeTruthy()
  })

  it("should navigate to ?lens=all when the viewer posts from a filtered view", async () => {
    mountBoard([makePost({}, { contentMarkdown: "Scoped topic." })], {
      entry: `/w/${WORKSPACE_ID}/board?lens=mine&in=stream_1`,
    })
    const probe = await screen.findByTestId("location")

    act(() => notifyComposePosted("conv_new"))

    await vi.waitFor(() => expect(probe.textContent).toBe(`/w/${WORKSPACE_ID}/board?lens=all`))
  })

  describe("when coming back to a remembered place", () => {
    it("should land there", async () => {
      const placedMs = Date.parse(makePost().conversation.lastActivityAt)
      saveBoardPlace(WORKSPACE_ID, boardViewKey("page", UNFILTERED_BOARD), {
        cards: [{ id: "conv_1", placedMs, offsetPx: 40 }],
        settledMs: placedMs,
        unseen: [],
        unseenDismissed: false,
      })
      mountBoard([makePost({}, { contentMarkdown: "Left here." })], {
        entry: `/w/${WORKSPACE_ID}/board?lens=all`,
      })
      await screen.findByText("Left here.")
      expect(vi.mocked(boardFeedListModule.BoardFeedList).mock.lastCall?.[0].landing).toMatchObject({ id: "conv_1" })
    })
  })

  it("should keep showing cached cards when the board refetch fails", async () => {
    mountBoard([makePost({}, { contentMarkdown: "Cached topic." })], {
      fail: true,
      entry: `/w/${WORKSPACE_ID}/board?lens=all`,
    })

    expect(await screen.findByText("Cached topic.")).toBeTruthy()
    expect(screen.queryByText("Couldn't load the board")).toBeNull()
  })
})

describe("BoardPage unread view", () => {
  const UNREAD_ENTRY = `/w/${WORKSPACE_ID}/board?unread=true`
  let unreadCounts: Record<string, number> = {}

  beforeEach(() => {
    unreadCounts = { stream_1: 2 }
    vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockImplementation(
      () =>
        ({
          workspaceId: WORKSPACE_ID,
          unreadCounts,
          mentionCounts: {},
          messageCounts: {},
          readMessageIds: {},
        }) as never
    )
  })

  it("keeps a card in the view after it is read — the session floor never drops it", async () => {
    const { rerenderWith } = mountBoard([makePost()], { entry: UNREAD_ENTRY })
    expect(await screen.findByText("CC Teams tokens")).toBeTruthy()

    unreadCounts = {}
    rerenderWith([makePost()])

    expect(screen.getByText("CC Teams tokens")).toBeTruthy()
  })

  it("drops a card only when the viewer clears it, and writes no read state doing so", async () => {
    const { rerenderWith } = mountBoard([makePost()], { entry: UNREAD_ENTRY })
    await screen.findByText("CC Teams tokens")

    act(() => {
      screen.getByRole("button", { name: "Clear from unread" }).click()
    })
    expect(screen.queryByText("CC Teams tokens")).toBeNull()

    expect(unreadCounts).toEqual({ stream_1: 2 })
    rerenderWith([makePost()])
    expect(screen.queryByText("CC Teams tokens")).toBeNull()
  })

  it("starts a fresh floor on each visit to the unread view", async () => {
    const first = mountBoard([makePost()], { entry: UNREAD_ENTRY })
    await screen.findByText("CC Teams tokens")
    first.rerender(<Fragment />)

    unreadCounts = {}
    mountBoard([makePost()], { entry: UNREAD_ENTRY })
    expect(screen.queryByText("CC Teams tokens")).toBeNull()
  })

  describe("when a filter is on too", () => {
    beforeEach(() => {
      const channel = (id: string) => ({ id, type: "channel", visibility: "private", parentStreamId: null })
      vi.mocked(workspaceStoreModule.useWorkspaceStreams).mockReturnValue([
        channel("stream_1"),
        channel("stream_2"),
      ] as never)
    })

    it.each([
      ["another stream", "in=stream_2"],
      ["another type", "is=dm"],
      ["an excluded stream", "not-in=stream_1"],
      ["Mine", "lens=mine"],
      ["With drafts", "drafts=true"],
      ["a label", "label=label_1"],
    ])("should say %s hides the unread stream, and clear all but Unread", async (_name, filter) => {
      const user = userEvent.setup()
      const post = { ...makePost({}, { contentMarkdown: "Unread topic." }), rootStreamType: "channel" as const }
      mountBoard([post], { entry: `${UNREAD_ENTRY}&${filter}` })

      expect(await screen.findByText("1 unread stream is hidden by your filters")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Unread 0/1" })).toBeInTheDocument()

      await user.click(screen.getByRole("link", { name: "Clear filters" }))
      expect(await screen.findByText("Unread topic.")).toBeInTheDocument()
      expect(screen.getByTestId("location")).toHaveTextContent(`/w/${WORKSPACE_ID}/board?lens=all&unread=true`)
      expect(screen.getByRole("button", { name: "Unread 1" })).toBeInTheDocument()
    })

    it("should count only what the filter leaves out", async () => {
      unreadCounts = { stream_1: 2, stream_2: 1 }
      mountBoard([makePost({}, { contentMarkdown: "Unread topic." })], { entry: `${UNREAD_ENTRY}&in=stream_1` })

      expect(await screen.findByText("Unread topic.")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Unread 1/2" })).toBeInTheDocument()
    })

    it("should show a stream whose only unread is in a thread, and count the two as one", async () => {
      vi.mocked(workspaceStoreModule.useWorkspaceStreams).mockReturnValue([
        { id: "stream_1", type: "channel", visibility: "private", parentStreamId: null },
        { id: "thread_1", type: "thread", visibility: "private", parentStreamId: "stream_1", rootStreamId: "stream_1" },
      ] as never)
      unreadCounts = { thread_1: 1 }
      const post = makePost({}, { contentMarkdown: "Topic with a thread." })
      const { rerenderWith } = mountBoard([post], { entry: `${UNREAD_ENTRY}&in=stream_1` })

      expect(await screen.findByText("Topic with a thread.")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Unread 1" })).toBeInTheDocument()

      unreadCounts = { stream_1: 2, thread_1: 1 }
      rerenderWith([post])
      expect(screen.getByRole("button", { name: "Unread 1" })).toBeInTheDocument()
    })

    it("should count a stream as shown when the label filter matches one of its threads", async () => {
      vi.spyOn(workspaceStoreModule, "useWorkspaceLabelAssignments").mockReturnValue([
        { labelId: "label_1", resourceType: "stream", resourceId: "thread_1" },
      ] as never)
      const post = makePost({ streamId: "thread_1" }, { contentMarkdown: "Labelled thread topic." })
      mountBoard([{ ...post, rootStreamId: "stream_1" }], { entry: `${UNREAD_ENTRY}&label=label_1` })

      expect(await screen.findByText("Labelled thread topic.")).toBeInTheDocument()
      expect(await screen.findByRole("button", { name: "Unread 1" })).toBeInTheDocument()
    })

    it("should show one number when only a muted stream is left out", async () => {
      vi.spyOn(boardExclusionsStoreModule, "useBoardMutedStreamIds").mockReturnValue(new Set(["stream_2"]))
      unreadCounts = { stream_1: 2, stream_2: 1 }
      mountBoard([makePost({}, { contentMarkdown: "Unread topic." })], { entry: UNREAD_ENTRY })

      expect(await screen.findByText("Unread topic.")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Unread 2" })).toBeInTheDocument()
    })

    it("should not blame the filters for a stream muted from the board", async () => {
      vi.spyOn(boardExclusionsStoreModule, "useBoardMutedStreamIds").mockReturnValue(new Set(["stream_1"]))
      mountBoard([makePost()], { entry: `${UNREAD_ENTRY}&in=stream_2` })

      expect(await screen.findByText("Nothing here right now")).toBeInTheDocument()
      expect(screen.queryByRole("link", { name: "Clear filters" })).toBeNull()
    })
  })
})

describe("BoardPage drafts view", () => {
  const DRAFTS_ENTRY = `/w/${WORKSPACE_ID}/board?drafts=true`

  async function seedDraft(id: string, scope: string, text: string) {
    await db.drafts.add({
      id,
      workspaceId: WORKSPACE_ID,
      scope,
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
      attachments: [],
      clientUpdatedAt: 1000,
    } as never)
  }

  beforeEach(async () => {
    __clearBoardDraftsRegistry()
    await db.drafts.clear()
    await db.composerLoaded.clear()
  })

  afterEach(async () => {
    __clearBoardDraftsRegistry()
    await db.drafts.clear()
  })

  function draftPosts(): BoardPost[] {
    return [
      makePost({ id: "conv_reply", topicSummary: "Reply draft card", messageIds: ["m_r"] }, { id: "m_r" }),
      makePost({ id: "conv_branch", topicSummary: "Branch draft card", messageIds: ["m_b"] }, { id: "m_b" }),
      makePost({ id: "conv_sub", topicSummary: "Subtopic draft card", messageIds: ["msg_fork"] }, { id: "msg_fork" }),
      makePost({ id: "conv_none", topicSummary: "No draft card", messageIds: ["m_n"] }, { id: "m_n" }),
    ]
  }

  it("keeps only the cards a board draft key resolves to", async () => {
    await seedDraft("draft_reply", boardReplyDraftKey("conv_reply"), "reply body")
    await seedDraft("draft_branch", boardBranchReplyDraftKey("conv_branch"), "branch body")
    await seedDraft("draft_sub", boardSubtopicDraftKey("stream_1", "msg_fork"), "subtopic body")

    mountBoard(draftPosts(), { entry: DRAFTS_ENTRY })

    expect(await screen.findByText("Reply draft card")).toBeTruthy()
    await waitFor(() => expect(screen.getByText("Branch draft card")).toBeTruthy())
    expect(screen.getByText("Subtopic draft card")).toBeTruthy()
    expect(screen.queryByText("No draft card")).toBeNull()
  })

  it("keeps a card whose checked-out draft is emptied mid-rewrite, marks it removed in place when the row goes", async () => {
    const scope = boardReplyDraftKey("conv_reply")
    await seedDraft("draft_reply", scope, "reply body")
    await db.composerLoaded.put({ workspaceId: WORKSPACE_ID, scope, draftId: "draft_reply" } as never)

    mountBoard(draftPosts(), { entry: DRAFTS_ENTRY })

    expect(await screen.findByText("Reply draft card")).toBeTruthy()

    const emptied = await db.drafts.get("draft_reply")
    await db.drafts.put({
      ...emptied!,
      contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      clientUpdatedAt: 2000,
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByText("Reply draft card")).toBeTruthy()

    await db.drafts.delete("draft_reply")

    await waitFor(() => expect(screen.getByText("No longer a draft.")).toBeTruthy())
    expect(screen.getByText("Reply draft card")).toBeTruthy()
  })
})
