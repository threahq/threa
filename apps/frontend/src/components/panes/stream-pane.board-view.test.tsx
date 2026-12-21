import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  StreamTypes,
  type BoardPost,
  type ConversationWithStaleness,
  type StreamConversationMap,
  type StreamType,
} from "@threahq/types"
// eslint-disable-next-line no-restricted-imports -- each test starts from an empty board store, as board.test does
import { db } from "@/db"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  SidebarProvider,
  PanelProvider,
  PaneScope,
  CoordinatedLoadingProvider,
  ServicesProvider,
  TraceProvider,
  PendingMessagesProvider,
  PreferencesProvider,
  MediaGalleryProvider,
} from "@/contexts"
import { AuthContext } from "@/auth/context"
import { SyncStatusContext, SyncStatusStore } from "@/sync/sync-status"
import { ReadCommitQueue, ReadCommitQueueContext } from "@/sync/read-commit-queue"
import { UserProfileProvider } from "@/components/user-profile"
import { StreamPanel } from "@/components/thread/stream-panel"
import { ComposeSlotsProvider } from "@/components/panes"
import { PaneNavigation } from "@/components/panes/pane-navigation"
import { clearStreams, seedStream } from "@/test/workspace-rows"
import * as pointerModule from "@/hooks/use-pointer"
import * as elementWidthModule from "@/hooks/use-element-width"
import * as syncEngineModule from "@/sync/sync-engine"
import * as hooksModule from "@/hooks"
import { CallManagerProvider } from "@/components/call/call-manager-context"
import { CallLaunchProvider } from "@/components/call/call-launch-context"
import type { CallController } from "@/calls/call-manager"

const workspaceId = "ws_1"
const channelId = "stream_channel"
const scratchpadId = "stream_pad"
const dmId = "stream_dm"
const threadId = "stream_thread"

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

function boardParam() {
  return new URLSearchParams(screen.getByTestId("location").textContent ?? "").get("board")
}

let queue: ReadCommitQueue

const callManager = {
  startCall: vi.fn(async () => {}),
  leaveCall: vi.fn(async () => {}),
  setMuted: vi.fn(),
  setCameraOn: vi.fn(async () => {}),
  switchInputDevice: vi.fn(async () => {}),
  switchCameraDevice: vi.fn(async () => {}),
  flipCamera: vi.fn(async () => {}),
  setOutputDevice: vi.fn(async () => {}),
  getVideoStream: vi.fn(() => null),
  setCallTitle: vi.fn(),
} satisfies CallController

function renderPane(
  streamId: string,
  search = "",
  {
    listByWorkspace = vi.fn(
      async (): Promise<{ posts: BoardPost[]; nextCursor: string | null }> => ({
        posts: [],
        nextCursor: null,
      })
    ),
    conversations = {},
    page,
  }: {
    listByWorkspace?: ReturnType<typeof vi.fn>
    conversations?: Record<string, unknown>
    page?: string
  } = {}
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AuthContext.Provider
      value={
        {
          user: { id: "workos_me", email: "me@example.com", name: "Me" },
          loading: false,
          error: null,
          login: () => {},
          logout: () => {},
          refetch: async () => {},
        } as never
      }
    >
      <SyncStatusContext.Provider value={new SyncStatusStore()}>
        <ReadCommitQueueContext.Provider value={queue}>
          <CallManagerProvider manager={callManager}>
            <CallLaunchProvider>
              <MemoryRouter initialEntries={[`/w/${workspaceId}/${page ?? `s/${streamId}`}${search}`]}>
                <QueryClientProvider client={queryClient}>
                  <ServicesProvider
                    services={{
                      conversations: { listByWorkspace, getBoardMessages: async () => [], ...conversations } as never,
                    }}
                  >
                    <PendingMessagesProvider>
                      <PreferencesProvider workspaceId={workspaceId}>
                        <TraceProvider>
                          <TooltipProvider>
                            <UserProfileProvider>
                              <SidebarProvider>
                                <PanelProvider>
                                  <ComposeSlotsProvider>
                                    <MediaGalleryProvider>
                                      <CoordinatedLoadingProvider workspaceId={workspaceId} streamIds={[]}>
                                        <Routes>
                                          <Route
                                            path={page ? `/w/:workspaceId/${page}` : "/w/:workspaceId/s/:streamId"}
                                            element={
                                              <PaneScope
                                                panelId={streamId}
                                                section={{ ids: [streamId], active: streamId }}
                                                splits={[]}
                                              >
                                                <PaneNavigation>
                                                  <StreamPanel workspaceId={workspaceId} />
                                                  <Link to={`/w/${workspaceId}/s/${streamId}`}>
                                                    Link to this stream
                                                  </Link>
                                                </PaneNavigation>
                                              </PaneScope>
                                            }
                                          />
                                        </Routes>
                                        <LocationProbe />
                                      </CoordinatedLoadingProvider>
                                    </MediaGalleryProvider>
                                  </ComposeSlotsProvider>
                                </PanelProvider>
                              </SidebarProvider>
                            </UserProfileProvider>
                          </TooltipProvider>
                        </TraceProvider>
                      </PreferencesProvider>
                    </PendingMessagesProvider>
                  </ServicesProvider>
                </QueryClientProvider>
              </MemoryRouter>
            </CallLaunchProvider>
          </CallManagerProvider>
        </ReadCommitQueueContext.Provider>
      </SyncStatusContext.Provider>
    </AuthContext.Provider>
  )
  return { listByWorkspace }
}

async function seed(id: string, type: StreamType, slug: string) {
  await seedStream(workspaceId, id, { type, slug, displayName: slug, visibility: "private" })
}

function viewSwitch() {
  return screen.queryByRole("group", { name: "Stream view" })
}

beforeEach(async () => {
  queue = new ReadCommitQueue({ commitRef: { current: vi.fn().mockResolvedValue({ applied: true }) } })
  await clearStreams()
  await seed(channelId, StreamTypes.CHANNEL, "general")
  await seed(scratchpadId, StreamTypes.SCRATCHPAD, "notes")
  await seed(dmId, StreamTypes.DM, "dm")
  await seedStream(workspaceId, threadId, {
    type: StreamTypes.THREAD,
    slug: null,
    displayName: "A thread",
    visibility: "private",
    parentStreamId: channelId,
    rootStreamId: channelId,
  })
  vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    joinStream: vi.fn(),
    leaveStream: vi.fn(),
    setBoardStreamIds: vi.fn(),
  } as never)
})

afterEach(() => {
  cleanup()
  queue.dispose()
  vi.restoreAllMocks()
})

describe("StreamPane Timeline | Board", () => {
  it("should switch the URL and the body when the desktop control is used", async () => {
    const user = userEvent.setup()
    const { listByWorkspace } = renderPane(channelId)
    const control = await waitFor(() => {
      const group = viewSwitch()
      if (!group) throw new Error("no view switch")
      return group
    })
    expect(within(control).getByRole("link", { name: "Timeline" })).toHaveAttribute("aria-current", "true")

    await user.click(within(control).getByRole("link", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect({
      board: boardParam(),
      timeline: screen.queryByTestId("stream-timeline"),
      scope: (listByWorkspace.mock.calls.at(-1) as unknown[] | undefined)?.[1],
    }).toMatchObject({ board: channelId, timeline: null, scope: { streams: [channelId] } })

    await user.click(within(viewSwitch()!).getByRole("link", { name: "Timeline" }))

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect({ board: boardParam(), feed: screen.queryByText("No conversations yet") }).toEqual({
      board: null,
      feed: null,
    })
  })

  it("should keep Board view when a plain link to the same stream is followed inside the pane", async () => {
    const user = userEvent.setup()
    renderPane(channelId, `?board=${channelId}`)
    await screen.findByText("No conversations yet")

    await user.click(screen.getByRole("link", { name: "Link to this stream" }))

    expect({ board: boardParam(), feed: !!screen.queryByText("No conversations yet") }).toEqual({
      board: channelId,
      feed: true,
    })
  })

  it("should offer the switch in the actions menu when the pane is too narrow", async () => {
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(300)
    const user = userEvent.setup()
    renderPane(channelId)
    await screen.findByRole("heading", { name: "#general" })
    expect(viewSwitch()).toBeNull()

    await user.click(screen.getByRole("button", { name: "Stream actions" }))
    const menu = await screen.findByRole("menu")
    expect({
      timeline: within(menu).getByRole("menuitemradio", { name: "Timeline" }).getAttribute("aria-checked"),
      board: within(menu).getByRole("menuitemradio", { name: "Board" }).getAttribute("aria-checked"),
    }).toEqual({ timeline: "true", board: "false" })

    await user.click(within(menu).getByRole("menuitemradio", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect(boardParam()).toBe(channelId)
  })

  it("should offer the switch in the mobile title sheet and tag the title in Board view", async () => {
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const user = userEvent.setup()
    renderPane(channelId)

    await user.click(await screen.findByRole("button", { name: /stream details and actions/ }))
    const sheet = await screen.findByRole("dialog")

    fireEvent.click(
      within(within(sheet).getByRole("group", { name: "Stream view" })).getByRole("link", { name: "Board" })
    )

    await waitFor(() => expect(boardParam()).toBe(channelId))
    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /stream details and actions/, hidden: true })).toHaveAccessibleName(
      "#general, Board — stream details and actions"
    )
  })

  it("should show the Timeline when a deep link targets a stream shown as Board", async () => {
    renderPane(channelId, `?board=${channelId}&m=msg_1`)
    await screen.findByRole("heading", { name: "#general" })
    await act(async () => {})

    expect({
      board: boardParam(),
      timeline: screen.queryByTestId("stream-timeline") !== null,
      feed: screen.queryByText("No conversations yet"),
    }).toEqual({ board: null, timeline: true, feed: null })
  })

  it("should show Board and drop the deep link when Board is chosen after arriving from a message link", async () => {
    const user = userEvent.setup()
    renderPane(channelId, "?m=msg_1")
    const control = await waitFor(() => {
      const group = viewSwitch()
      if (!group) throw new Error("no view switch")
      return group
    })

    await user.click(within(control).getByRole("link", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    const params = new URLSearchParams(screen.getByTestId("location").textContent ?? "")
    expect({ board: params.get("board"), m: params.get("m") }).toEqual({ board: channelId, m: null })
  })

  it("should offer the switch on a DM and scope its Board view to that DM", async () => {
    const user = userEvent.setup()
    const { listByWorkspace } = renderPane(dmId)
    const control = await waitFor(() => {
      const group = viewSwitch()
      if (!group) throw new Error("no view switch")
      return group
    })

    await user.click(within(control).getByRole("link", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect({
      board: boardParam(),
      scope: (listByWorkspace.mock.calls.at(-1) as unknown[] | undefined)?.[1],
    }).toMatchObject({ board: dmId, scope: { streams: [dmId] } })
  })

  it.each([
    ["scratchpad", scratchpadId],
    ["thread", threadId],
  ])("should show the Timeline without a switch when the URL names a %s as Board", async (_kind, streamId) => {
    renderPane(streamId, `?board=${streamId}`)

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect({ control: viewSwitch(), feed: screen.queryByText("No conversations yet") }).toEqual({
      control: null,
      feed: null,
    })
  })

  it("should tell the sender the message went to the timeline when they send from Board view", async () => {
    const sendMessage = vi.fn(async () => ({}))
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hello from the board" }] }],
    }
    const realStreamOrDraft = hooksModule.useStreamOrDraft
    vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation((...args) => ({
      ...realStreamOrDraft(...args),
      sendMessage,
    }))
    const realDraftComposer = hooksModule.useDraftComposer
    vi.spyOn(hooksModule, "useDraftComposer").mockImplementation((...args) => ({
      ...realDraftComposer(...args),
      content,
      canSend: true,
      isSendable: true,
    }))
    const user = userEvent.setup()
    renderPane(channelId, `?board=${channelId}`)
    await screen.findByText("No conversations yet")

    await user.click(await screen.findByRole("button", { name: /^send/i }))

    const notice = (await screen.findByText("Sent to the timeline")).closest<HTMLElement>('[role="status"]')!
    expect({ sent: sendMessage.mock.calls.length, text: notice.textContent }).toEqual({
      sent: 1,
      text: "Sent to the timelineView in Timeline",
    })

    await user.click(within(notice).getByRole("link", { name: "View in Timeline" }))

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect(boardParam()).toBeNull()
  })

  it("should not offer the switch on a scratchpad", async () => {
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const user = userEvent.setup()
    renderPane(scratchpadId)

    await user.click(await screen.findByRole("button", { name: /stream details and actions/ }))
    const sheet = await screen.findByRole("dialog")

    expect(within(sheet).queryByRole("group", { name: "Stream view" })).toBeNull()
  })

  describe("conversation panel beside a page", () => {
    beforeEach(() => {
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      )
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it("should give the conversation panel to the first column's stream when a page beside it is the current pane", async () => {
      const user = userEvent.setup()
      renderPane(channelId, `?panel=${channelId}-page:activity*&convOverlay=on`, { page: "activity" })

      expect(await screen.findByRole("button", { name: "Conversations" })).toHaveAttribute("aria-pressed", "true")
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))

      await user.click(panel.getByRole("button", { name: "Hide conversations panel" }))

      expect({
        pressed: screen.getByRole("button", { name: "Conversations" }).getAttribute("aria-pressed"),
        panel: screen.queryByRole("region", { name: "Conversations" }),
      }).toEqual({ pressed: "false", panel: null })
    })

    it("should not show the conversation panel in a stream beside a page in the first column", async () => {
      renderPane(channelId, `?panel=page:activity-${channelId}*&convOverlay=on`, { page: "activity" })
      await screen.findByRole("heading", { name: "#general" })
      await act(async () => {})

      expect({
        toggle: screen.queryByRole("button", { name: "Conversations" }),
        panel: screen.queryByRole("region", { name: "Conversations" }),
      }).toEqual({ toggle: null, panel: null })
    })
  })

  describe("conversation panel in Board view", () => {
    function boardConversation(n: number): ConversationWithStaleness {
      const at = new Date(Date.UTC(2026, 10, 1 + n, 12)).toISOString()
      return {
        id: `conv_${n}`,
        streamId: channelId,
        workspaceId,
        messageIds: [`msg_${n}`],
        participantIds: [],
        secondaryMessageIds: [],
        topicSummary: `Topic ${n}`,
        summary: null,
        completenessScore: 1,
        confidence: 0.5,
        status: "active",
        parentConversationId: null,
        lastActivityAt: at,
        createdAt: at,
        updatedAt: at,
        temporalStaleness: 0,
        effectiveCompleteness: 1,
      }
    }

    function post(n: number): BoardPost {
      const conversation = boardConversation(n)
      return {
        conversation,
        openingMessage: {
          id: `msg_${n}`,
          streamId: channelId,
          authorId: "usr_me",
          authorType: "user",
          contentMarkdown: `Card body ${n}.`,
          reactions: {},
          attachments: [],
          linkPreviews: [],
          createdAt: conversation.createdAt,
          editedAt: null,
        },
        recentMessages: [],
        totalReplies: 0,
        streamIds: [channelId],
        settlingMessageIds: [],
        isMine: false,
      }
    }

    const map: StreamConversationMap = {
      conversations: [1, 2, 3].map((n) => {
        const { id, streamId, topicSummary, status, createdAt, lastActivityAt } = boardConversation(n)
        return {
          id,
          streamId,
          topicSummary,
          topicSummaryRevision: 1,
          status,
          createdAt,
          lastActivityAt,
          messageCount: 1,
        }
      }),
      days: [1, 2, 3].map((n) => ({
        day: boardConversation(n).createdAt.slice(0, 10),
        conversationId: `conv_${n}`,
        count: 1,
        firstMessageId: `msg_${n}`,
      })),
    }

    const BOX_HEIGHT = 100
    const layoutDescriptors = (["scrollTop", "offsetParent"] as const).map(
      (key) => [key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key)] as const
    )
    let feedScrolls: Mock<(top: number) => void>

    beforeEach(async () => {
      await db.conversations.clear()
      feedScrolls = vi.fn()
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      )
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly callback: ResizeObserverCallback) {}
          observe(target: Element) {
            queueMicrotask(() =>
              this.callback([{ target, contentRect: { height: BOX_HEIGHT, width: 300 } }] as never, this as never)
            )
          }
          unobserve() {}
          disconnect() {}
        }
      )
      const scrollTops = new WeakMap<Element, number>()
      Object.defineProperty(HTMLElement.prototype, "scrollTop", {
        configurable: true,
        get(this: HTMLElement) {
          return scrollTops.get(this) ?? 0
        },
        set(this: HTMLElement, top: number) {
          scrollTops.set(this, top)
          if (!this.closest('[aria-label="Conversations"]')) feedScrolls(top)
        },
      })
      Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body })
    })

    afterEach(() => {
      vi.unstubAllGlobals()
      for (const [key, descriptor] of layoutDescriptors) {
        if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor)
        else Reflect.deleteProperty(HTMLElement.prototype, key)
      }
    })

    function renderBoardWithPanel() {
      const listByWorkspace = vi.fn(async (_workspaceId: string, options: { cursor?: string }) =>
        options.cursor === "page_2"
          ? { posts: [post(1)], nextCursor: null }
          : { posts: [post(3), post(2)], nextCursor: "page_2" }
      )
      const conversations = {
        getStreamMap: vi.fn(async () => map),
        listByStream: vi.fn(async () => []),
      }
      renderPane(channelId, `?board=${channelId}&convOverlay=on`, { listByWorkspace, conversations })
      return { listByWorkspace }
    }

    it("should offer the panel in Board view and scroll the feed to a row's card, loading older cards to reach it", async () => {
      const user = userEvent.setup()
      const { listByWorkspace } = renderBoardWithPanel()

      expect(await screen.findByRole("button", { name: "Conversations" })).toHaveAttribute("aria-pressed", "true")
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      expect(await panel.findByRole("heading", { name: "3 conversations in #general" })).toBeInTheDocument()
      await screen.findByText("Card body 3.")

      await user.click(panel.getByRole("button", { name: /^Topic 1/ }))
      expect(await screen.findByText("Card body 1.")).toBeInTheDocument()
      await waitFor(() => expect(feedScrolls.mock.lastCall?.[0]).toBe(3 * BOX_HEIGHT))

      expect({
        pages: listByWorkspace.mock.calls.map((call) => (call[1] as { cursor?: string }).cursor),
        board: boardParam(),
        timeline: screen.queryByTestId("stream-timeline"),
      }).toEqual({
        pages: [undefined, "page_2"],
        board: channelId,
        timeline: null,
      })
    })

    it("should scroll the feed to a card that is already loaded without fetching more of the Board", async () => {
      const user = userEvent.setup()
      const { listByWorkspace } = renderBoardWithPanel()
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      await screen.findByText("Card body 3.")

      await user.click(await panel.findByRole("button", { name: /^Topic 2/ }))

      await waitFor(() => expect(feedScrolls.mock.lastCall?.[0]).toBe(2 * BOX_HEIGHT))
      expect({
        pages: listByWorkspace.mock.calls.map((call) => (call[1] as { cursor?: string }).cursor),
        pressed: panel.getByRole("button", { name: /^Topic 2/ }).getAttribute("aria-pressed"),
        busy: panel.getByRole("button", { name: /^Topic 2/ }).getAttribute("aria-busy"),
      }).toEqual({ pages: [undefined], pressed: "true", busy: "false" })
    })

    it("should never scroll the feed for a reveal the person cancelled by pressing the row again", async () => {
      const user = userEvent.setup()
      let answerSecondPage: () => void = () => {}
      const listByWorkspace = vi.fn((_workspaceId: string, options: { cursor?: string }) =>
        options.cursor === "page_2"
          ? new Promise((resolve) => (answerSecondPage = () => resolve({ posts: [post(1)], nextCursor: null })))
          : Promise.resolve({ posts: [post(3), post(2)], nextCursor: "page_2" })
      )
      renderPane(channelId, `?board=${channelId}&convOverlay=on`, {
        listByWorkspace,
        conversations: { getStreamMap: vi.fn(async () => map), listByStream: vi.fn(async () => []) },
      })
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      await screen.findByText("Card body 3.")

      await user.click(await panel.findByRole("button", { name: /^Topic 1/ }))
      await waitFor(() => expect(listByWorkspace).toHaveBeenCalledTimes(2))
      await user.click(panel.getByRole("button", { name: /^Topic 1/ }))
      feedScrolls.mockClear()
      await act(async () => answerSecondPage())

      expect(await screen.findByText("Card body 1.")).toBeInTheDocument()
      expect({
        scrolls: feedScrolls.mock.calls,
        busy: panel.getByRole("button", { name: /^Topic 1/ }).getAttribute("aria-busy"),
      }).toEqual({ scrolls: [], busy: "false" })
    })

    it("should leave the feed where it is when a focused row is pressed to unfocus it", async () => {
      const user = userEvent.setup()
      renderBoardWithPanel()
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      await screen.findByText("Card body 3.")
      await user.click(await panel.findByRole("button", { name: /^Topic 2/ }))
      await waitFor(() => expect(feedScrolls.mock.lastCall?.[0]).toBe(2 * BOX_HEIGHT))
      feedScrolls.mockClear()

      await user.click(panel.getByRole("button", { name: /^Topic 2/ }))

      expect({
        scrolls: feedScrolls.mock.calls,
        pressed: panel.getByRole("button", { name: /^Topic 2/ }).getAttribute("aria-pressed"),
      }).toEqual({ scrolls: [], pressed: "false" })
    })

    it("should show an archived channel's conversations in its Board view", async () => {
      await seedStream(workspaceId, channelId, {
        type: StreamTypes.CHANNEL,
        slug: "general",
        displayName: "general",
        visibility: "private",
        archivedAt: "2026-11-20T10:00:00Z",
      })
      const listByWorkspace = vi.fn(async (_workspaceId: string, _options: unknown) => ({
        posts: [{ ...post(1), rootArchived: true }],
        nextCursor: null,
      }))
      renderPane(channelId, `?board=${channelId}`, { listByWorkspace })

      expect(await screen.findByText("Card body 1.")).toBeInTheDocument()
      expect(listByWorkspace.mock.lastCall?.[1]).toMatchObject({ streams: [channelId], showArchived: true })
    })

    it("should say in place when a conversation has no card on the Board, without switching view", async () => {
      const user = userEvent.setup()
      const listByWorkspace = vi.fn(async () => ({ posts: [post(3)], nextCursor: null }))
      renderPane(channelId, `?board=${channelId}&convOverlay=on`, {
        listByWorkspace,
        conversations: { getStreamMap: vi.fn(async () => map), listByStream: vi.fn(async () => []) },
      })
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      await screen.findByText("Card body 3.")

      await user.click(await panel.findByRole("button", { name: /^Topic 1/ }))

      expect(await panel.findByText("Not on the Board")).toBeInTheDocument()
      expect({ feedTop: feedScrolls.mock.lastCall?.[0] ?? 0, board: boardParam() }).toEqual({
        feedTop: 0,
        board: channelId,
      })
    })

    it("should unfocus a conversation that has no card on the Board when its row is pressed again", async () => {
      const user = userEvent.setup()
      const listByWorkspace = vi.fn(async () => ({ posts: [post(3)], nextCursor: null }))
      renderPane(channelId, `?board=${channelId}&convOverlay=on`, {
        listByWorkspace,
        conversations: { getStreamMap: vi.fn(async () => map), listByStream: vi.fn(async () => []) },
      })
      const panel = within(await screen.findByRole("region", { name: "Conversations" }))
      await screen.findByText("Card body 3.")
      await user.click(await panel.findByRole("button", { name: /^Topic 1/ }))
      await panel.findByText("Not on the Board")

      await user.click(panel.getByRole("button", { name: /^Topic 1/ }))

      expect({
        pressed: panel.getByRole("button", { name: /^Topic 1/ }).getAttribute("aria-pressed"),
        said: panel.queryByText("Not on the Board"),
      }).toEqual({ pressed: "false", said: null })
    })
  })
})
