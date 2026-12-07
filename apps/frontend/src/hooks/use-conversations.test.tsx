import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import type { Socket } from "socket.io-client"
import { StreamTypes, type ConversationWithStaleness, type StreamConversation } from "@threahq/types"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import * as draftScratchpadsModule from "./use-draft-scratchpads"
import * as queueDraftModule from "./use-queue-draft-message"
import * as boardStoreModule from "@/stores/board-store"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { SocketEventGate } from "@/sync/socket-event-gate"
import {
  useConversations,
  useCreateBoardPost,
  useReplyToBoardPost,
  useSettleConversationMessage,
  useReassignMessagesToConversation,
  usePersistStreamConversations,
  conversationKeys,
} from "./use-conversations"
import { db } from "@/db"
import { planBoardReply } from "@/lib/board/reply-plan"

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

  it("receives catch-up entries dispatched through the engine's event gate", async () => {
    const { socket } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)

    const gate = new SocketEventGate(WORKSPACE_ID)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue({
      getLiveEventSource: () => gate,
    } as unknown as syncEngineModule.SyncEngine)

    const { queryClient, wrapper } = createWrapper()
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual([]))

    // Catch-up replay path: the engine pages the sync log and hands each
    // entry to gate.dispatch — never to the raw socket.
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

  it("falls back to raw socket registration without a sync engine", async () => {
    const { socket, emit } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)

    const { queryClient, wrapper } = createWrapper()
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual([]))

    act(() => {
      emit("conversation:created", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversation: makeConversation("conv_1"),
      })
    })

    expect(queryClient.getQueryData(listKey())).toEqual([{ ...makeConversation("conv_1"), settlingMessageIds: [] }])
  })

  it("still invalidates the list on socket reconnect without a sync engine", async () => {
    const { socket } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)

    const { queryClient, wrapper } = createWrapper()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    reconnectCount = 1
    renderHook(() => useConversations(WORKSPACE_ID, STREAM_ID), { wrapper })

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: listKey() }))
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

    // The replay path the deleted healing is traded for: a gate-dispatched
    // catch-up entry still lands in the list cache.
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
    // Appends to the matching conversation's primary membership; others untouched.
    expect(afterAssign.find((c) => c.id === "conv_1")!.messageIds).toEqual(["msg_1", "msg_2"])
    expect(afterAssign.find((c) => c.id === "conv_2")!.messageIds).toEqual(["msg_x"])
    expect(invalidate).toHaveBeenCalledWith({ queryKey: conversationKeys.messages(WORKSPACE_ID, "conv_1") })

    // Idempotent: re-emitting the same assignment adds no duplicate.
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

    // An update that omits the set leaves it alone; one that carries it replaces it.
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

  it("routes a non-primary assignment to secondaryMessageIds", async () => {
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
    queryClient.setQueryData(listKey(), [conv])

    act(() => {
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_thread",
        conversationId: "conv_1",
        isPrimary: false,
        reason: "thread-reply",
      })
    })

    const updated = queryClient.getQueryData<ConversationWithStaleness[]>(listKey())![0]
    expect(updated.secondaryMessageIds).toEqual(["msg_thread"])
    expect(updated.messageIds).toEqual(["msg_1"])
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

  it("should stay pending with nothing cached until the request answers", async () => {
    let answer!: (list: StreamConversation[]) => void
    serveList(() => new Promise((resolve) => (answer = resolve)))
    const localRead = vi.spyOn(db.streamConversations, "get")
    const { firstPaint } = renderStreamList()

    await waitFor(() => expect(localRead).toHaveBeenCalled())
    await act(async () => {
      await localRead.mock.results[0]!.value
    })
    expect(firstPaint()).toEqual({ listPending: true, conversations: [] })

    await act(async () => answer(fetchedList))
    await waitFor(() => expect(firstPaint()).toEqual({ listPending: false, conversations: fetchedList }))
  })

  it("should stop waiting when the request fails with nothing cached", async () => {
    serveList(() => Promise.reject(new Error("network down")))
    const { firstPaint } = renderStreamList()

    await waitFor(() => expect(firstPaint()).toEqual({ listPending: false, conversations: [] }))
  })

  it("should keep grouping by the cached list when the request fails", async () => {
    await cacheList(cachedList)
    let fail!: (error: Error) => void
    serveList(() => new Promise((_, reject) => (fail = reject)))
    const { queryClient, firstPaint } = renderStreamList()
    await waitFor(() => expect(firstPaint()).toEqual({ listPending: false, conversations: cachedList }))

    await act(async () => fail(new Error("network down")))
    await waitFor(() => expect(queryClient.getQueryState(listKey())?.status).toBe("error"))
    expect(firstPaint()).toEqual({ listPending: false, conversations: cachedList })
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

  it("should show a reassignment on the cached list while the request is still out", async () => {
    await cacheList(cachedList)
    const moved = [
      { id: "conv_cached", messageIds: ["msg_1"] },
      { id: "conv_new", messageIds: ["msg_2"] },
    ] as unknown as StreamConversation[]
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      listByStream: () => new Promise(() => {}),
      reassignMessages: vi.fn().mockResolvedValue({ conversation: moved[1], sourceConversations: [moved[0]] }),
    } as unknown as contextsModule.ConversationService)
    const stored = vi.spyOn(db.streamConversations, "put")
    const { wrapper } = createWrapper()
    const { result } = renderHook(
      () => {
        usePersistStreamConversations()
        return {
          list: useConversations(WORKSPACE_ID, STREAM_ID),
          reassign: useReassignMessagesToConversation(WORKSPACE_ID, STREAM_ID),
        }
      },
      { wrapper }
    )

    await waitFor(() => expect(result.current.list.conversations).toEqual(cachedList))
    // What came from the store is not written back to it.
    expect(stored).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.reassign.mutateAsync({ messageIds: ["msg_2"], targetConversationId: null })
    })

    await waitFor(() => expect(result.current.list.conversations).toEqual(moved))
    await waitFor(async () =>
      expect((await db.streamConversations.get([WORKSPACE_ID, STREAM_ID]))?.conversations).toEqual(moved)
    )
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

  it("should ask for the list again when a conversation is created after the request failed", async () => {
    const listByStream = vi.fn().mockRejectedValueOnce(new Error("network down")).mockResolvedValue(fetchedList)
    serveList(listByStream)
    const { socket, emit } = createTestSocket()
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(socket)
    const { queryClient, firstPaint } = renderStreamList()
    await waitFor(() => expect(queryClient.getQueryState(listKey())?.status).toBe("error"))

    act(() => {
      emit("conversation:created", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversation: makeConversation("conv_a"),
      })
    })

    await waitFor(() => expect(firstPaint()).toEqual({ listPending: false, conversations: fetchedList }))
  })

  it("should persist the stream's whole list when the request answers, and each later cache write", async () => {
    serveList(() => Promise.resolve(fetchedList))
    const { queryClient } = renderStreamList()
    const stored = async () => (await db.streamConversations.get([WORKSPACE_ID, STREAM_ID]))?.conversations

    await waitFor(async () => expect(await stored()).toEqual(fetchedList))

    act(() => {
      queryClient.setQueryData(listKey(), cachedList)
    })
    await waitFor(async () => expect(await stored()).toEqual(cachedList))
  })

  it("should not write the store again when a cache write changes nothing", async () => {
    serveList(() => Promise.resolve(fetchedList))
    const stored = vi.spyOn(db.streamConversations, "put")
    const { queryClient } = renderStreamList()
    await waitFor(() => expect(stored).toHaveBeenCalledTimes(1))

    act(() => {
      queryClient.setQueryData(listKey(), (old: StreamConversation[] | undefined) => old)
    })
    expect(stored).toHaveBeenCalledTimes(1)
  })

  it("should keep the request's answer fresh when the store read finishes after it", async () => {
    await cacheList(cachedList)
    let finishRead!: () => void
    const read = new Promise<void>((resolve) => (finishRead = resolve))
    const realGet = db.streamConversations.get.bind(db.streamConversations)
    vi.spyOn(db.streamConversations, "get").mockImplementation(((key: [string, string]) =>
      read.then(() => realGet(key))) as typeof db.streamConversations.get)
    serveList(() => Promise.resolve(fetchedList))
    const { queryClient, firstPaint } = renderStreamList()
    await waitFor(() => expect(queryClient.getQueryData(listKey())).toEqual(fetchedList))
    const answeredAt = queryClient.getQueryState(listKey())!.dataUpdatedAt

    await act(async () => finishRead())
    await waitFor(() => expect(firstPaint().listPending).toBe(false))
    expect({
      conversations: firstPaint().conversations,
      dataUpdatedAt: queryClient.getQueryState(listKey())!.dataUpdatedAt,
    }).toEqual({ conversations: fetchedList, dataUpdatedAt: answeredAt })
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

describe("useCreateBoardPost", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  function mockBoardDeps(createResult: unknown = {}) {
    const create = vi.fn().mockResolvedValue(createResult)
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      create,
    } as unknown as contextsModule.MessageService)
    const createScratchpad = vi.fn().mockResolvedValue("draft_1")
    vi.spyOn(draftScratchpadsModule, "useDraftScratchpads").mockReturnValue({
      createScratchpad,
    } as unknown as ReturnType<typeof draftScratchpadsModule.useDraftScratchpads>)
    const queueDraftMessage = vi.fn().mockResolvedValue({ clientId: "temp_scratch" })
    vi.spyOn(queueDraftModule, "useQueueDraftMessage").mockReturnValue({
      queueDraftMessage,
      currentUserId: "user_1",
    } as unknown as ReturnType<typeof queueDraftModule.useQueueDraftMessage>)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([])
    const putOptimistic = vi.spyOn(boardStoreModule, "putOptimisticBoardPost").mockResolvedValue(undefined)
    return { create, createScratchpad, queueDraftMessage, putOptimistic }
  }

  it("posts to an existing stream as a new-conversation message with an idempotency key (no scratchpad created)", async () => {
    const { create, createScratchpad, queueDraftMessage, putOptimistic } = mockBoardDeps()

    const { queryClient, wrapper } = createWrapper()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")
    const { result } = renderHook(() => useCreateBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        target: { type: "stream", streamId: STREAM_ID },
        contentJson: { type: "doc", content: [] },
      })
    })

    expect(createScratchpad).not.toHaveBeenCalled()
    expect(queueDraftMessage).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledWith(
      WORKSPACE_ID,
      STREAM_ID,
      expect.objectContaining({
        streamId: STREAM_ID,
        contentJson: { type: "doc", content: [] },
        conversation: { intent: "new" },
        clientMessageId: expect.any(String),
      })
    )
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: [...conversationKeys.all, "workspaceList", WORKSPACE_ID],
    })
    // No conversation id on the response (nothing to key an optimistic card by).
    expect(putOptimistic).not.toHaveBeenCalled()
  })

  it("slots an optimistic card keyed by the conversation id the send returns", async () => {
    const { putOptimistic } = mockBoardDeps({
      message: {
        id: "msg_1",
        createdAt: "2026-06-22T12:00:00.000Z",
        // Server-resolved markdown (mentions → ids, INV-64), not the client input.
        contentMarkdown: "hey [@ana](user:usr_ana)",
      },
      conversationId: "conv_new",
    })
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
      { id: STREAM_ID, type: "channel", rootStreamId: null },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>)

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useCreateBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        target: { type: "stream", streamId: STREAM_ID },
        contentJson: { type: "doc", content: [] },
      })
    })

    expect(putOptimistic).toHaveBeenCalledWith(
      WORKSPACE_ID,
      expect.objectContaining({
        conversationId: "conv_new",
        messageId: "msg_1",
        streamId: STREAM_ID,
        authorId: "user_1",
        rootStreamId: STREAM_ID,
        rootStreamType: "channel",
        createdAt: "2026-06-22T12:00:00.000Z",
        contentMarkdown: "hey [@ana](user:usr_ana)",
      })
    )
  })

  it("does not fail the send when the optimistic cache write throws (message already committed server-side)", async () => {
    const { putOptimistic } = mockBoardDeps({
      message: { id: "msg_1", createdAt: "2026-06-22T12:00:00.000Z" },
      conversationId: "conv_new",
    })
    putOptimistic.mockRejectedValue(new Error("IDB quota exceeded"))
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
      { id: STREAM_ID, type: "channel", rootStreamId: null },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>)

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useCreateBoardPost(WORKSPACE_ID), { wrapper })

    // The mutation resolves (with the new conversation id, for the board's flash)
    // despite the cache-write failure — no false send error that would prompt a
    // duplicate resend.
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          target: { type: "stream", streamId: STREAM_ID },
          contentJson: { type: "doc", content: [] },
        })
      ).resolves.toBe("conv_new")
    })
    expect(putOptimistic).toHaveBeenCalled()
  })

  it("creates a draft scratchpad, declares a client-minted conversation id, and slots the card at composer-clear", async () => {
    const { create, createScratchpad, queueDraftMessage, putOptimistic } = mockBoardDeps()

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useCreateBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        target: { type: "newScratchpad", companionMode: "on" },
        contentJson: { type: "doc", content: [] },
      })
    })

    expect(create).not.toHaveBeenCalled()
    expect(createScratchpad).toHaveBeenCalledWith("on")
    // The directive carries a client-minted `conv_` id so the send honors it and
    // the card can reconcile by the same id.
    const directive = queueDraftMessage.mock.calls[0][1].conversation
    expect(directive.intent).toBe("new")
    expect(directive.conversationId).toMatch(/^conv_/)
    expect(queueDraftMessage).toHaveBeenCalledWith(
      { contentJson: { type: "doc", content: [] }, attachmentIds: undefined },
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        streamId: "draft_1",
        draftId: "draft_1",
        streamCreation: { type: StreamTypes.SCRATCHPAD, companionMode: "on" },
      })
    )

    // The card is seeded at composer-clear — keyed by the SAME minted id, a stub
    // under the draft stream id (messageId = the optimistic clientId), so it lands
    // before the promote+send round-trips complete.
    expect(putOptimistic).toHaveBeenCalledWith(
      WORKSPACE_ID,
      expect.objectContaining({
        conversationId: directive.conversationId,
        messageId: "temp_scratch",
        streamId: "draft_1",
        authorId: "user_1",
        rootStreamId: "draft_1",
        rootStreamType: StreamTypes.SCRATCHPAD,
      })
    )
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

  it("replies into a thread conversation's own stream, even when it holds a single message", () => {
    expect(planBoardReply({ hostStreamType: StreamTypes.THREAD, messageCount: 1, openingMessageId: "m1" })).toEqual({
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

  it("stays flat when a lone root has been deleted (no anchor to thread off)", () => {
    expect(planBoardReply({ hostStreamType: StreamTypes.CHANNEL, messageCount: 1, openingMessageId: null })).toEqual({
      kind: "intoConversation",
    })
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

    // The reply rides the durable queue with THREAD stream-creation (keyed on the
    // draft panel id) AND the threadFromMessage directive, which attaches the reply
    // to the same source conversation `conv_1` (one conversation, no card swap).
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

  it("converts a lone DM post into a thread the same way a channel does", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        conversation: { id: "conv_dm", streamId: "dm_1" },
        openingMessageId: "msg_open",
        hostStreamType: StreamTypes.DM,
        messageCount: 1,
        contentJson: DOC,
      })
    })

    expect(queueDraftMessage).toHaveBeenCalledWith(
      expect.objectContaining({ contentJson: DOC }),
      expect.objectContaining({
        streamId: "draft:dm_1:msg_open",
        streamCreation: { type: StreamTypes.THREAD, parentStreamId: "dm_1", parentAnchorId: "msg_open" },
        conversation: { intent: "threadFromMessage", sourceConversationId: "conv_dm" },
      })
    )
  })

  it("keeps a multi-message channel reply flat, attached to the conversation via the existing directive", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    let res: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined
    await act(async () => {
      res = await result.current.mutateAsync({
        conversation: { id: "conv_1", streamId: "chan_1" },
        openingMessageId: "msg_open",
        hostStreamType: StreamTypes.CHANNEL,
        messageCount: 3,
        contentJson: DOC,
      })
    })

    expect(queueDraftMessage).toHaveBeenCalledWith(
      expect.objectContaining({ contentJson: DOC }),
      expect.objectContaining({
        streamId: "chan_1",
        conversation: { intent: "existing", conversationId: "conv_1" },
      })
    )
    // No stream creation — it attaches to the existing conversation in place.
    expect(queueDraftMessage.mock.calls[0][1]).not.toHaveProperty("streamCreation")
    // intoConversation → the card shows it in place.
    expect(res?.plan).toEqual({ kind: "intoConversation" })
  })

  it("replies straight into a thread card's own stream via the existing directive", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    await act(async () => {
      await result.current.mutateAsync({
        conversation: { id: "conv_thread", streamId: "thread_x" },
        openingMessageId: "msg_open",
        hostStreamType: StreamTypes.THREAD,
        messageCount: 2,
        contentJson: DOC,
      })
    })

    expect(queueDraftMessage).toHaveBeenCalledWith(
      expect.objectContaining({ contentJson: DOC }),
      expect.objectContaining({
        streamId: "thread_x",
        conversation: { intent: "existing", conversationId: "conv_thread" },
      })
    )
  })

  it("targets the conversation's most-recently-active stream, not its anchor (recency-biased)", async () => {
    const { queueDraftMessage } = mockReplyDeps()
    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useReplyToBoardPost(WORKSPACE_ID), { wrapper })

    // A channel-anchored conversation that has moved into a thread: the
    // continuation must follow it into the thread, not re-interleave the channel.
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

  it("leaves an uncached by-id post uncached rather than seeding a partial row", async () => {
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      settleMessage: vi.fn().mockResolvedValue({
        conversation: makeConversation("conv_1"),
        previousConversation: null,
        settlingMessageIds: [],
      }),
    } as unknown as contextsModule.ConversationService)
    vi.spyOn(boardStoreModule, "mergeBoardConversation").mockResolvedValue(true)

    const { queryClient, wrapper } = createWrapper()
    const { result } = renderHook(() => useSettleConversationMessage(WORKSPACE_ID, STREAM_ID), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ messageId: "m_1", conversationId: "conv_1" })
    })

    expect(queryClient.getQueryData(conversationKeys.boardPost(WORKSPACE_ID, "conv_1"))).toBeUndefined()
  })
})
