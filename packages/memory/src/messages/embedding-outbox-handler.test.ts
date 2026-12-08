import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { OutboxEvent } from "@threahq/backend-common"
import { MemoryJobQueues as JobQueues } from "../jobs"
import { openStreamGate } from "../open-host"
import { MessageEmbeddingHandler } from "./embedding-outbox-handler"

class TestableEmbeddingHandler extends MessageEmbeddingHandler {
  run(event: OutboxEvent): Promise<void> {
    return this["processEvent"](event)
  }
}

function assignmentEvent(overrides: Partial<Record<string, unknown>> = {}): OutboxEvent {
  return {
    id: 1n,
    eventType: "conversation:message_assigned",
    createdAt: new Date(),
    payload: {
      workspaceId: "ws_1",
      streamId: "stream_x",
      messageId: "msg_1",
      conversationId: "conv_1",
      isPrimary: true,
      reason: "extracted",
      ...overrides,
    },
  } as unknown as OutboxEvent
}

function reassignmentEvent(overrides: Partial<Record<string, unknown>> = {}): OutboxEvent {
  return {
    id: 2n,
    eventType: "conversation:message_reassigned",
    createdAt: new Date(),
    payload: {
      workspaceId: "ws_1",
      streamId: "stream_x",
      messageId: "msg_1",
      fromConversationId: "conv_1",
      toConversationId: "conv_2",
      reason: "extracted",
      ...overrides,
    },
  } as unknown as OutboxEvent
}

function editedEvent(): OutboxEvent {
  return {
    id: 3n,
    eventType: "message:edited",
    createdAt: new Date(),
    payload: { workspaceId: "ws_1", streamId: "stream_x", event: { payload: { messageId: "msg_1" } } },
  } as unknown as OutboxEvent
}

describe("MessageEmbeddingHandler", () => {
  afterEach(() => mock.restore())

  function arrange(isSealed: boolean) {
    spyOn(openStreamGate, "isSealed").mockResolvedValue(isSealed)
    spyOn(openStreamGate, "isMirror").mockResolvedValue(false)
    const jobQueue = { send: mock() }
    const handler = new TestableEmbeddingHandler({} as any, jobQueue as any, openStreamGate)
    return { handler, jobQueue }
  }

  it("enqueues an embedding job when a message is assigned as primary", async () => {
    const { handler, jobQueue } = arrange(false)

    await handler.run(assignmentEvent())

    expect(jobQueue.send).toHaveBeenCalledTimes(1)
    expect(jobQueue.send.mock.calls[0]).toEqual([
      JobQueues.MESSAGE_EMBEDDING_GENERATE,
      { messageId: "msg_1", workspaceId: "ws_1" },
    ])
  })

  it("does not enqueue when the assignment is not primary", async () => {
    const { handler, jobQueue } = arrange(false)

    await handler.run(assignmentEvent({ isPrimary: false }))

    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("enqueues an embedding job on reassignment", async () => {
    const { handler, jobQueue } = arrange(false)

    await handler.run(reassignmentEvent())

    expect(jobQueue.send).toHaveBeenCalledTimes(1)
    expect(jobQueue.send.mock.calls[0]).toEqual([
      JobQueues.MESSAGE_EMBEDDING_GENERATE,
      { messageId: "msg_1", workspaceId: "ws_1" },
    ])
  })

  it("should enqueue an embedding job when a message is edited", async () => {
    const { handler, jobQueue } = arrange(false)

    await handler.run(editedEvent())

    expect(jobQueue.send.mock.calls).toEqual([
      [JobQueues.MESSAGE_EMBEDDING_GENERATE, { messageId: "msg_1", workspaceId: "ws_1" }],
    ])
  })

  it("does not enqueue when the assignment's stream is sealed", async () => {
    const { handler, jobQueue } = arrange(true)

    await handler.run(assignmentEvent())

    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("should not enqueue when the assignment's stream is a mirror", async () => {
    const { handler, jobQueue } = arrange(false)
    spyOn(openStreamGate, "isMirror").mockResolvedValue(true)

    await handler.run(assignmentEvent())

    expect(jobQueue.send).not.toHaveBeenCalled()
  })
})
