import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import type { Socket } from "socket.io-client"
import { StreamTypes, type BoardPost, type ConversationWithStaleness, type StreamConversation } from "@threahq/types"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import * as queueDraftModule from "./use-queue-draft-message"
import * as boardStoreModule from "@/stores/board-store"
import { putHidden } from "@/stores/board-exclusions-store"
import { SocketEventGate } from "@/sync/socket-event-gate"
import {
  useConversations,
  useReplyToBoardPost,
  useSettleConversationMessage,
  usePersistStreamConversations,
  useConversationBoardPost,
  useUpdateConversation,
  useConversationsById,
  useWorkspaceConversations,
  useBoardExclusions,
  conversationKeys,
} from "./use-conversations"
import { db } from "@/db"
import { planBoardReply } from "@/lib/board/reply-plan"
import { ApiError } from "@/api/client"
import { buildConversationOverlayModel } from "@/components/timeline/conversation-overlay/model"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_1"

function createTestSocket() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>()

  const socket = {
    on(event: string, handler: (payload: unknown) => void) {
      const set = handlers.get(event) ?? new Set()
      set.add(handler)
      handlers.set(event, set)
      return this
    },
    off(event: string, handler: (payload: unknown) => void) {
      handlers.get(event)?.delete(handler)
      return this
    },
  } as unknown as Socket

  return {
    socket,
    emit(event: string, payload: unknown) {
      handlers.get(event)?.forEach((handler) => handler(payload))
    },
  }
}

function makeConversation(id: string): ConversationWithStaleness {
  return { id } as unknown as ConversationWithStaleness
}

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return { queryClient, wrapper }
}

function listKey() {
  return conversationKeys.list(WORKSPACE_ID, STREAM_ID, { status: undefined, limit: undefined })
}

describe("useWorkspaceConversations", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 5, 22, hour)).toISOString()
  const cardOf = (id: string, updatedHour: number, openingId: string) =>
    ({
      conversation: {
        id,
        streamId: STREAM_ID,
        messageIds: [openingId],
        lastActivityAt: at(updatedHour),
        updatedAt: at(updatedHour),
      },
      openingMessage: { id: openingId, streamId: STREAM_ID },
      recentMessages: [],
      totalReplies: 0,
      streamIds: [STREAM_ID],
      settlingMessageIds: [],
      isMine: false,
    }) as unknown as BoardPost
  const openingOf = async (id: string) => (await db.conversations.get([WORKSPACE_ID, id]))?.openingMessage?.id

  it("should not write a page it already has over cards that changed or left since", async () => {
    await db.conversations.clear()
    const listByWorkspace = vi.fn(async (_ws: string, { cursor }: { cursor?: string }) =>
      cursor
        ? { posts: [cardOf("conv_older", 1, "msg_older")], nextCursor: null }
        : { posts: [cardOf("conv_split", 3, "msg_old"), cardOf("conv_gone", 2, "msg_gone")], nextCursor: "older" }
    )
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      listByWorkspace,
    } as unknown as contextsModule.ConversationService)
    const { wrapper } = createWrapper()
    const { result, unmount } = renderHook(() => useWorkspaceConversations(WORKSPACE_ID), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    await boardStoreModule.seedBoardPosts(WORKSPACE_ID, [cardOf("conv_split", 4, "msg_new")])
    await db.conversations.delete([WORKSPACE_ID, "conv_gone"])

    await act(() => result.current.fetchNextPage())
    unmount()
    renderHook(() => useWorkspaceConversations(WORKSPACE_ID), { wrapper })
    await waitFor(async () => expect(await openingOf("conv_older")).toBe("msg_older"))
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(await openingOf("conv_split")).toBe("msg_new")
    expect(await openingOf("conv_gone")).toBeUndefined()
  })
})

describe("useBoardExclusions", () => {
  it("should keep a conversation hidden since the last fetch hidden when the Board opens again", async () => {
    await db.boardHiddenConversations.clear()
    const getBoardExclusions = vi.fn().mockResolvedValue({ hiddenConversations: [], mutedStreamIds: [] })
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      getBoardExclusions,
    } as unknown as contextsModule.ConversationService)
    const { wrapper } = createWrapper()
    const { result, unmount } = renderHook(() => useBoardExclusions(WORKSPACE_ID), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    await putHidden(WORKSPACE_ID, "conv_hidden", Date.now())

    unmount()
    renderHook(() => useBoardExclusions(WORKSPACE_ID), { wrapper })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    expect(await db.boardHiddenConversations.get([WORKSPACE_ID, "conv_hidden"])).toBeDefined()
    expect(getBoardExclusions).toHaveBeenCalledTimes(1)
  })
})

describe("useConversations event registration", () => {
  let reconnectCount: number

  beforeEach(() => {
    vi.restoreAllMocks()
    reconnectCount = 0
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      listByStream: vi.fn().mockResolvedValue([]),
    } as unknown as contextsModule.ConversationService)
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockImplementation(() => reconnectCount)
  })

  it("skips the reconnect invalidation when a sync engine is mounted (catch-up replay covers the gap)", async () => {
    const { socket } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)

    const gate = new SocketEventGate(WORKSPACE_ID)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue({
      getLiveEventSource: () => gate,
    } as unknown as syncEngineModule.SyncEngine)

    const { queryClient, wrapper } = createWrapper()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    reconnectCount = 1
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual([]))

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: listKey() })

    await act(async () => {
      await gate.dispatch("conversation:created", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversation: makeConversation("conv_1"),
      })
    })
    expect(queryClient.getQueryData(listKey())).toEqual([{ ...makeConversation("conv_1"), settlingMessageIds: [] }])

    gate.dispose()
  })

  it("patches list-cache membership from conversation:message_assigned (primary → messageIds, idempotent)", async () => {
    const { socket, emit } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)

    const { queryClient, wrapper } = createWrapper()
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual([]))

    const conv = {
      id: "conv_1",
      messageIds: ["msg_1"],
      secondaryMessageIds: [],
    } as unknown as ConversationWithStaleness
    const other = {
      id: "conv_2",
      messageIds: ["msg_x"],
      secondaryMessageIds: [],
    } as unknown as ConversationWithStaleness
    queryClient.setQueryData(listKey(), [conv, other])
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    act(() => {
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_2",
        conversationId: "conv_1",
        isPrimary: true,
        reason: "declared",
      })
    })

    const afterAssign = queryClient.getQueryData<ConversationWithStaleness[]>(listKey())!
    expect(afterAssign.find((c) => c.id === "conv_1")!.messageIds).toEqual(["msg_1", "msg_2"])
    expect(afterAssign.find((c) => c.id === "conv_2")!.messageIds).toEqual(["msg_x"])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.messages(WORKSPACE_ID, "conv_1") })

    act(() => {
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_2",
        conversationId: "conv_1",
        isPrimary: true,
        reason: "declared",
      })
    })
    expect(
      queryClient.getQueryData<ConversationWithStaleness[]>(listKey())!.find((c) => c.id === "conv_1")!.messageIds
    ).toEqual(["msg_1", "msg_2"])
  })

  it("tracks a provisional assignment in settlingMessageIds until a conversation:updated settles it", async () => {
    const { socket, emit } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)

    const { queryClient, wrapper } = createWrapper()
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual([]))

    const conv = {
      id: "conv_1",
      messageIds: ["msg_1"],
      secondaryMessageIds: [],
      settlingMessageIds: [],
    } as unknown as StreamConversation
    queryClient.setQueryData(listKey(), [conv])

    act(() => {
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_2",
        conversationId: "conv_1",
        isPrimary: true,
        reason: "provisional",
        settling: true,
      })
    })
    expect(queryClient.getQueryData<StreamConversation[]>(listKey())![0]).toMatchObject({
      messageIds: ["msg_1", "msg_2"],
      settlingMessageIds: ["msg_2"],
    })

    act(() => {
      emit("conversation:updated", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversationId: "conv_1",
        conversation: { ...conv, messageIds: ["msg_1", "msg_2"] },
      })
    })
    expect(queryClient.getQueryData<StreamConversation[]>(listKey())![0].settlingMessageIds).toEqual(["msg_2"])

    act(() => {
      emit("conversation:updated", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversationId: "conv_1",
        conversation: { ...conv, messageIds: ["msg_1", "msg_2"] },
        settlingMessageIds: [],
      })
    })
    expect(queryClient.getQueryData<StreamConversation[]>(listKey())![0].settlingMessageIds).toEqual([])
  })
})

describe("useConversations list for the first paint", () => {
  const cachedList = [{ id: "conv_cached", messageIds: ["msg_1", "msg_2"] }] as unknown as StreamConversation[]
  const fetchedList = [
    { id: "conv_a", messageIds: ["msg_1"] },
    { id: "conv_b", messageIds: ["msg_2"] },
  ] as unknown as StreamConversation[]

  function serveList(listByStream: (...args: unknown[]) => Promise<StreamConversation[]>) {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      listByStream,
    } as unknown as contextsModule.ConversationService)
  }

  function renderStreamList() {
    const { queryClient, wrapper } = createWrapper()
    const { result } = renderHook(
      () => {
        usePersistStreamConversations()
        return useConversations(WORKSPACE_ID, STREAM_ID)
      },
      { wrapper }
    )
    const firstPaint = () => ({ listPending: result.current.listPending, conversations: result.current.conversations })
    return { queryClient, firstPaint }
  }

  async function cacheList(conversations: StreamConversation[]) {
    await db.streamConversations.put({ workspaceId: WORKSPACE_ID, streamId: STREAM_ID, conversations, _cachedAt: 1 })
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(createTestSocket().socket)
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockReturnValue(0)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)
    await db.streamConversations.clear()
  })

  it("should group by the cached list while the request is still out", async () => {
    await cacheList(cachedList)
    serveList(() => new Promise(() => {}))
    const { firstPaint } = renderStreamList()

    await waitFor(() => expect(firstPaint()).toEqual({ listPending: false, conversations: cachedList }))
  })

  it("should never report an empty list as settled before the cached list is in, when offline", async () => {
    await cacheList(cachedList)
    serveList(() => new Promise(() => {}))
    onlineManager.setOnline(false)
    try {
      const { wrapper } = createWrapper()
      const paints: { listPending: boolean; conversations: StreamConversation[] }[] = []
      renderHook(
        () => {
          const { listPending, conversations } = useConversations(WORKSPACE_ID, STREAM_ID)
          paints.push({ listPending, conversations })
        },
        { wrapper }
      )

      await waitFor(() => expect(paints.at(-1)).toEqual({ listPending: false, conversations: cachedList }))
      expect(paints).not.toContainEqual({ listPending: false, conversations: [] })
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it("should never show the stream's cached whole list as a filtered one", async () => {
    await cacheList(cachedList)
    serveList(() => new Promise(() => {}))
    const { wrapper } = createWrapper()
    const { result, rerender } = renderHook(
      (filter: { status?: "active" }) => useConversations(WORKSPACE_ID, STREAM_ID, filter),
      { wrapper, initialProps: {} }
    )
    await waitFor(() => expect(result.current.conversations).toEqual(cachedList))

    rerender({ status: "active" })
    expect(result.current.conversations).toEqual([])
  })

  it("should never persist a filtered list as the stream's list", async () => {
    serveList(() => Promise.resolve(fetchedList))
    const { queryClient, wrapper } = createWrapper()
    renderHook(
      () => {
        usePersistStreamConversations()
        return useConversations(WORKSPACE_ID, STREAM_ID, { status: "active" })
      },
      { wrapper }
    )

    await waitFor(() =>
      expect(queryClient.getQueryData(conversationKeys.list(WORKSPACE_ID, STREAM_ID, { status: "active" }))).toEqual(
        fetchedList
      )
    )
    expect(await db.streamConversations.toArray()).toEqual([])
  })
})

describe("planBoardReply", () => {
  it("converts a lone message in a channel or DM into a thread off the opener", () => {
    expect(planBoardReply({ hostStreamType: StreamTypes.CHANNEL, messageCount: 1, openingMessageId: "m1" })).toEqual({
      kind: "convertToThread",
      parentMessageId: "m1",
    })
    expect(planBoardReply({ hostStreamType: StreamTypes.DM, messageCount: 1, openingMessageId: "m1" })).toEqual({
      kind: "convertToThread",
      parentMessageId: "m1",
    })
  })

  it("keeps a flat conversation with replies flat — no stray thread", () => {
    expect(planBoardReply({ hostStreamType: StreamTypes.CHANNEL, messageCount: 3, openingMessageId: "m1" })).toEqual({
      kind: "intoConversation",
    })
    expect(planBoardReply({ hostStreamType: StreamTypes.DM, messageCount: 2, openingMessageId: "m1" })).toEqual({
      kind: "intoConversation",
    })
  })

  it("never threads a scratchpad, even a lone one", () => {
    expect(planBoardReply({ hostStreamType: StreamTypes.SCRATCHPAD, messageCount: 1, openingMessageId: "m1" })).toEqual(
      {
        kind: "intoConversation",
      }
    )
  })
})

describe("useReplyToBoardPost", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  function mockReplyDeps() {
    const queueDraftMessage = vi.fn().mockResolvedValue({ clientId: "temp_abc" })
    vi.spyOn(queueDraftModule, "useQueueDraftMessage").mockReturnValue({
      queueDraftMessage,
      currentUserId: "user_1",
    } as unknown as ReturnType<typeof queueDraftModule.useQueueDraftMessage>)
    return { queueDraftMessage }
  }

  const DOC = { type: "doc", content: [] }

  it("converts a lone channel post into a thread, attaching the reply to the same source via threadFromMessage", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    let res: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined
    await act(async () => {
      res = await result.current.mutateAsync({
        conversation: { id: "conv_1", streamId: "chan_1" },
        openingMessageId: "msg_open",
        hostStreamType: StreamTypes.CHANNEL,
        messageCount: 1,
        contentJson: DOC,
      })
    })

    expect(queueDraftMessage).toHaveBeenCalledWith(
      expect.objectContaining({ contentJson: DOC }),
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        streamId: "draft:chan_1:msg_open",
        draftId: "draft:chan_1:msg_open",
        streamCreation: { type: StreamTypes.THREAD, parentStreamId: "chan_1", parentAnchorId: "msg_open" },
        conversation: { intent: "threadFromMessage", sourceConversationId: "conv_1" },
      })
    )
    expect(res).toEqual({ plan: { kind: "convertToThread", parentMessageId: "msg_open" } })
  })

  it("targets the conversation's most-recently-active stream, not its anchor (recency-biased)", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        conversation: { id: "conv_1", streamId: "chan_1" },
        openingMessageId: "msg_open",
        hostStreamType: StreamTypes.CHANNEL,
        messageCount: 3,
        lastActiveStreamId: "thread_x",
        contentJson: DOC,
      })
    })

    expect(queueDraftMessage).toHaveBeenCalledWith(
      expect.objectContaining({ contentJson: DOC }),
      expect.objectContaining({
        streamId: "thread_x",
        conversation: { intent: "existing", conversationId: "conv_1" },
      })
    )
  })
})

describe("useSettleConversationMessage", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("merges the confirmed aggregate and the shrunken settling set into the list cache, the board store and the by-id post", async () => {
    const conversation = makeConversation("conv_1")
    const settleMessage = vi.fn().mockResolvedValue({
      conversation,
      previousConversation: null,
      settlingMessageIds: ["m_2"],
    })
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      settleMessage,
    } as unknown as contextsModule.ConversationService)
    const merge = vi.spyOn(boardStoreModule, "mergeBoardConversation").mockResolvedValue(true)

    const { queryClient, wrapper } = createWrapper()
    queryClient.setQueryData(conversationKeys.list(WORKSPACE_ID, STREAM_ID, {}), [
      makeConversation("conv_0"),
      { id: "conv_1", topicSummary: "stale" } as unknown as ConversationWithStaleness,
    ])
    queryClient.setQueryData(conversationKeys.boardPost(WORKSPACE_ID, "conv_1"), {
      conversation: { id: "conv_1", topicSummary: "stale" },
      settlingMessageIds: ["m_1", "m_2"],
      recentMessages: [],
    })

    const { result } = renderHook(() => useSettleConversationMessage(WORKSPACE_ID, STREAM_ID), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ messageId: "m_1", conversationId: "conv_1" })
    })

    expect(settleMessage).toHaveBeenCalledWith(WORKSPACE_ID, "conv_1", "m_1")
    expect(merge).toHaveBeenCalledWith(WORKSPACE_ID, "conv_1", conversation, ["m_2"])
    expect(queryClient.getQueryData(conversationKeys.list(WORKSPACE_ID, STREAM_ID, {}))).toEqual([
      makeConversation("conv_0"),
      { id: "conv_1", topicSummary: "stale" },
    ])
    expect(queryClient.getQueryData(conversationKeys.boardPost(WORKSPACE_ID, "conv_1"))).toEqual({
      conversation: { id: "conv_1", topicSummary: "stale" },
      settlingMessageIds: ["m_2"],
      recentMessages: [],
    })
  })

  it("should leave another workspace's by-id post untouched when both cache the same conversation id", async () => {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      settleMessage: vi.fn().mockResolvedValue({
        conversation: makeConversation("conv_1"),
        previousConversation: null,
        settlingMessageIds: ["m_2"],
      }),
    } as unknown as contextsModule.ConversationService)
    vi.spyOn(boardStoreModule, "mergeBoardConversation").mockResolvedValue(true)

    const { queryClient, wrapper } = createWrapper()
    const postFor = (settlingMessageIds: string[]) => ({
      conversation: { id: "conv_1", topicSummary: "stale" },
      settlingMessageIds,
      recentMessages: [],
    })
    queryClient.setQueryData(conversationKeys.boardPost(WORKSPACE_ID, "conv_1"), postFor(["m_1", "m_2"]))
    queryClient.setQueryData(conversationKeys.boardPost("ws_other", "conv_1"), postFor(["m_1", "m_2"]))

    const { result } = renderHook(() => useSettleConversationMessage(WORKSPACE_ID, STREAM_ID), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ messageId: "m_1", conversationId: "conv_1" })
    })

    expect({
      own: queryClient.getQueryData(conversationKeys.boardPost(WORKSPACE_ID, "conv_1")),
      other: queryClient.getQueryData(conversationKeys.boardPost("ws_other", "conv_1")),
    }).toEqual({ own: postFor(["m_2"]), other: postFor(["m_1", "m_2"]) })
  })
})

describe("useConversationBoardPost", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(boardStoreModule, "useBoardPost").mockReturnValue(null)
  })

  it.each([
    { status: 502, expected: { notFound: false, loadFailed: true } },
    { status: 404, expected: { notFound: true, loadFailed: false } },
  ])("should report $expected when the by-id board post fetch fails with a $status", async ({ status, expected }) => {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      getBoardPost: vi.fn().mockRejectedValue(new ApiError(status, "ERR", "failed")),
    } as unknown as contextsModule.ConversationService)
    const { wrapper } = createWrapper()

    const { result } = renderHook(() => useConversationBoardPost(WORKSPACE_ID, "conv_1"), { wrapper })

    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect({ notFound: result.current.notFound, loadFailed: result.current.loadFailed }).toEqual(expected)
  })
})

describe("useConversationsById", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockReturnValue(0)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)
  })

  it("should read the conversations still waiting once earlier reads fail", async () => {
    const ids = ["conv_1", "conv_2", "conv_3", "conv_4", "conv_5"]
    const getById = vi.fn(async (_workspaceId: string, conversationId: string) => {
      if (conversationId !== "conv_5") throw new ApiError(500, "ERR", "failed")
      return { ...makeConversation(conversationId), streamId: STREAM_ID }
    })
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      getById,
    } as unknown as contextsModule.ConversationService)
    const { wrapper } = createWrapper()

    const { result } = renderHook(() => useConversationsById(WORKSPACE_ID, ids), { wrapper })

    await waitFor(() => expect(result.current.map((c) => c.id)).toEqual(["conv_5"]))
  })
})

describe("useUpdateConversation", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.conversations.clear()
  })

  function renameInPanel(updateConversation: ReturnType<typeof vi.fn>, { listed = true } = {}) {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      updateConversation,
    } as unknown as contextsModule.ConversationService)
    vi.spyOn(boardStoreModule, "mergeBoardConversation").mockResolvedValue(true)
    const { queryClient, wrapper } = createWrapper()
    const saved = {
      id: "conv_1",
      streamId: STREAM_ID,
      topicSummary: "Old title",
      topicSummaryRevision: 2,
      status: "active",
      createdAt: "2026-12-01T10:00:00.000Z",
      lastActivityAt: "2026-12-01T10:00:00.000Z",
      messageIds: ["m_1"],
      settlingMessageIds: [],
    } as unknown as StreamConversation
    queryClient.setQueryData(listKey(), listed ? [saved] : [])
    queryClient.setQueryData(conversationKeys.byId(WORKSPACE_ID, "conv_1"), saved)
    const { messageIds: _, settlingMessageIds: __, ...mapped } = saved
    const mapKey = conversationKeys.streamMap(WORKSPACE_ID, STREAM_ID, "UTC")
    queryClient.setQueryData(mapKey, { conversations: [{ ...mapped, messageCount: 1 }], days: [] })
    const panelTitle = () =>
      buildConversationOverlayModel({
        streamId: STREAM_ID,
        map: queryClient.getQueryData(mapKey),
        listed: queryClient.getQueryData<StreamConversation[]>(listKey()) ?? [],
        resolved: [],
        mapPending: false,
        recentMessageBudget: 50,
      }).conversationsById.get("conv_1")?.topicSummary
    const byIdTitle = () =>
      queryClient.getQueryData<ConversationWithStaleness>(conversationKeys.byId(WORKSPACE_ID, "conv_1"))?.topicSummary
    const { result } = renderHook(() => useUpdateConversation(WORKSPACE_ID), { wrapper })
    return { result, panelTitle, byIdTitle, queryClient, saved, mapKey }
  }

  it("should keep the saved title in the panel when a map load that started before the rename answers after it", async () => {
    let answer: (value: unknown) => void = () => {}
    const updateConversation = vi.fn(() => new Promise((resolve) => (answer = resolve)))
    const { result, panelTitle, queryClient, mapKey } = renameInPanel(updateConversation, { listed: false })
    const staleMap = queryClient.getQueryData(mapKey)
    let answerMap: (value: unknown) => void = () => {}
    void queryClient.prefetchQuery({ queryKey: mapKey, queryFn: () => new Promise((resolve) => (answerMap = resolve)) })

    act(() => result.current.mutate({ conversationId: "conv_1", topicSummary: "New title" }))
    await waitFor(() => expect(panelTitle()).toBe("New title"))
    await act(async () =>
      answer({ conversation: { id: "conv_1", topicSummary: "New title", topicSummaryRevision: 3 } })
    )
    await act(async () => answerMap(staleMap))

    expect(panelTitle()).toBe("New title")
  })

  it("should show a rename in the panel for a conversation it knows only from the stream map, while it saves and once saved", async () => {
    let answer: (value: unknown) => void = () => {}
    const updateConversation = vi.fn(() => new Promise((resolve) => (answer = resolve)))
    const { result, panelTitle } = renameInPanel(updateConversation, { listed: false })

    act(() => result.current.mutate({ conversationId: "conv_1", topicSummary: "New title" }))
    await waitFor(() => expect(panelTitle()).toBe("New title"))
    await act(async () =>
      answer({ conversation: { id: "conv_1", topicSummary: "Settled title", topicSummaryRevision: 4 } })
    )

    expect(panelTitle()).toBe("Settled title")
  })

  it("should keep changes that arrive while a rename saves when the rename fails", async () => {
    let fail: (error: unknown) => void = () => {}
    const updateConversation = vi.fn(() => new Promise((_resolve, reject) => (fail = reject)))
    const { result, panelTitle, byIdTitle, queryClient, saved } = renameInPanel(updateConversation)
    const other = { ...saved, id: "conv_2", topicSummary: "Other title", messageIds: ["m_2"] }
    queryClient.setQueryData<StreamConversation[]>(listKey(), (old) => [...(old ?? []), other])

    act(() => result.current.mutate({ conversationId: "conv_1", topicSummary: "New title" }))
    await waitFor(() => expect(panelTitle()).toBe("New title"))
    queryClient.setQueryData<StreamConversation[]>(listKey(), (old) =>
      old?.map((c) => (c.id === "conv_2" ? { ...c, messageIds: [...c.messageIds, "m_3"] } : c))
    )
    queryClient.setQueryData<ConversationWithStaleness>(
      conversationKeys.byId(WORKSPACE_ID, "conv_1"),
      (old) => old && { ...old, topicSummary: "Their title", topicSummaryRevision: 4 }
    )
    await act(async () => fail(new ApiError(500, "ERR", "failed")))

    await waitFor(() => expect(panelTitle()).toBe("Old title"))
    expect({
      byId: byIdTitle(),
      list: queryClient
        .getQueryData<StreamConversation[]>(listKey())
        ?.map((c) => ({ id: c.id, title: c.topicSummary, revision: c.topicSummaryRevision, messageIds: c.messageIds })),
    }).toEqual({
      byId: "Their title",
      list: [
        { id: "conv_1", title: "Old title", revision: 2, messageIds: ["m_1"] },
        { id: "conv_2", title: "Other title", revision: 2, messageIds: ["m_2", "m_3"] },
      ],
    })
  })

  it("should show a person's own rename in the stream's conversations panel while it saves", async () => {
    let answer: (value: unknown) => void = () => {}
    const updateConversation = vi.fn(() => new Promise((resolve) => (answer = resolve)))
    const { result, panelTitle, byIdTitle } = renameInPanel(updateConversation)

    act(() => result.current.mutate({ conversationId: "conv_1", topicSummary: "New title" }))
    await waitFor(() => expect(panelTitle()).toBe("New title"))
    const saving = { panel: panelTitle(), byId: byIdTitle() }
    await act(async () =>
      answer({ conversation: { id: "conv_1", topicSummary: "New title", topicSummaryRevision: 3 } })
    )

    expect({ saving, saved: { panel: panelTitle(), byId: byIdTitle() } }).toEqual({
      saving: { panel: "New title", byId: "New title" },
      saved: { panel: "New title", byId: "New title" },
    })
  })

  it("should put the old title and revision back in the panel when the rename fails", async () => {
    let fail: (error: unknown) => void = () => {}
    const updateConversation = vi.fn(() => new Promise((_resolve, reject) => (fail = reject)))
    const { result, panelTitle, byIdTitle } = renameInPanel(updateConversation)

    act(() => result.current.mutate({ conversationId: "conv_1", topicSummary: "New title" }))
    await waitFor(() => expect(panelTitle()).toBe("New title"))
    await act(async () => fail(new ApiError(500, "ERR", "failed")))

    await waitFor(() =>
      expect({ panel: panelTitle(), byId: byIdTitle() }).toEqual({ panel: "Old title", byId: "Old title" })
    )
  })

  it("should show a renamed topic on the by-id boardPost cache from the response when no conversation:updated arrives", async () => {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      updateConversation: vi
        .fn()
        .mockResolvedValue({ conversation: { id: "conv_1", topicSummary: "renamed", topicSummaryRevision: 2 } }),
    } as unknown as contextsModule.ConversationService)
    vi.spyOn(boardStoreModule, "mergeBoardConversation").mockResolvedValue(true)
    const { queryClient, wrapper } = createWrapper()
    const boardPostKey = conversationKeys.boardPost(WORKSPACE_ID, "conv_1")
    queryClient.setQueryData(boardPostKey, {
      conversation: { id: "conv_1", topicSummary: "old", topicSummaryRevision: 1 },
      recentMessages: [],
    })

    const { result } = renderHook(() => useUpdateConversation(WORKSPACE_ID), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ conversationId: "conv_1", topicSummary: "renamed" })
    })

    expect(queryClient.getQueryData(boardPostKey)).toEqual({
      conversation: { id: "conv_1", topicSummary: "renamed", topicSummaryRevision: 2 },
      recentMessages: [],
    })
  })
})
