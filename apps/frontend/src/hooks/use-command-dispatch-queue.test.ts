import { act, renderHook } from "@testing-library/react"
import { QueryClient } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Stream, StreamEvent } from "@threahq/types"
import { ApiError, commandsApi } from "@/api"
import * as authModule from "@/auth"
import { PendingMessagesProvider, useOptimisticEvents } from "@/contexts"
import { db, sequenceToNum, type CachedEvent } from "@/db"
import { onDraftPromoted, type DraftPromotion } from "@/lib/draft-promotions"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { runAccountOwnedWork } from "@/sync/account-fence"
import { promoteDraft, type DraftPromotionServices } from "@/sync/draft-promotion"
import { processOperationQueue } from "@/sync/operation-queue"
import { generateDraftId } from "./use-draft-scratchpads"
import {
  cancelCommandDispatch,
  useCommandDispatchCancellation,
  useCommandDispatchQueue,
} from "./use-command-dispatch-queue"

const workspaceId = "ws_1"
const commandId = "temp_cmd_1"
const streamId = "stream_1"

function commandEvent(id: string, eventType: "command_dispatched" | "command_failed"): CachedEvent {
  return {
    id,
    workspaceId: "ws_1",
    streamId,
    sequence: id === commandId ? "1000" : "1001",
    _sequenceNum: sequenceToNum(id === commandId ? "1000" : "1001"),
    eventType,
    payload:
      eventType === "command_dispatched"
        ? { commandId, name: "thinking", args: "low" }
        : { commandId, error: "Unknown command" },
    actorId: "user_1",
    actorType: "user",
    createdAt: "2026-01-01T20:30:00.000Z",
    _status: "failed",
    _anchorSequenceNum: 4,
    _cachedAt: 1,
  }
}

describe("cancelCommandDispatch", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.events.clear()
    await db.pendingOperations.clear()
  })

  it("removes the local command lifecycle and queued dispatch", async () => {
    await db.events.bulkPut([
      commandEvent(commandId, "command_dispatched"),
      commandEvent(`${commandId}:failed`, "command_failed"),
    ])
    await db.pendingOperations.add({
      id: "op_1",
      workspaceId: "ws_1",
      type: "dispatch_command",
      payload: { streamId, command: "/thinking low", optimisticEventId: commandId },
      createdAt: 1,
      retryCount: 0,
    })

    await cancelCommandDispatch(workspaceId, streamId, commandId)

    expect(await db.events.where("[workspaceId+streamId]").equals([workspaceId, streamId]).toArray()).toEqual([])
    expect(await db.pendingOperations.toArray()).toEqual([])
  })

  it("does not cancel a command from another workspace", async () => {
    await db.events.put(commandEvent(commandId, "command_dispatched"))
    await db.pendingOperations.add({
      id: "op_other_workspace",
      workspaceId,
      type: "dispatch_command",
      payload: { streamId, command: "/thinking low", optimisticEventId: commandId },
      createdAt: 1,
      retryCount: 0,
    })

    expect(await cancelCommandDispatch("ws_other", streamId, commandId)).toBe(false)
    expect(await db.events.get([workspaceId, commandId])).toBeDefined()
    expect(await db.pendingOperations.get("op_other_workspace")).toBeDefined()
  })

  it("preserves the ordering anchor when a dispatch fails permanently", async () => {
    const dispatched = commandEvent(commandId, "command_dispatched")
    dispatched._status = "pending"
    await db.events.put(dispatched)
    await db.pendingOperations.add({
      id: "op_failed",
      workspaceId: "ws_1",
      type: "dispatch_command",
      payload: { streamId, command: "/thinking low", optimisticEventId: commandId },
      createdAt: 1,
      retryCount: 0,
    })
    vi.spyOn(commandsApi, "dispatch").mockResolvedValue({ success: false, error: "Unknown command" })

    await processOperationQueue(
      { update: vi.fn(), delete: vi.fn() },
      { add: vi.fn(), remove: vi.fn() },
      undefined,
      undefined,
      () => true,
      () => {}
    )

    expect((await db.events.get([workspaceId, `${commandId}:failed`]))?._anchorSequenceNum).toBe(4)
  })

  it("refuses cancellation after an ambiguous transient failure", async () => {
    const dispatched = commandEvent(commandId, "command_dispatched")
    dispatched._status = "pending"
    await db.events.put(dispatched)
    await db.pendingOperations.add({
      id: "op_retry",
      workspaceId: "ws_1",
      type: "dispatch_command",
      payload: { streamId, command: "/thinking low", optimisticEventId: commandId },
      createdAt: 1,
      retryCount: 0,
    })
    vi.spyOn(commandsApi, "dispatch").mockRejectedValue(new Error("offline"))

    await processOperationQueue(
      { update: vi.fn(), delete: vi.fn() },
      { add: vi.fn(), remove: vi.fn() },
      undefined,
      undefined,
      () => true,
      () => {}
    )

    expect((await db.pendingOperations.get("op_retry"))?.startedAt).toBeDefined()
    expect(await cancelCommandDispatch(workspaceId, streamId, commandId)).toBe(false)
  })
})

describe("useCommandDispatchQueue queueCommand", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.events.clear()
    await db.pendingOperations.clear()
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_1" } as ReturnType<typeof authModule.useUser>)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
      { workosUserId: "workos_1", id: "user_1" },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
  })

  function render(publishToTimeline = true) {
    return renderHook(
      ({ commandId }: { commandId: string }) => ({
        queue: useCommandDispatchQueue(workspaceId, streamId, { publishToTimeline }),
        overlay: useOptimisticEvents(streamId),
        cancellation: useCommandDispatchCancellation(workspaceId, streamId, commandId, "pending"),
      }),
      { wrapper: PendingMessagesProvider, initialProps: { commandId: "" } }
    )
  }

  it("publishes the command row in the sending tick, ahead of its durable write", async () => {
    const { result } = render()

    let queued!: Promise<string>
    act(() => {
      queued = result.current.queue.queueCommand({ commandMarkdown: "/thinking low", commandName: "thinking" })
    })

    expect(result.current.overlay).toEqual([
      expect.objectContaining({
        streamId,
        eventType: "command_dispatched",
        payload: expect.objectContaining({ name: "thinking", args: "low", status: "dispatched" }),
        actorId: "user_1",
        _status: "pending",
      }),
    ])

    const optimisticEventId = await queued
    expect(result.current.overlay.map((event) => event.id)).toEqual([optimisticEventId])
    expect((await db.events.get([workspaceId, optimisticEventId]))?.eventType).toBe("command_dispatched")
  })

  it("takes the published row back when the durable write fails", async () => {
    vi.spyOn(db.events, "add").mockRejectedValue(new Error("quota"))
    const { result } = render()

    await act(async () => {
      await expect(
        result.current.queue.queueCommand({ commandMarkdown: "/thinking low", commandName: "thinking" })
      ).rejects.toThrow("quota")
    })

    expect(result.current.overlay).toEqual([])
    expect(await db.pendingOperations.toArray()).toEqual([])
  })

  it("should take the published row back when the command is cancelled", async () => {
    const { result, rerender } = render()
    let optimisticEventId!: string
    await act(async () => {
      optimisticEventId = await result.current.queue.queueCommand({
        commandMarkdown: "/thinking low",
        commandName: "thinking",
      })
    })
    rerender({ commandId: optimisticEventId })

    let cancelled!: boolean
    await act(async () => {
      cancelled = await result.current.cancellation.cancel()
    })

    expect({ cancelled, overlay: result.current.overlay }).toEqual({ cancelled: true, overlay: [] })
  })
})

describe("a command in a draft scratchpad", () => {
  let draftId: string
  let realStreamId: string
  let createStream: ReturnType<typeof vi.fn<DraftPromotionServices["streamService"]["create"]>>
  let promotions: DraftPromotion[]
  let stopListening: () => void

  beforeEach(async () => {
    vi.restoreAllMocks()
    await Promise.all([db.events.clear(), db.pendingOperations.clear(), db.draftScratchpads.clear()])
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_1" } as ReturnType<typeof authModule.useUser>)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
      { workosUserId: "workos_1", id: "user_1" },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
    draftId = generateDraftId()
    realStreamId = `stream_${draftId}`
    await db.draftScratchpads.put({
      id: draftId,
      workspaceId,
      displayName: null,
      companionMode: "off",
      agentBotId: "bot_mine",
      agentModel: "model-b",
      createdAt: 1,
    })
    createStream = vi.fn<DraftPromotionServices["streamService"]["create"]>(
      async () => ({ id: realStreamId, workspaceId, type: "scratchpad" }) as Stream
    )
    promotions = []
    stopListening = onDraftPromoted((promotion) => promotions.push(promotion))
    return () => stopListening()
  })

  function services(): DraftPromotionServices {
    return {
      streamService: { create: createStream },
      syncEngine: { subscribeStream: vi.fn(async () => {}), kickOperationQueue: vi.fn() },
      queryClient: new QueryClient(),
    }
  }

  function drainOperations() {
    return processOperationQueue(
      { update: vi.fn(), delete: vi.fn() },
      { add: vi.fn(), remove: vi.fn() },
      undefined,
      undefined,
      () => true,
      () => {},
      services()
    )
  }

  async function queueModelCommand(): Promise<string> {
    const { result } = renderHook(() => useCommandDispatchQueue(workspaceId, draftId, { publishToTimeline: true }), {
      wrapper: PendingMessagesProvider,
    })
    let optimisticEventId!: string
    await act(async () => {
      optimisticEventId = await result.current.queueCommand({
        commandMarkdown: "/model model-a",
        commandName: "model",
      })
    })
    return optimisticEventId
  }

  function dispatchedEvent(optimisticEventId: string): StreamEvent {
    return {
      id: "event_cmd",
      streamId: realStreamId,
      sequence: "5",
      eventType: "command_dispatched",
      payload: { commandId: "cmd_1", clientCommandId: optimisticEventId, name: "model", args: "model-a" },
      actorId: "user_1",
      actorType: "user",
      createdAt: "2026-01-01T00:00:00.000Z",
    }
  }

  it("creates the scratchpad with the draft's agent, then dispatches against the real stream", async () => {
    const optimisticEventId = await queueModelCommand()
    const dispatch = vi
      .spyOn(commandsApi, "dispatch")
      .mockResolvedValue({ success: true, event: dispatchedEvent(optimisticEventId) } as never)

    await drainOperations()

    expect({
      creates: createStream.mock.calls,
      dispatchedTo: dispatch.mock.calls.map(([, input]) => input.streamId),
      promotions: promotions.map(({ draftId, realStreamId, events }) => ({
        draftId,
        realStreamId,
        events: events?.map(({ id, streamId }) => ({ id, streamId })),
      })),
      queued: await db.pendingOperations.count(),
    }).toEqual({
      creates: [
        [
          workspaceId,
          expect.objectContaining({ type: "scratchpad", agentBotId: "bot_mine", agentModel: "model-b", draftId }),
        ],
      ],
      dispatchedTo: [realStreamId],
      promotions: [{ draftId, realStreamId, events: [{ id: optimisticEventId, streamId: realStreamId }] }],
      queued: 0,
    })
  })

  it("creates the stream once when a queued message promotes the same draft at the same time", async () => {
    let finishCreate!: () => void
    createStream.mockImplementation(
      () =>
        new Promise<Stream>((resolve) => {
          finishCreate = () => resolve({ id: realStreamId, workspaceId, type: "scratchpad" } as Stream)
        })
    )
    const optimisticEventId = await queueModelCommand()
    await db.events.put({ ...commandEvent("temp_msg", "command_dispatched"), streamId: draftId })
    vi.spyOn(commandsApi, "dispatch").mockResolvedValue({
      success: true,
      event: dispatchedEvent(optimisticEventId),
    } as never)

    const commandDrain = drainOperations()
    await vi.waitFor(() => expect(createStream).toHaveBeenCalledTimes(1))
    const messagePromotion = runAccountOwnedWork((fence) =>
      promoteDraft(
        {
          workspaceId,
          draftStreamId: draftId,
          draftId,
          creation: { type: "scratchpad" },
          optimisticEventId: "temp_msg",
          recordPromotion: async () => {},
        },
        services(),
        db,
        fence
      )
    )
    finishCreate()
    const [, messageStreamId] = await Promise.all([commandDrain, messagePromotion])

    expect({
      creates: createStream.mock.calls.length,
      messageStreamId,
      messageEventStream: (await db.events.get([workspaceId, "temp_msg"]))?.streamId,
    }).toEqual({ creates: 1, messageStreamId: realStreamId, messageEventStream: realStreamId })
    expect(promotions).toHaveLength(1)
  })

  it("creates the stream once and promotes once for two commands queued from the same draft", async () => {
    const firstId = await queueModelCommand()
    const secondId = await queueModelCommand()
    const dispatch = vi.spyOn(commandsApi, "dispatch").mockImplementation(
      async (_workspaceId, input) =>
        ({
          success: true,
          event: { ...dispatchedEvent(input.clientCommandId!), id: `event_${input.clientCommandId}` },
        }) as never
    )

    await drainOperations()

    expect({
      creates: createStream.mock.calls.length,
      dispatchedTo: dispatch.mock.calls.map(([, input]) => input.streamId),
      promotions: promotions.length,
      leftOnDraft: await db.events.where({ workspaceId, streamId: draftId }).count(),
      queued: await db.pendingOperations.count(),
    }).toEqual({ creates: 1, dispatchedTo: [realStreamId, realStreamId], promotions: 1, leftOnDraft: 0, queued: 0 })
    expect(firstId).not.toBe(secondId)
  })

  it("should finish the promotion on retry when it was interrupted after the scratchpad was created", async () => {
    const optimisticEventId = await queueModelCommand()
    const dispatch = vi
      .spyOn(commandsApi, "dispatch")
      .mockResolvedValue({ success: true, event: dispatchedEvent(optimisticEventId) } as never)
    vi.spyOn(db.streams, "put").mockRejectedValueOnce(new Error("IndexedDB write failed"))

    await drainOperations()
    const interrupted = {
      creates: createStream.mock.calls.length,
      dispatched: dispatch.mock.calls.length,
      draft: (await db.draftScratchpads.get(draftId))?.id,
    }
    await drainOperations()

    expect({
      interrupted,
      creates: createStream.mock.calls.length,
      dispatchedTo: dispatch.mock.calls.map(([, input]) => input.streamId),
      promotions: promotions.map((promotion) => promotion.realStreamId),
      commandOnStream: (await db.events.get([workspaceId, "event_cmd"]))?.streamId,
      leftOnDraft: await db.events.where({ workspaceId, streamId: draftId }).count(),
      draft: await db.draftScratchpads.get(draftId),
      queued: await db.pendingOperations.count(),
    }).toEqual({
      interrupted: { creates: 1, dispatched: 0, draft: draftId },
      creates: 1,
      dispatchedTo: [realStreamId],
      promotions: [realStreamId],
      commandOnStream: realStreamId,
      leftOnDraft: 0,
      draft: undefined,
      queued: 0,
    })
  })

  it("fails the command on the draft, where the composer restores it, when the scratchpad can't be created", async () => {
    createStream.mockRejectedValue(new ApiError(403, "BOT_NOT_PERSONAL", "Not your bot"))
    const optimisticEventId = await queueModelCommand()

    await drainOperations()

    expect({
      failed: (await db.events.get([workspaceId, `${optimisticEventId}:failed`]))?.streamId,
      draft: (await db.draftScratchpads.get(draftId))?.id,
      queued: await db.pendingOperations.count(),
    }).toEqual({ failed: draftId, draft: draftId, queued: 0 })
  })
})
