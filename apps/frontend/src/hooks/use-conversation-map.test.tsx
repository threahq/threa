import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import type { Socket } from "socket.io-client"
import type { ConversationMapConversation, ConversationWithStaleness, StreamConversationMap } from "@threahq/types"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import { useConversationMap } from "./use-conversation-map"
import { conversationKeys, useUpdateConversation } from "./use-conversations"
import { ApiError } from "@/api/client"
import { deviceTimezone } from "@/lib/dates"
import { answeredInAnEarlierSession, forgetStoredQueryAnswers } from "@/test/stored-query-answers"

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

function mapRow(id: string, overrides: Partial<ConversationMapConversation> = {}): ConversationMapConversation {
  return {
    id,
    streamId: STREAM_ID,
    topicSummary: `Topic ${id}`,
    topicSummaryRevision: 1,
    status: "active",
    createdAt: "2026-12-01T10:00:00.000Z",
    lastActivityAt: "2026-12-01T10:00:00.000Z",
    messageCount: 1,
    ...overrides,
  }
}

function streamMap(conversations: ConversationMapConversation[]): StreamConversationMap {
  return {
    conversations,
    days: conversations.map((c) => ({
      day: "2026-12-01",
      conversationId: c.id,
      count: c.messageCount,
      firstMessageId: `msg_${c.id}`,
    })),
  }
}

function renderMap(getStreamMap: ReturnType<typeof vi.fn>) {
  vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
    getStreamMap,
  } as unknown as contextsModule.ConversationService)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return renderHook(() => useConversationMap(WORKSPACE_ID, STREAM_ID), { wrapper })
}

describe("useConversationMap", () => {
  let emit: (event: string, payload: unknown) => void

  beforeEach(async () => {
    vi.restoreAllMocks()
    await forgetStoredQueryAnswers()
    const testSocket = createTestSocket()
    emit = testSocket.emit
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(testSocket.socket)
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockReturnValue(0)
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(null)
  })

  it("asks for the viewer's local days", async () => {
    const getStreamMap = vi.fn().mockResolvedValue(streamMap([]))
    renderMap(getStreamMap)
    await waitFor(() => expect(getStreamMap).toHaveBeenCalledWith(WORKSPACE_ID, STREAM_ID, deviceTimezone()))
  })

  it("should reload the map for a retitle and show the title the map serves, never the event's", async () => {
    const getStreamMap = vi
      .fn()
      .mockResolvedValueOnce(streamMap([mapRow("conv_1", { topicSummary: "Scratchpad name" })]))
      .mockResolvedValue(streamMap([mapRow("conv_1", { topicSummary: "Scratchpad name", topicSummaryRevision: 2 })]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(1))

    act(() => {
      emit("conversation:updated", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversationId: "conv_1",
        conversation: {
          ...mapRow("conv_1", { topicSummary: "Stored summary", topicSummaryRevision: 2, status: "resolved" }),
          messageIds: ["msg_conv_1"],
        } as unknown as ConversationWithStaleness,
      })
    })
    await waitFor(() => expect(result.current.map?.conversations[0]?.status).toBe("resolved"))
    const beforeReload = result.current.map?.conversations[0]

    await waitFor(() => expect(getStreamMap).toHaveBeenCalledTimes(2), { timeout: 3000 })
    await waitFor(() =>
      expect({ beforeReload, after: result.current.map?.conversations }).toEqual({
        beforeReload: mapRow("conv_1", { topicSummary: "Scratchpad name", status: "resolved" }),
        after: [mapRow("conv_1", { topicSummary: "Scratchpad name", topicSummaryRevision: 2 })],
      })
    )
  })

  it("should not reload the map for updates that leave a conversation's members alone", async () => {
    const getStreamMap = vi.fn().mockResolvedValue(streamMap([mapRow("conv_1", { messageCount: 1 })]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(1))
    const update = (status: string) =>
      act(() => {
        emit("conversation:updated", {
          workspaceId: WORKSPACE_ID,
          streamId: STREAM_ID,
          conversationId: "conv_1",
          conversation: {
            ...mapRow("conv_1", { status: status as ConversationMapConversation["status"] }),
            messageIds: ["msg_conv_1", "msg_moved_to_thread"],
          } as unknown as ConversationWithStaleness,
        })
      })

    update("resolved")
    await waitFor(() => expect(getStreamMap).toHaveBeenCalledTimes(2), { timeout: 3000 })
    update("active")
    update("resolved")
    await new Promise((resolve) => setTimeout(resolve, 1_200))

    expect({ loads: getStreamMap.mock.calls.length, status: result.current.map?.conversations[0]?.status }).toEqual({
      loads: 2,
      status: "resolved",
    })
  })

  it("keeps the served title when an update carries no newer title", async () => {
    const getStreamMap = vi.fn().mockResolvedValue(streamMap([mapRow("conv_1", { topicSummary: "Scratchpad name" })]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(1))

    act(() => {
      emit("conversation:updated", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversationId: "conv_1",
        conversation: {
          ...mapRow("conv_1", { topicSummary: null, status: "resolved" }),
          messageIds: ["msg_conv_1"],
        } as unknown as ConversationWithStaleness,
      })
    })

    await waitFor(() =>
      expect(result.current.map?.conversations).toEqual([
        mapRow("conv_1", { topicSummary: "Scratchpad name", status: "resolved" }),
      ])
    )
  })

  it("loads a created conversation with its days", async () => {
    const getStreamMap = vi
      .fn()
      .mockResolvedValueOnce(streamMap([mapRow("conv_1")]))
      .mockResolvedValueOnce(streamMap([mapRow("conv_1"), mapRow("conv_2")]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(1))

    act(() => {
      emit("conversation:created", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversation: { id: "conv_2" } as ConversationWithStaleness,
      })
    })

    await waitFor(() => expect(result.current.map).toEqual(streamMap([mapRow("conv_1"), mapRow("conv_2")])), {
      timeout: 3000,
    })
  })

  it("reloads the day counts once for a burst of assignments and reassignments", async () => {
    const getStreamMap = vi
      .fn()
      .mockResolvedValueOnce(streamMap([mapRow("conv_1"), mapRow("conv_2")]))
      .mockResolvedValue(streamMap([mapRow("conv_1", { messageCount: 3 }), mapRow("conv_2", { messageCount: 0 })]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(2))

    act(() => {
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_new",
        conversationId: "conv_1",
        isPrimary: true,
        reason: "declared",
      })
      emit("conversation:message_reassigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_conv_2",
        fromConversationId: "conv_2",
        toConversationId: "conv_1",
        reason: "user",
      })
    })

    await waitFor(() => expect(result.current.map?.conversations.map((c) => c.messageCount)).toEqual([3, 0]), {
      timeout: 3000,
    })
    expect(getStreamMap).toHaveBeenCalledTimes(2)
  })

  it("reloads while assignments keep arriving, not only once they stop", async () => {
    const getStreamMap = vi.fn().mockResolvedValue(streamMap([mapRow("conv_1")]))
    const { result } = renderMap(getStreamMap)
    await waitFor(() => expect(result.current.map?.conversations).toHaveLength(1))
    const assign = () =>
      emit("conversation:message_assigned", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        messageId: "msg_new",
        conversationId: "conv_1",
        isPrimary: true,
        reason: "declared",
      })

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      for (let i = 0; i < 3; i++) {
        act(assign)
        await act(async () => vi.advanceTimersByTime(500))
      }
    } finally {
      vi.useRealTimers()
    }

    expect(getStreamMap).toHaveBeenCalledTimes(2)
  })

  it("should show the title another person saved when a rename at the same revision fails", async () => {
    const getStreamMap = vi
      .fn()
      .mockResolvedValueOnce(streamMap([mapRow("conv_1", { topicSummary: "Old title", topicSummaryRevision: 2 })]))
      .mockResolvedValue(streamMap([mapRow("conv_1", { topicSummary: "Their title", topicSummaryRevision: 3 })]))
    let fail: (error: unknown) => void = () => {}
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      getStreamMap,
      updateConversation: vi.fn(() => new Promise((_resolve, reject) => (fail = reject))),
    } as unknown as contextsModule.ConversationService)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children)
    const { result } = renderHook(
      () => ({ map: useConversationMap(WORKSPACE_ID, STREAM_ID), rename: useUpdateConversation(WORKSPACE_ID) }),
      { wrapper }
    )
    const title = () => result.current.map.map?.conversations[0]?.topicSummary
    await waitFor(() => expect(title()).toBe("Old title"))

    act(() => result.current.rename.mutate({ conversationId: "conv_1", topicSummary: "My title" }))
    await waitFor(() => expect(title()).toBe("My title"))
    act(() => {
      emit("conversation:updated", {
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        conversationId: "conv_1",
        conversation: {
          ...mapRow("conv_1", { topicSummary: "Their title", topicSummaryRevision: 3 }),
          messageIds: ["msg_conv_1"],
        } as unknown as ConversationWithStaleness,
      })
    })
    await act(async () => fail(new ApiError(409, "CONFLICT", "conflict")))

    await waitFor(() => expect(title()).toBe("Their title"), { timeout: 3000 })
  })

  it("shows the stored map while the request is still out", async () => {
    const stored = streamMap([mapRow("conv_stored")])
    await answeredInAnEarlierSession([[conversationKeys.streamMap(WORKSPACE_ID, STREAM_ID, deviceTimezone()), stored]])

    const { result } = renderMap(vi.fn().mockReturnValue(new Promise(() => {})))

    expect(result.current.mapPending).toBe(true)
    await waitFor(() => expect(result.current.map).toEqual(stored))
  })
})
