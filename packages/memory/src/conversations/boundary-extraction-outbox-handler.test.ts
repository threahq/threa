import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { OutboxEvent } from "@threahq/backend-common"
import { MemoryJobQueues as JobQueues } from "../jobs"
import { openStreamGate } from "../open-host"
import { BoundaryExtractionHandler } from "./boundary-extraction-outbox-handler"
import { PendingPlacementRepository } from "./pending-placement-repository"

class TestableBoundaryExtractionHandler extends BoundaryExtractionHandler {
  run(event: OutboxEvent): Promise<void> {
    return this.processEvent(event)
  }
}

function createHandler(isSharedCopy: boolean, enqueued: "joined" | "already_in_line" = "joined") {
  spyOn(openStreamGate, "isMirror").mockResolvedValue(isSharedCopy)
  const enqueue = spyOn(PendingPlacementRepository, "enqueue").mockResolvedValue(enqueued)
  const send = mock(async (..._args: unknown[]) => "job_1")
  const client = { query: mock(async () => ({ rows: [], rowCount: 0 })), release: () => {} }
  const pool = { connect: async () => client }
  const handler = new TestableBoundaryExtractionHandler(pool as any, { send } as any, openStreamGate)
  return { handler, send, client, enqueue }
}

const messageCreated = {
  id: 1n,
  eventType: "message:created",
  payload: {
    workspaceId: "ws_test",
    streamId: "stream_test",
    event: {
      actorType: "user",
      actorId: "usr_author",
      payload: { messageId: "msg_test", contentMarkdown: "hello" },
    },
  },
  createdAt: new Date(),
} as unknown as OutboxEvent

afterEach(() => {
  mock.restore()
})

describe("BoundaryExtractionHandler — shared copies", () => {
  it("should queue no boundary extraction when the message is in a shared copy", async () => {
    const { handler, send } = createHandler(true)

    await handler.run(messageCreated)

    expect(send).not.toHaveBeenCalled()
  })

  it("should queue boundary extraction with its line row's job id, in the same transaction, for a local stream", async () => {
    const { handler, send, client, enqueue } = createHandler(false)

    await handler.run(messageCreated)

    const [[enqueueDb, row]] = enqueue.mock.calls
    expect({ enqueueDb, isQueueId: row.queueMessageId.startsWith("queue_"), sends: send.mock.calls }).toEqual({
      enqueueDb: client as never,
      isQueueId: true,
      sends: [
        [
          JobQueues.BOUNDARY_EXTRACT,
          { messageId: "msg_test", streamId: "stream_test", workspaceId: "ws_test" },
          { messageId: row.queueMessageId, querier: client },
        ],
      ],
    })
  })

  it("should queue nothing when the message already holds a line row", async () => {
    const { handler, send } = createHandler(false, "already_in_line")

    await handler.run(messageCreated)

    expect(send).not.toHaveBeenCalled()
  })
})
