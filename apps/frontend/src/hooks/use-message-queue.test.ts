import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { useMessageQueue as useMessageQueueHook } from "./use-message-queue"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import * as dbModule from "@/db"
import * as prosemirrorModule from "@threahq/prosemirror"
import * as draftPromotionsModule from "@/lib/draft-promotions"
import * as streamSyncModule from "@/sync/stream-sync"
import * as draftStoreModule from "@/stores/draft-store"
import * as diagnosticsModule from "@/lib/connectivity-diagnostics/facade"
import * as useDraftMessageModule from "./use-draft-message"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ScratchpadAgentErrorCodes, StreamConnectionErrorCodes } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api/client"
import { retireAccountWork } from "@/sync/account-fence"
import { createElement, type ReactNode } from "react"

const useMessageQueue = (workspaceId = "ws_1") => useMessageQueueHook(workspaceId)

const mockCreate = vi.fn()
const mockMarkPending = vi.fn()
const mockMarkFailed = vi.fn()
const mockMarkSent = vi.fn()
const mockRegisterQueueNotify = vi.fn()
let mockIsConnected = true

const mockStreamCreate = vi.fn()

const mockSubscribeStream = vi.fn()
const mockKickOperationQueue = vi.fn()

interface MockNode {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  content?: MockNode[]
}

interface MockPendingMessage {
  clientId: string
  workspaceId: string
  streamId: string
  content: string
  contentFormat: string
  contentJson?: MockNode
  attachmentIds?: string[]
  enqueue?: true
  steer?: true
  status?: "editing" | "blocked-privacy"
  terminalFailure?: boolean
  createdAt: number
  retryCount: number
  retryAfter?: number
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
}

let mockPendingMessages: MockPendingMessage[] = []
const mockDelete = vi.fn().mockImplementation((id: string) => {
  mockPendingMessages = mockPendingMessages.filter((m) => m.clientId !== id)
  return Promise.resolve()
})
const mockUpdate = vi.fn().mockResolvedValue(1)

const mockEventsDelete = vi.fn().mockResolvedValue(undefined)
const mockEventsUpdate = vi.fn().mockResolvedValue(1)
const mockSetQueryData = vi.fn()

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.spyOn(client, "setQueryData").mockImplementation(((...args: unknown[]) =>
    mockSetQueryData(...args)) as unknown as typeof client.setQueryData)
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children)
  }
}

describe("useMessageQueue", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockCreate.mockReset()
    mockMarkPending.mockReset()
    mockMarkFailed.mockReset()
    mockMarkSent.mockReset()
    mockRegisterQueueNotify.mockReset()
    mockStreamCreate.mockReset()
    mockSubscribeStream.mockReset()
    mockKickOperationQueue.mockReset()
    mockDelete.mockClear()
    mockUpdate.mockClear()
    mockUpdate.mockResolvedValue(1)
    mockEventsDelete.mockClear()
    mockEventsDelete.mockResolvedValue(undefined)
    mockEventsUpdate.mockClear()
    mockEventsUpdate.mockResolvedValue(1)
    mockSetQueryData.mockReset()

    mockPendingMessages = []
    mockIsConnected = true
    mockCreate.mockResolvedValue({ id: "msg_1" })

    vi.spyOn(contextsModule, "useSocketConnected").mockImplementation(() => mockIsConnected)
    vi.spyOn(contextsModule, "useMessageService").mockReturnValue({
      create: mockCreate,
    } as unknown as ReturnType<typeof contextsModule.useMessageService>)
    vi.spyOn(contextsModule, "useStreamService").mockReturnValue({
      create: mockStreamCreate,
    } as unknown as ReturnType<typeof contextsModule.useStreamService>)
    vi.spyOn(contextsModule, "usePendingMessages").mockReturnValue({
      markPending: mockMarkPending,
      markFailed: mockMarkFailed,
      markSent: mockMarkSent,
      registerQueueNotify: mockRegisterQueueNotify,
    } as unknown as ReturnType<typeof contextsModule.usePendingMessages>)

    vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
      subscribeStream: mockSubscribeStream,
      kickOperationQueue: mockKickOperationQueue,
    } as unknown as ReturnType<typeof syncEngineModule.useSyncEngine>)

    vi.spyOn(dbModule.db.pendingMessages, "orderBy").mockReturnValue({
      toArray: () => Promise.resolve([...mockPendingMessages]),
    } as unknown as ReturnType<typeof dbModule.db.pendingMessages.orderBy>)
    vi.spyOn(dbModule.db.pendingMessages, "get").mockImplementation(((id: string) =>
      Promise.resolve(
        mockPendingMessages.find((m) => m.clientId === id)
      )) as unknown as typeof dbModule.db.pendingMessages.get)
    vi.spyOn(dbModule.db.pendingMessages, "delete").mockImplementation(((...args: unknown[]) =>
      mockDelete(...args)) as unknown as typeof dbModule.db.pendingMessages.delete)
    vi.spyOn(
      dbModule.db.pendingMessages as unknown as { update: (...args: unknown[]) => Promise<number> },
      "update"
    ).mockImplementation((...args: unknown[]) => mockUpdate(...args))

    vi.spyOn(dbModule.db.events, "get").mockResolvedValue(undefined as never)
    vi.spyOn(dbModule.db.events, "put").mockResolvedValue(undefined as never)
    vi.spyOn(dbModule.db.events, "delete").mockImplementation(((...args: unknown[]) =>
      mockEventsDelete(...args)) as unknown as typeof dbModule.db.events.delete)
    vi.spyOn(dbModule.db.events, "update").mockImplementation(((...args: unknown[]) =>
      mockEventsUpdate(...args)) as unknown as typeof dbModule.db.events.update)

    vi.spyOn(dbModule.db.streams, "put").mockResolvedValue(undefined as never)
    vi.spyOn(dbModule.db.streams, "delete").mockResolvedValue(undefined as never)
    vi.spyOn(dbModule.db.draftScratchpads, "delete").mockResolvedValue(undefined as never)

    vi.spyOn(dbModule.db, "transaction").mockImplementation(((...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<void>
      return fn()
    }) as unknown as typeof dbModule.db.transaction)

    vi.spyOn(dbModule, "sequenceToNum").mockImplementation((seq: string) => Number(seq))

    vi.spyOn(prosemirrorModule, "parseMarkdown").mockImplementation(
      (md: string) =>
        ({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: md }] }],
        }) as unknown as ReturnType<typeof prosemirrorModule.parseMarkdown>
    )

    vi.spyOn(draftPromotionsModule, "emitDraftPromoted").mockImplementation(() => {})
    vi.spyOn(streamSyncModule, "setParentThreadId").mockResolvedValue(undefined as never)
    vi.spyOn(draftStoreModule, "deleteDraftScratchpadFromCache").mockImplementation(() => {})
    vi.spyOn(useDraftMessageModule, "rescopeScopeDrafts").mockResolvedValue(undefined)
  })

  it("should not emit an old queue completion after the workspace changes", async () => {
    let finishSend!: (value: { id: string }) => void
    mockCreate.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSend = resolve
        })
    )
    mockPendingMessages = [
      {
        clientId: "temp_workspace_switch",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Hello",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
      },
    ]
    const record = vi.spyOn(diagnosticsModule, "recordConnectivityEvent").mockImplementation(() => {})
    const { rerender } = renderHook(({ workspaceId }) => useMessageQueue(workspaceId), {
      initialProps: { workspaceId: "ws_1" },
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(finishSend).toBeTypeOf("function"))
    const notify = mockRegisterQueueNotify.mock.calls.at(-1)![0]

    act(() => notify())
    await waitFor(() => expect(record).toHaveBeenCalledWith("message_queue_blocked", { blockedBy: "in_flight" }))
    mockIsConnected = false
    rerender({ workspaceId: "ws_2" })
    finishSend({ id: "msg_1" })
    await act(async () => {
      await Promise.resolve()
    })

    expect(record.mock.calls).toEqual([["message_queue_blocked", { blockedBy: "in_flight" }]])
  })

  describe("while another tab holds the outbox lock", () => {
    function holdOutboxInAnotherTab(): () => void {
      let held = true
      const waiters: Array<() => void> = []
      const free = () => {
        held = false
        waiters.shift()?.()
      }
      const request = async (name: string, options: unknown, callback?: unknown) => {
        const ifAvailable = typeof options === "object" && (options as { ifAvailable?: boolean }).ifAvailable
        const grant = (callback ?? options) as (lock: { name: string } | null) => Promise<unknown>
        if (held && ifAvailable) return grant(null)
        if (held) await new Promise<void>((resolve) => waiters.push(resolve))
        held = true
        try {
          return await grant({ name })
        } finally {
          free()
        }
      }
      Object.defineProperty(navigator, "locks", { value: { request }, configurable: true })
      onTestFinished(() => {
        delete (navigator as { locks?: unknown }).locks
      })
      return free
    }

    const queued = (clientId: string): MockPendingMessage => ({
      clientId,
      workspaceId: "ws_1",
      streamId: "stream_1",
      content: "Hello",
      contentFormat: "markdown",
      createdAt: 1000,
      retryCount: 0,
    })

    it("should send once the other tab lets go, since its last read may have missed this message", async () => {
      const release = holdOutboxInAnotherTab()
      mockPendingMessages = [queued("temp_waiting")]
      const record = vi.spyOn(diagnosticsModule, "recordConnectivityEvent").mockImplementation(() => {})
      renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
      await waitFor(() => expect(record).toHaveBeenCalledWith("message_queue_blocked", { blockedBy: "lock" }))
      const sentWhileHeld = mockCreate.mock.calls.length

      release()

      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
      const lockTransitions = record.mock.calls.filter(([, fields]) => fields?.blockedBy === "lock")
      expect({ sentWhileHeld, transitions: lockTransitions }).toEqual({
        sentWhileHeld: 0,
        transitions: [
          ["message_queue_blocked", { blockedBy: "lock" }],
          ["message_queue_unblocked", { blockedBy: "lock" }],
        ],
      })
    })
  })

  it("should process a pending message when connected", async () => {
    mockPendingMessages = [
      {
        clientId: "temp_abc",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Hello",
        contentFormat: "markdown",
        contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] },
        createdAt: 1000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockMarkPending).toHaveBeenCalledWith("temp_abc")
    expect(mockCreate).toHaveBeenCalledWith("ws_1", "stream_1", {
      streamId: "stream_1",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] },
      attachmentIds: undefined,
      clientMessageId: "temp_abc",
    })
    expect(mockDelete).toHaveBeenCalledWith("temp_abc")
    expect(mockMarkSent).toHaveBeenCalledWith("temp_abc")
    expect(mockEventsUpdate.mock.calls).toEqual([[["ws_1", "temp_abc"], { _sentAt: expect.any(Number) }]])
    expect(mockEventsDelete).not.toHaveBeenCalled()
  })

  it("hands the moved optimistic row to the UI before the draft rows are removed", async () => {
    const order: string[] = []
    mockStreamCreate.mockResolvedValue({ id: "stream_real_pad", workspaceId: "ws_1", type: "scratchpad" })
    vi.spyOn(dbModule.db.events, "get").mockResolvedValue({
      id: "temp_pad",
      workspaceId: "ws_1",
      streamId: "draft_pad",
      sequence: "1700",
      _sequenceNum: 1700,
      eventType: "message_created",
      payload: {},
      actorId: "user_1",
      actorType: "user",
      createdAt: "2026-01-01T00:00:00.000Z",
      _status: "pending",
      _cachedAt: 0,
    } as never)
    const emitted: unknown[] = []
    vi.spyOn(draftPromotionsModule, "emitDraftPromoted").mockImplementation((promotion) => {
      order.push("emit")
      emitted.push(promotion)
    })
    vi.spyOn(dbModule.db.draftScratchpads, "delete").mockImplementation((async () => {
      order.push("deleteDraft")
    }) as never)
    const deleteStream = vi.spyOn(dbModule.db.streams, "delete")
    mockDelete.mockImplementation((id: string) => {
      order.push("deleteQueueRow")
      mockPendingMessages = mockPendingMessages.filter((m) => m.clientId !== id)
      return Promise.resolve()
    })
    mockEventsUpdate.mockImplementation((_key: [string, string], changes: Record<string, unknown>) => {
      if ("_sentAt" in changes) order.push("markSentAt")
      return Promise.resolve(1)
    })
    mockPendingMessages = [
      {
        clientId: "temp_pad",
        workspaceId: "ws_1",
        streamId: "draft_pad",
        draftId: "draft_pad",
        content: "Hello",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
        streamCreation: { type: "scratchpad" },
      } as unknown as MockPendingMessage,
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockMarkSent).toHaveBeenCalledWith("temp_pad"))

    expect(emitted).toEqual([
      {
        draftId: "draft_pad",
        realStreamId: "stream_real_pad",
        workspaceId: "ws_1",
        events: [expect.objectContaining({ id: "temp_pad", streamId: "stream_real_pad", _sequenceNum: 1700 })],
        stream: { id: "stream_real_pad", type: "scratchpad", workspaceId: "ws_1" },
      },
    ])
    expect(order).toEqual(["emit", "deleteDraft", "markSentAt", "deleteQueueRow"])
    expect(deleteStream).toHaveBeenCalledWith(["ws_1", "draft_pad"])
    expect(mockStreamCreate.mock.calls).toEqual([["ws_1", expect.objectContaining({ draftId: "draft_pad" })]])
  })

  it("should not create a second stream when a promotion retries with promotedStreamId set", async () => {
    mockPendingMessages = [
      {
        clientId: "temp_retry",
        workspaceId: "ws_1",
        streamId: "draft:stream_parent:event_anchor",
        draftId: "draft:stream_parent:event_anchor",
        promotedStreamId: "stream_real_retry",
        content: "Reply",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 1,
        streamCreation: { type: "thread", parentStreamId: "stream_parent", parentAnchorId: "event_anchor" },
      } as unknown as MockPendingMessage,
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockMarkSent).toHaveBeenCalledWith("temp_retry"))

    expect({
      streamCreates: mockStreamCreate.mock.calls,
      sentTo: mockCreate.mock.calls.map((call) => call[1]),
    }).toEqual({ streamCreates: [], sentTo: ["stream_real_retry"] })
  })

  it("stops a promotion whose account switched away, keeping the created stream for the switch back", async () => {
    let settleCreate: (value: unknown) => void = () => {}
    mockStreamCreate.mockImplementation(
      () =>
        new Promise((resolve) => {
          settleCreate = resolve
        })
    )
    mockPendingMessages = [
      {
        clientId: "temp_promote_switch",
        workspaceId: "ws_1",
        streamId: "draft:stream_parent:event_anchor",
        draftId: "draft:stream_parent:event_anchor",
        content: "Reply",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
        streamCreation: {
          type: "thread",
          parentStreamId: "stream_parent",
          parentAnchorId: "event_anchor",
        },
      } as unknown as MockPendingMessage,
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockStreamCreate).toHaveBeenCalledTimes(1))

    await act(async () => {
      const retired = retireAccountWork(1000)
      settleCreate({
        id: "stream_real_switch",
        workspaceId: "ws_1",
        type: "thread",
        parentStreamId: "stream_parent",
        parentAnchorId: "event_anchor",
      })
      await retired
    })

    expect(mockUpdate.mock.calls).toEqual([["temp_promote_switch", { promotedStreamId: "stream_real_switch" }]])
    expect(mockPendingMessages).toEqual([
      expect.objectContaining({ clientId: "temp_promote_switch", streamCreation: expect.any(Object) }),
    ])

    expect(mockSetQueryData).not.toHaveBeenCalled()
    expect(mockSubscribeStream).not.toHaveBeenCalled()
    expect(draftPromotionsModule.emitDraftPromoted).not.toHaveBeenCalled()
    expect(streamSyncModule.setParentThreadId).not.toHaveBeenCalled()
    expect(useDraftMessageModule.rescopeScopeDrafts).not.toHaveBeenCalled()
    expect(draftStoreModule.deleteDraftScratchpadFromCache).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockMarkSent).not.toHaveBeenCalled()
    expect(mockMarkFailed).not.toHaveBeenCalled()
  })

  it("should mark message as failed and increment retryCount when API call fails", async () => {
    mockCreate.mockRejectedValue(new Error("Network error"))
    mockPendingMessages = [
      {
        clientId: "temp_fail",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Fail",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockUpdate).toHaveBeenCalledWith("temp_fail", {
      retryCount: 1,
      retryAfter: expect.any(Number),
    })
    expect(mockEventsUpdate).toHaveBeenCalledWith(["ws_1", "temp_fail"], { _status: "failed" })
    expect(mockMarkFailed).toHaveBeenCalledWith("temp_fail")
  })

  it("should address the optimistic event by the queued message's workspace when its send fails under another workspace's hook", async () => {
    mockCreate.mockRejectedValue(new Error("Network error"))
    mockPendingMessages = [
      {
        clientId: "temp_other_workspace",
        workspaceId: "ws_2",
        streamId: "stream_1",
        content: "Fail",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 1,
      },
    ]

    renderHook(() => useMessageQueue("ws_1"), { wrapper: createWrapper() })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockEventsUpdate.mock.calls).toEqual([
      [["ws_2", "temp_other_workspace"], { _status: "pending" }],
      [["ws_2", "temp_other_workspace"], { _status: "failed" }],
    ])
  })

  it("should schedule a retry without a toast when the shared channel's host is unreachable", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("t4")
    mockCreate.mockRejectedValue(
      new ApiError(503, StreamConnectionErrorCodes.HOST_UNREACHABLE, "The host's region didn't answer")
    )
    mockPendingMessages = [
      {
        clientId: "temp_host_down",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Hello host",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect({ toasts: errorToast.mock.calls, update: mockUpdate.mock.calls }).toEqual({
      toasts: [],
      update: [["temp_host_down", { retryCount: 1, retryAfter: expect.any(Number) }]],
    })
  })

  it("does not auto-retry a permanently failed send", async () => {
    mockPendingMessages = [
      {
        clientId: "temp_permanent",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Please handle this",
        contentFormat: "markdown",
        enqueue: true,
        terminalFailure: true,
        createdAt: 1000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockCreate).not.toHaveBeenCalled()
  })

  const queuedScratchpadDraft = (clientId: string): MockPendingMessage =>
    ({
      clientId,
      workspaceId: "ws_1",
      streamId: "draft_pad",
      draftId: "draft_pad",
      content: "Hello",
      contentFormat: "markdown",
      createdAt: 1000,
      retryCount: 0,
      streamCreation: { type: "scratchpad", companionMode: "on" },
    }) as unknown as MockPendingMessage

  it("should promote a draft with the bot it picks now and the companion off", async () => {
    mockStreamCreate.mockResolvedValue({ id: "stream_real_pad", workspaceId: "ws_1", type: "scratchpad" })
    vi.spyOn(dbModule.db.draftScratchpads, "get").mockResolvedValue({
      id: "draft_pad",
      workspaceId: "ws_1",
      displayName: null,
      companionMode: "on",
      agentBotId: "bot_mine",
      createdAt: 1,
    } as never)
    mockPendingMessages = [queuedScratchpadDraft("temp_bot_pad")]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockMarkSent).toHaveBeenCalledWith("temp_bot_pad"))

    expect(mockStreamCreate.mock.calls).toEqual([
      ["ws_1", expect.objectContaining({ type: "scratchpad", companionMode: "off", agentBotId: "bot_mine" })],
    ])
  })

  it("should send a draft's message only after a command queued before it from the same draft leaves the queue", async () => {
    mockStreamCreate.mockResolvedValue({ id: "stream_real_pad", workspaceId: "ws_1", type: "scratchpad" })
    vi.spyOn(dbModule.db.draftScratchpads, "get").mockResolvedValue(undefined)
    await dbModule.db.pendingOperations.put({
      id: "op_model_pick",
      workspaceId: "ws_1",
      type: "dispatch_command",
      payload: { streamId: "draft_pad", draftId: "draft_pad", command: "/model opus" },
      createdAt: 500,
      retryCount: 0,
    })
    onTestFinished(() => dbModule.db.pendingOperations.delete("op_model_pick"))
    mockPendingMessages = [queuedScratchpadDraft("temp_after_pick")]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    const whileCommandQueued = { creates: mockStreamCreate.mock.calls.length, sends: mockCreate.mock.calls.length }
    await act(() => dbModule.db.pendingOperations.delete("op_model_pick"))
    await waitFor(() => expect(mockMarkSent).toHaveBeenCalledWith("temp_after_pick"))

    expect({ whileCommandQueued, sends: mockCreate.mock.calls.length }).toEqual({
      whileCommandQueued: { creates: 0, sends: 0 },
      sends: 1,
    })
  })

  it("should promote a draft with the model it picks now for its bot", async () => {
    mockStreamCreate.mockResolvedValue({ id: "stream_real_pad", workspaceId: "ws_1", type: "scratchpad" })
    vi.spyOn(dbModule.db.draftScratchpads, "get").mockResolvedValue({
      id: "draft_pad",
      workspaceId: "ws_1",
      displayName: null,
      companionMode: "off",
      agentBotId: "bot_mine",
      agentModel: "opus",
      createdAt: 1,
    } as never)
    mockPendingMessages = [queuedScratchpadDraft("temp_model_pad")]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockMarkSent).toHaveBeenCalledWith("temp_model_pad"))

    expect(mockStreamCreate.mock.calls).toEqual([
      ["ws_1", expect.objectContaining({ type: "scratchpad", agentBotId: "bot_mine", agentModel: "opus" })],
    ])
  })

  it("should fail a promotion the server refuses for its bot once, without retrying or dropping the draft", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("t5")
    const deleteDraft = vi.spyOn(dbModule.db.draftScratchpads, "delete")
    vi.spyOn(dbModule.db.draftScratchpads, "get").mockResolvedValue({
      id: "draft_pad",
      workspaceId: "ws_1",
      displayName: null,
      companionMode: "off",
      agentBotId: "bot_gone",
      createdAt: 1,
    } as never)
    mockStreamCreate.mockRejectedValue(
      new ApiError(400, ScratchpadAgentErrorCodes.BOT_NOT_SCRATCHPAD_CAPABLE, "Not capable")
    )
    mockPendingMessages = [queuedScratchpadDraft("temp_refused_pad")]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockMarkFailed).toHaveBeenCalledWith("temp_refused_pad"))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    expect({
      creates: mockStreamCreate.mock.calls.length,
      queueRow: mockUpdate.mock.calls,
      event: mockEventsUpdate.mock.calls.at(-1),
      toasts: errorToast.mock.calls.length,
      draftDeleted: deleteDraft.mock.calls.length,
    }).toEqual({
      creates: 1,
      queueRow: [["temp_refused_pad", { terminalFailure: true, retryAfter: undefined }]],
      event: [["ws_1", "temp_refused_pad"], { _status: "failed" }],
      toasts: 1,
      draftDeleted: 0,
    })
  })

  it("should skip messages whose retryAfter has not passed", async () => {
    mockPendingMessages = [
      {
        clientId: "temp_backoff",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Waiting",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 5,
        retryAfter: Date.now() + 60_000,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockDelete).not.toHaveBeenCalled()
    expect(mockMarkFailed).not.toHaveBeenCalled()
  })

  it("should not attempt send or increment retryCount when offline", async () => {
    mockIsConnected = false
    mockPendingMessages = [
      {
        clientId: "temp_offline",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Offline msg",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })

    const notifyFn = mockRegisterQueueNotify.mock.calls[0][0]
    await act(async () => {
      notifyFn()
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockMarkFailed).not.toHaveBeenCalled()
    expect(mockDelete).not.toHaveBeenCalled()
    expect(mockPendingMessages).toHaveLength(1)
    expect(mockPendingMessages[0].retryCount).toBe(0)
  })

  it("should deliver newer messages when an older message fails (no head-of-line blocking)", async () => {
    let callCount = 0
    mockCreate.mockImplementation(() => {
      callCount++
      if (callCount === 1) return Promise.reject(new Error("Server error"))
      return Promise.resolve({ id: "msg_b" })
    })

    mockPendingMessages = [
      {
        clientId: "temp_a",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Message A",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 0,
      },
      {
        clientId: "temp_b",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Message B",
        contentFormat: "markdown",
        createdAt: 2000,
        retryCount: 0,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(mockMarkFailed).toHaveBeenCalledWith("temp_a")
    expect(mockMarkSent).toHaveBeenCalledWith("temp_b")
    expect(mockCreate).toHaveBeenCalledTimes(2)
  })

  it("should not send a claimed message once its account switched away", async () => {
    let releaseClaim!: () => void
    mockEventsUpdate.mockReturnValue(new Promise<number>((resolve) => (releaseClaim = () => resolve(1))))
    mockPendingMessages = [
      {
        clientId: "temp_claimed",
        workspaceId: "ws_1",
        streamId: "stream_1",
        content: "Composed by A",
        contentFormat: "markdown",
        createdAt: 1000,
        retryCount: 1,
      },
    ]

    renderHook(() => useMessageQueue(), { wrapper: createWrapper() })
    await waitFor(() => expect(mockEventsUpdate).toHaveBeenCalledWith(["ws_1", "temp_claimed"], { _status: "pending" }))
    await act(async () => {
      const retired = retireAccountWork(1000)
      releaseClaim()
      await retired
    })

    expect({ sends: mockCreate.mock.calls, deletes: mockDelete.mock.calls }).toEqual({ sends: [], deletes: [] })
  })
})
