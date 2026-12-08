import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor, act } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ServicesProvider, type StreamService, type WorkspaceService } from "@/contexts"
import { clearAllCachedData, db } from "@/db"
import {
  DEFAULT_SIDEBAR_CONFIG,
  DEFAULT_WORKSPACE_SETTINGS,
  type Activity,
  type ClearInboxResponse,
  type MarkAllAsReadResponse,
  type MarkAsReadResponse,
  type StreamMember,
  type StreamReadFrontier,
  type WorkspaceBootstrap,
} from "@threahq/types"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"
import { workspaceKeys } from "./use-workspaces"
import { useUnreadCounts } from "./use-unread-counts"

const mockMarkAsRead =
  vi.fn<(workspaceId: string, streamId: string, lastEventId: string) => Promise<MarkAsReadResponse>>()

/** A response from a backend that predates the post-write reconciliation fields. */
function legacyReadResponse(membership: StreamMember | null = memberRow()): MarkAsReadResponse {
  return { membership }
}

function memberRow(): StreamMember {
  return {
    streamId: "stream_1",
    memberId: "member_1",
    notificationLevel: "everything",
    joinedAt: new Date().toISOString(),
  }
}
type MarkUnreadResponse = { membership: StreamMember | null; readState: StreamReadFrontier }
const mockMarkUnread =
  vi.fn<(workspaceId: string, streamId: string, messageId: string) => Promise<MarkUnreadResponse>>()
const mockMarkAllAsRead = vi.fn<(workspaceId: string) => Promise<MarkAllAsReadResponse>>()
const mockClearInbox = vi.fn<(workspaceId: string, streamIds: string[]) => Promise<ClearInboxResponse>>()
const mockPostMessage = vi.fn()
const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker")

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ServicesProvider, {
        services: {
          streams: {
            markAsRead: mockMarkAsRead,
            markUnread: mockMarkUnread,
          } as unknown as StreamService,
          workspaces: {
            markAllAsRead: mockMarkAllAsRead,
            clearInbox: mockClearInbox,
          } as unknown as WorkspaceService,
        },
        children,
      })
    )
  }
}

function makeBootstrap(): WorkspaceBootstrap {
  return {
    analytics: null,
    workspace: {
      id: "ws_1",
      name: "Workspace",
      slug: "workspace",
      tier: "full",
      createdBy: "member_1",
      iconKey: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    users: [],
    streams: [],
    streamMemberships: [
      {
        streamId: "stream_1",
        memberId: "member_1",
        notificationLevel: "everything",
        joinedAt: new Date().toISOString(),
      },
    ],
    dmPeers: [],
    personas: [],
    bots: [],
    emojis: [],
    emojiWeights: {},
    commands: [],
    unreadCounts: { stream_1: 2 },
    mentionCounts: { stream_1: 0 },
    activityCounts: { stream_1: 0 },
    unreadActivityCount: 0,
    mutedStreamIds: [],
    labels: [],
    labelAssignments: [],
    viewerPermissions: [],
    sidebarConfig: DEFAULT_SIDEBAR_CONFIG,
    userPreferences: {
      workspaceId: "ws_1",
      userId: "member_1",
      theme: "system",
      messageSendMode: "enter",
      messageDisplay: "comfortable",
      dateFormat: "YYYY-MM-DD",
      timeFormat: "24h",
      timezone: "UTC",
      language: "en",
      notificationLevel: "all",
      sidebarCollapsed: false,
      mobileInlineAttachments: true,
      convertEmoticons: true,
      linkPreviewDefault: "open",
      linkPreviewOpenCount: 3,
      linkPreviewTypeOverrides: {},
      labelRemoveOnMove: "ask",
      unreadOpenPosition: "latest",
      inboxClearMode: "interaction",
      pushActions: ["mark_read", "remind"],
      pushReminderMinutes: 5,
      pushQuickReaction: "👍",
      quietOutsideWorkingHours: false,
      scratchpadCustomPrompt: null,
      codeBlockCollapseEnabled: true,
      codeBlockCollapseThreshold: 10,
      blockquoteCollapseEnabled: true,
      blockquoteCollapseThreshold: 6,
      jumboEmojiEnabled: true,
      jumboEmojiMax: 23,
      codeBlockWrap: "scroll",
      codeBlockWrapOverrides: {},
      messageCollapseEnabled: false,
      messageCollapseAtHeight: 420,
      messageCollapseToHeight: 240,
      messageCollapseThreshold: 16,
      boardCardCollapseEnabled: false,
      boardCardCollapseAtHeight: 600,
      boardCardCollapseToHeight: 320,
      boardCardCollapseThreshold: 600,
      boardFullTailCount: 1,
      boardLedgerRows: 15,
      boardLeadLineLength: 110,
      boardMassBadge: "count",
      boardDefaultLens: "all",
      boardDefaultViewId: null,
      voiceTranscriptionModel: null,
      voicePolishLevel: "opinionated",
      voiceSteeringWords: [],
      subagentModels: [],
      statusPresets: [],
      workSchedule: null,
      defaultCompanionPersonaId: null,
      gettingStartedDismissed: false,
      performanceDiagnosticsOptIn: false,
      analyticsConsent: "unset",
      sessionReplayOptIn: false,
      shareDeviceWithAgents: true,
      accessibility: {
        fontSize: "medium",
        fontFamily: "system",
        reducedMotion: false,
        highContrast: false,
        composerActionSide: "right",
      },
      keyboardShortcuts: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    featureFlags: { workspace: {}, user: {} },
    workspaceSettings: {
      ...DEFAULT_WORKSPACE_SETTINGS,
      workspaceId: "ws_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  }
}

async function seedEvent(id: string, streamId: string, sequence: string, status?: "pending" | "failed") {
  await db.events.put({
    ...(status ? { _status: status } : {}),
    id,
    workspaceId: "ws_1",
    streamId,
    sequence,
    _sequenceNum: Number(sequence),
    eventType: "message_created",
    payload: {},
    actorId: "member_1",
    actorType: "user",
    createdAt: new Date().toISOString(),
    _cachedAt: Date.now(),
  })
}

/**
 * `mockMarkAsRead` resolving only means the mutation fn returned — the frontier
 * writes happen afterwards, in `onSuccess`. React Query keeps a mutation
 * `pending` until its callbacks resolve, so this is the signal that the whole
 * handler has run. Without it a "nothing changed" assertion can pass vacuously.
 */
async function waitForReadHandlerToSettle(queryClient: QueryClient) {
  await waitFor(() => {
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .some((m) => m.state.status === "pending")
    ).toBe(false)
  })
}

describe("useUnreadCounts", () => {
  beforeEach(async () => {
    mockMarkAsRead.mockReset()
    mockMarkUnread.mockReset()
    mockMarkAllAsRead.mockReset()
    mockClearInbox.mockReset()
    mockPostMessage.mockReset()
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { controller: { postMessage: mockPostMessage } },
    })
    await clearAllCachedData()
    // A previous test's live query, kept through its teardown grace, would otherwise answer this test's first render.
    resetWorkspaceTableRegistry()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalServiceWorker) {
      Object.defineProperty(navigator, "serviceWorker", originalServiceWorker)
    } else {
      Reflect.deleteProperty(navigator, "serviceWorker")
    }
  })

  it("advances the standalone read frontier in IndexedDB when marking a stream as read", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())

    await db.streamMemberships.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: "everything",
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    await seedEvent("event_new", "stream_1", "77")

    mockMarkAsRead.mockResolvedValue(legacyReadResponse())

    const { result } = renderHook(() => useUnreadCounts("ws_1"), {
      wrapper: createWrapper(queryClient),
    })

    act(() => {
      result.current.markAsRead("stream_1", "event_new")
    })

    // The frontier lands in stream_read_state; membership is never written on a read.
    await waitFor(async () => {
      await expect(db.streamReadState.get("ws_1:stream_1")).resolves.toMatchObject({
        lastReadEventId: "event_new",
      })
    })

    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBe("event_new")
    expect(bootstrap?.unreadCounts.stream_1).toBe(0)
  })

  it("does not drag the frontier backward when marking read up to a row below the watermark", async () => {
    // "Mark as read up to here" on an older row. The server's store is monotonic
    // (ReadStateRepository.advance rejects the stale advance and returns the
    // higher frontier), so lowering it locally would resurface an already-read
    // run as unread until the echo landed.
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      ...makeBootstrap(),
      streamReadState: { stream_1: { lastReadEventId: "evt_500", lastReadSequence: "500", lastReadAt: null } },
    })
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_500",
      lastReadSequence: "500",
      lastReadAt: null,
      _cachedAt: Date.now() - 5000,
    })
    await seedEvent("evt_300", "stream_1", "300")

    mockMarkAsRead.mockResolvedValue(legacyReadResponse())

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAsRead("stream_1", "evt_300", { partial: true })
    })

    await waitForReadHandlerToSettle(queryClient)
    await expect(db.streamReadState.get("ws_1:stream_1")).resolves.toMatchObject({
      lastReadEventId: "evt_500",
      lastReadSequence: "500",
    })
    expect(
      queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streamReadState?.stream_1
    ).toMatchObject({ lastReadEventId: "evt_500", lastReadSequence: "500" })
  })

  it("advances the read pointer but keeps the unread badge on a partial read", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())

    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    await seedEvent("event_mid", "stream_1", "33")

    mockMarkAsRead.mockResolvedValue(legacyReadResponse())

    const { result } = renderHook(() => useUnreadCounts("ws_1"), {
      wrapper: createWrapper(queryClient),
    })

    act(() => {
      result.current.markAsRead("stream_1", "event_mid", { partial: true })
    })

    await waitFor(() => {
      const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
      expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBe("event_mid")
    })

    // Pointer advanced, but the badge is untouched — the server `stream:read`
    // round-trip owns the true remaining count (no sticky optimistic zero).
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(2)
    expect(await db.unreadState.get("ws_1")).toMatchObject({ unreadCounts: { stream_1: 2 } })
  })

  it("writes nothing when the server reports the read as a no-op", async () => {
    // A 200 with a null readState means the event id resolved to nothing: the
    // server wrote nothing, so neither counters nor frontier may move locally.
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })
    await seedEvent("event_new", "stream_1", "77")

    mockMarkAsRead.mockResolvedValue({
      membership: null,
      readState: null,
      lastReadOrdinal: null,
      readMessageIds: null,
    })

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    let outcome!: Promise<{ applied: boolean }>
    act(() => {
      outcome = result.current.markAsRead("stream_1", "event_new")
    })

    await expect(outcome).resolves.toEqual({ applied: false })
    await waitForReadHandlerToSettle(queryClient)
    expect(await db.streamReadState.get("ws_1:stream_1")).toBeUndefined()
    expect(await db.unreadState.get("ws_1")).toMatchObject({ unreadCounts: { stream_1: 2 } })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.unreadCounts.stream_1).toBe(2)
    expect(bootstrap?.streamReadState?.stream_1).toBeUndefined()
  })

  it("should advance the frontier without writing a membership row when markAsRead returns null membership", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    mockMarkAsRead.mockResolvedValue({
      membership: null,
      readState: { lastReadEventId: "event_new", lastReadSequence: "77", lastReadAt: null },
    })

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAsRead("stream_thread", "event_new")
    })

    await waitForReadHandlerToSettle(queryClient)
    expect({
      membership: await db.streamMemberships.get("ws_1:stream_thread"),
      frontier: (await db.streamReadState.get("ws_1:stream_thread"))?.lastReadEventId,
    }).toEqual({ membership: undefined, frontier: "event_new" })
  })

  it.each(["pending", "failed"] as const)(
    "should not advance the frontier when the read pointer is the viewer's own %s row",
    async (status) => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const queryClient = new QueryClient()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
      await seedEvent("msg_own", "stream_1", String(Date.now()), status)
      mockMarkAsRead.mockResolvedValue(legacyReadResponse())

      const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
      act(() => {
        result.current.markAsRead("stream_1", "msg_own")
      })

      await waitForReadHandlerToSettle(queryClient)
      expect({
        idb: await db.streamReadState.get("ws_1:stream_1"),
        cache: queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))?.streamReadState,
      }).toEqual({ idb: undefined, cache: undefined })
    }
  )

  it("skips an optimistic temp_ read pointer but still sends a confirmed event id", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())

    mockMarkAsRead.mockResolvedValue(legacyReadResponse())

    const { result } = renderHook(() => useUnreadCounts("ws_1"), {
      wrapper: createWrapper(queryClient),
    })

    // A temp_ id is an unconfirmed optimistic event with no server stream_events
    // row; persisting it would pin the watermark to sequence 0 and report the whole
    // stream — including the user's own messages — as unread. The mutation is skipped.
    act(() => {
      result.current.markAsRead("stream_1", "temp_optimistic")
    })
    expect(mockMarkAsRead).not.toHaveBeenCalled()
    // No read advanced, so no notification is dismissed for the optimistic id.
    expect(mockPostMessage).not.toHaveBeenCalled()

    // The real event id (after the server echo swaps it in) is sent normally.
    act(() => {
      result.current.markAsRead("stream_1", "event_new")
    })
    await waitFor(() => expect(mockMarkAsRead).toHaveBeenCalledWith("ws_1", "stream_1", "event_new"))
    await waitForReadHandlerToSettle(queryClient)
  })

  it("markUnread applies the returned frontier without writing membership", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    await db.streamMemberships.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: "everything",
      joinedAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })

    mockMarkUnread.mockResolvedValue({
      membership: {
        streamId: "stream_1",
        memberId: "member_1",
        notificationLevel: "everything",
        joinedAt: new Date().toISOString(),
      },
      readState: { lastReadEventId: "evt_1", lastReadSequence: "1", lastReadAt: null },
    })

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markUnread("stream_1", "msg_target")
    })

    await waitFor(() => expect(mockMarkUnread).toHaveBeenCalledWith("ws_1", "stream_1", "msg_target"))
    await waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
        lastReadEventId: "evt_1",
        lastReadSequence: "1",
      })
    })
    expect(await db.streamMemberships.get("ws_1:stream_1")).toMatchObject({ notificationLevel: "everything" })
  })

  it("markUnread applies the returned frontier for a non-member without fabricating membership", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())

    mockMarkUnread.mockResolvedValue({
      membership: null,
      readState: { lastReadEventId: "evt_1", lastReadSequence: "1", lastReadAt: null },
    })

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markUnread("stream_thread", "msg_target")
    })

    await waitFor(() => expect(mockMarkUnread).toHaveBeenCalledWith("ws_1", "stream_thread", "msg_target"))
    expect(await db.streamMemberships.get("ws_1:stream_thread")).toBeUndefined()
    await waitFor(async () => {
      expect(await db.streamReadState.get("ws_1:stream_thread")).toMatchObject({ lastReadEventId: "evt_1" })
    })
  })

  it("never regresses a higher local frontier when marking all as read", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), {
      ...makeBootstrap(),
      streamReadState: { stream_1: { lastReadEventId: "event_ahead", lastReadSequence: "200", lastReadAt: null } },
    })
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "event_ahead",
      lastReadSequence: "200",
      lastReadAt: null,
      // Pre-departure state: backdated so the touched-at guard treats it as
      // pre-existing, not a mid-flight touch.
      _cachedAt: Date.now() - 5000,
    })
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now(),
    })

    // A stale/replayed snapshot (sequence 100 < local 200) must not move the
    // frontier backward, though the counter still clears.
    mockMarkAllAsRead.mockResolvedValue({
      updatedStreamIds: ["stream_1"],
      frontiers: [
        {
          streamId: "stream_1",
          lastReadEventId: "event_latest",
          lastReadSequence: "100",
          lastReadOrdinal: 2,
          lastReadAt: "2024-01-01T00:00:00.000Z",
        },
      ],
    })

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAllAsRead()
    })

    await waitFor(() => {
      const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
      expect(bootstrap?.unreadCounts.stream_1).toBe(0)
    })
    await waitFor(async () => {
      await expect(db.streamReadState.get("ws_1:stream_1")).resolves.toMatchObject({
        lastReadEventId: "event_ahead",
        lastReadSequence: "200",
      })
    })
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadSequence).toBe("200")
  })

  // Ordering guard: the mutation captures its departure time; a read-state
  // write that lands while the request is in flight (the request's own socket
  // echo, or a LATER action) owns the stream, so the stale HTTP success is a
  // no-op. An old read must not erase a later explicit unread, and vice versa.
  function memberResponse(): StreamMember {
    return {
      streamId: "stream_1",
      memberId: "member_1",
      notificationLevel: "everything",
      joinedAt: new Date().toISOString(),
    }
  }

  it("a delayed markAsRead success is a no-op when a later explicit unread touched the stream mid-flight", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2 },
      mentionCounts: { stream_1: 0 },
      activityCounts: { stream_1: 0 },
      unreadActivityCount: 0,
      unreadActivities: [],
      mutedStreamIds: [],
      _cachedAt: Date.now() - 5000,
    })

    let resolveRead!: (response: MarkAsReadResponse) => void
    mockMarkAsRead.mockReturnValue(new Promise((resolve) => (resolveRead = resolve)))

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAsRead("stream_1", "evt_100")
    })
    await waitFor(() => expect(mockMarkAsRead).toHaveBeenCalledWith("ws_1", "stream_1", "evt_100"))

    // A LATER explicit unread lands while the read is in flight: its
    // stream:read_set echo SETs the standalone frontier back to evt_50 and
    // stamps the touched time.
    await db.streamReadState.put({
      id: "ws_1:stream_1",
      workspaceId: "ws_1",
      streamId: "stream_1",
      lastReadEventId: "evt_50",
      lastReadSequence: "50",
      lastReadAt: new Date().toISOString(),
      _cachedAt: Date.now(),
    })

    // The stale read response finally resolves — it must NOT restore evt_100.
    await act(async () => {
      resolveRead({ membership: memberResponse() })
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({ lastReadEventId: "evt_50" })
    // The stale success wrote nothing: no frontier publish in the cache, no
    // membership row fabricated, and a full read would have zeroed the badge.
    const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(bootstrap?.streamReadState?.stream_1?.lastReadEventId).toBeUndefined()
    expect(bootstrap?.unreadCounts.stream_1).toBe(2)
    expect(await db.streamMemberships.get("ws_1:stream_1")).toBeUndefined()
    expect(await db.unreadState.get("ws_1")).toMatchObject({ unreadCounts: { stream_1: 2 } })
  })

  // Mark-all ordering guard: the mutation captures its departure time; the
  // response is filtered PER STREAM inside the single atomic transaction. A
  // stream touched after departure (the request's own stream:read_all echo, or
  // a LATER explicit unread) skips every response effect — an old mark-all
  // must not erase a later unread. Untouched streams still apply.
  function makeActivity(id: string, streamId: string): Activity {
    return {
      id,
      workspaceId: "ws_1",
      userId: "member_1",
      activityType: "message",
      streamId,
      messageId: `msg_${id}`,
      actorId: "persona_system_ariadne",
      actorType: "persona",
      context: {},
      readAt: null,
      createdAt: new Date().toISOString(),
      isSelf: false,
      emoji: null,
    }
  }

  async function seedFrontier(
    streamId: string,
    lastReadEventId: string | null,
    lastReadSequence: string | null,
    cachedAt: number
  ) {
    await db.streamReadState.put({
      id: `ws_1:${streamId}`,
      workspaceId: "ws_1",
      streamId,
      lastReadEventId,
      lastReadSequence,
      lastReadAt: null,
      _cachedAt: cachedAt,
    })
  }

  async function seedMarkAllState() {
    const queryClient = new QueryClient()
    const bootstrap = makeBootstrap()
    bootstrap.unreadCounts = { stream_1: 2, stream_2: 3 }
    bootstrap.readMessageIds = { stream_1: ["msg_a"], stream_2: ["msg_b"] }
    bootstrap.unreadActivities = [makeActivity("act_1", "stream_1"), makeActivity("act_2", "stream_2")]
    bootstrap.activityCounts = { stream_1: 1, stream_2: 1 }
    bootstrap.unreadActivityCount = 2
    queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), bootstrap)

    await db.unreadState.put({
      id: "ws_1",
      workspaceId: "ws_1",
      unreadCounts: { stream_1: 2, stream_2: 3 },
      mentionCounts: {},
      activityCounts: { stream_1: 1, stream_2: 1 },
      unreadActivityCount: 2,
      unreadActivities: [makeActivity("act_1", "stream_1"), makeActivity("act_2", "stream_2")],
      readMessageIds: { stream_1: ["msg_a"], stream_2: ["msg_b"] },
      mutedStreamIds: [],
      _cachedAt: Date.now() - 5000,
    })
    await seedFrontier("stream_1", "event_old", "10", Date.now() - 5000)
    await seedFrontier("stream_2", "event_old", "20", Date.now() - 5000)
    return queryClient
  }

  it("a same-request socket echo followed by the delayed HTTP success is idempotent", async () => {
    const queryClient = await seedMarkAllState()

    let resolveMarkAll!: (response: MarkAllAsReadResponse) => void
    mockMarkAllAsRead.mockReturnValue(new Promise((resolve) => (resolveMarkAll = resolve)))

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAllAsRead()
    })
    await waitFor(() => expect(mockMarkAllAsRead).toHaveBeenCalledWith("ws_1"))

    // The request's own stream:read_all socket echo lands first: zeroes both
    // counters, clears the overlays and held activities, and stamps every
    // frontier row (sync-log order owns the state from here).
    const echoAt = Date.now()
    await db.unreadState.put({
      ...(await db.unreadState.get("ws_1"))!,
      unreadCounts: { stream_1: 0, stream_2: 0 },
      readMessageIds: {},
      unreadActivities: [],
      activityCounts: {},
      mentionCounts: {},
      unreadActivityCount: 0,
      _cachedAt: echoAt,
    })
    await seedFrontier("stream_1", "event_old", "10", echoAt)
    await seedFrontier("stream_2", "event_old", "20", echoAt)
    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"), (old) => ({
      ...old!,
      unreadCounts: { stream_1: 0, stream_2: 0 },
      readMessageIds: {},
      unreadActivities: [],
      activityCounts: {},
      mentionCounts: {},
      unreadActivityCount: 0,
    }))

    // The delayed HTTP success resolves with the same streams — every stream
    // was touched by the echo, so the success is a no-op.
    await act(async () => {
      resolveMarkAll({ updatedStreamIds: ["stream_1", "stream_2"] })
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    const state = await db.unreadState.get("ws_1")
    expect(state?.unreadCounts).toEqual({ stream_1: 0, stream_2: 0 })
    expect(state?.readMessageIds).toEqual({})
    expect(state?.unreadActivities).toEqual([])
    // Frontier rows keep the echo's values AND stamp — the HTTP success writes nothing.
    expect(await db.streamReadState.get("ws_1:stream_1")).toMatchObject({
      lastReadEventId: "event_old",
      lastReadSequence: "10",
      _cachedAt: echoAt,
    })
    expect(await db.streamReadState.get("ws_1:stream_2")).toMatchObject({
      lastReadEventId: "event_old",
      lastReadSequence: "20",
      _cachedAt: echoAt,
    })
    const updated = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
    expect(updated?.unreadCounts).toEqual({ stream_1: 0, stream_2: 0 })
    expect(updated?.readMessageIds).toEqual({})
    expect(updated?.unreadActivities).toEqual([])
  })

  it("a failed mark-all transaction aborts atomically — the cache publishes, IDB keeps the pre-response state", async () => {
    const queryClient = await seedMarkAllState()

    mockMarkAllAsRead.mockResolvedValue({ updatedStreamIds: ["stream_1", "stream_2"] })
    const putSpy = vi.spyOn(db.unreadState, "put").mockRejectedValueOnce(new Error("idb boom"))

    const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
    act(() => {
      result.current.markAllAsRead()
    })

    // Cache publication precedes the transaction and still applies.
    await waitFor(() => {
      const updated = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
      expect(updated?.unreadCounts).toEqual({ stream_1: 0, stream_2: 0 })
    })

    // The transaction aborts as a unit: no stream zeroed in IDB, overlays and
    // held activities intact — the single atomic transaction's failure semantics.
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    const state = await db.unreadState.get("ws_1")
    expect(state?.unreadCounts).toEqual({ stream_1: 2, stream_2: 3 })
    expect(state?.readMessageIds).toEqual({ stream_1: ["msg_a"], stream_2: ["msg_b"] })
    expect(state?.unreadActivities?.map((a) => a.id)).toEqual(["act_1", "act_2"])
    putSpy.mockRestore()
  })

  it.each([
    {
      action: "mark-all-read",
      run: (actions: ReturnType<typeof useUnreadCounts>) => actions.markAllAsRead(),
      remaining: [],
    },
    {
      action: "clearInbox",
      run: (actions: ReturnType<typeof useUnreadCounts>) => actions.clearInbox(["stream_1"]),
      remaining: ["act_2"],
    },
  ])(
    "should drop every activity on mark-all-read but only the cleared streams' activities on clearInbox: $action",
    async ({ run, remaining }) => {
      const queryClient = await seedMarkAllState()
      const frontier = {
        streamId: "stream_1",
        lastReadEventId: "event_latest",
        lastReadSequence: "30",
        lastReadOrdinal: 2,
        lastReadAt: "2024-01-01T00:00:00.000Z",
      }
      mockMarkAllAsRead.mockResolvedValue({ updatedStreamIds: ["stream_1"], frontiers: [frontier] })
      mockClearInbox.mockResolvedValue({ clearedStreamIds: ["stream_1"], frontiers: [frontier] })

      const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
      act(() => {
        run(result.current)
      })

      await waitForReadHandlerToSettle(queryClient)
      expect({
        idb: (await db.unreadState.get("ws_1"))?.unreadActivities?.map((a) => a.id),
        cache: queryClient
          .getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap("ws_1"))
          ?.unreadActivities?.map((a) => a.id),
      }).toEqual({ idb: remaining, cache: remaining })
    }
  )

  describe("Inbox (held streams)", () => {
    async function seedUnreadState(overrides: Partial<Parameters<typeof db.unreadState.put>[0]> = {}) {
      await db.unreadState.put({
        id: "ws_1",
        workspaceId: "ws_1",
        unreadCounts: { stream_1: 2, stream_2: 0 },
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        inboxHeldStreamIds: [],
        _cachedAt: Date.now(),
        ...overrides,
      })
    }

    it("rolls back only the streams that were actually held before the failed clear", async () => {
      // stream_2 wasn't held to begin with — a failed clear must not
      // manufacture a hold for it.
      await seedUnreadState({ inboxHeldStreamIds: ["stream_1"] })
      const queryClient = new QueryClient()
      queryClient.setQueryData(workspaceKeys.bootstrap("ws_1"), makeBootstrap())
      mockClearInbox.mockRejectedValue(new Error("network boom"))

      const { result } = renderHook(() => useUnreadCounts("ws_1"), { wrapper: createWrapper(queryClient) })
      await waitFor(() => expect(result.current.isInboxHeld("stream_1")).toBe(true))
      act(() => {
        result.current.clearInbox(["stream_1", "stream_2"])
      })

      await waitFor(async () => {
        const state = await db.unreadState.get("ws_1")
        expect(state?.inboxHeldStreamIds).toEqual(["stream_1"])
        expect(state?.inboxHeldStreamIds).not.toContain("stream_2")
      })
    })
  })
})
