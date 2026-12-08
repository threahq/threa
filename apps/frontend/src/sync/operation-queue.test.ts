import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import * as Y from "yjs"
import { bytesToBase64 } from "@threahq/crypto"
import { db, type CachedScheduledMessage } from "@/db"
import * as docsApiModule from "@/api/docs"
import { ApiError } from "@/api"
import { retireAccountWork } from "./account-fence"
import { enqueueDocUpdate, enqueueOperation, processOperationQueue } from "./operation-queue"

const workspaceId = "ws_1"
const schedId = "sched_01TESTROW00000000000000000"

function cachedScheduledRow(overrides: Partial<CachedScheduledMessage> = {}): CachedScheduledMessage {
  return {
    id: schedId,
    workspaceId,
    userId: "usr_1",
    streamId: "stream_1",
    parentMessageId: null,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "hello",
    attachmentIds: [],
    metadata: null,
    scheduledFor: "2026-07-19T12:00:00.000Z",
    status: "pending",
    sentMessageId: null,
    lastError: null,
    editActiveUntil: null,
    clientMessageId: null,
    version: 1,
    createdAt: "2026-07-19T11:00:00.000Z",
    updatedAt: "2026-07-19T11:00:00.000Z",
    statusChangedAt: "2026-07-19T11:00:00.000Z",
    _scheduledForMs: Date.parse("2026-07-19T12:00:00.000Z"),
    _statusChangedAtMs: Date.parse("2026-07-19T11:00:00.000Z"),
    _cachedAt: Date.parse("2026-07-19T11:00:00.000Z"),
    ...overrides,
  }
}

const messageService = {
  update: vi.fn(),
  delete: vi.fn(),
}
const reactionService = {
  add: vi.fn(),
  remove: vi.fn(),
}

function scheduledServiceRejectingWith(error: unknown) {
  return {
    create: vi.fn().mockRejectedValue(error),
    delete: vi.fn().mockRejectedValue(error),
    sendNow: vi.fn().mockRejectedValue(error),
  }
}

async function process(scheduledService: ReturnType<typeof scheduledServiceRejectingWith>) {
  await processOperationQueue(
    messageService,
    reactionService,
    scheduledService,
    undefined,
    () => true,
    () => {}
  )
}

afterEach(() => vi.restoreAllMocks())

beforeEach(async () => {
  vi.clearAllMocks()
  await db.pendingOperations.clear()
  await db.scheduledMessages.clear()
  await db.drafts.clear()
  await db.composerLoaded.clear()
})

describe("processOperationQueue edit replay", () => {
  it("should replay operations enqueued in the same millisecond in enqueue order", async () => {
    const replayed: string[] = []
    messageService.update.mockImplementation(async () => void replayed.push("edit"))
    messageService.delete.mockImplementation(async () => void replayed.push("delete"))
    const now = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000)
    await enqueueOperation(workspaceId, "edit_message", { messageId: "msg_1", contentJson: { type: "doc" } })
    await enqueueOperation(workspaceId, "delete_message", { messageId: "msg_1" })
    now.mockRestore()

    await process(scheduledServiceRejectingWith(new Error("unused")))

    expect(replayed).toEqual(["edit", "delete"])
  })
})

describe("doc_update operations", () => {
  const typedEdit = (() => {
    const doc = new Y.Doc()
    doc.getText("t").insert(0, "typed")
    return bytesToBase64(Y.encodeStateAsUpdate(doc))
  })()

  it("should post a queued doc update through the docs api when drained", async () => {
    const postUpdate = vi
      .spyOn(docsApiModule.docsApi, "postUpdate")
      .mockResolvedValue({ seq: 1, applied: true, touchedBlockIds: [] })
    await enqueueDocUpdate(workspaceId, "stream_doc", "AAE=")

    await process(scheduledServiceRejectingWith(new Error("unused")))

    expect({ calls: postUpdate.mock.calls, ops: await db.pendingOperations.toArray() }).toEqual({
      calls: [[workspaceId, "stream_doc", "AAE="]],
      ops: [],
    })
    postUpdate.mockRestore()
  })

  it("should remove the doc's local copy when the server refuses a queued update", async () => {
    const copy = { state: new Uint8Array([0, 0]), seq: 1, unsent: null, _cachedAt: 1 }
    await db.docStates.bulkPut([
      { workspaceId, docId: "stream_doc", ...copy },
      { workspaceId, docId: "stream_other", ...copy },
    ])
    vi.spyOn(docsApiModule.docsApi, "listUpdates").mockResolvedValue({ updates: [], hasMore: false })
    vi.spyOn(docsApiModule.docsApi, "postUpdate").mockRejectedValue(new ApiError(403, "FORBIDDEN", "no access"))
    await enqueueDocUpdate(workspaceId, "stream_doc", typedEdit)

    await process(scheduledServiceRejectingWith(new Error("unused")))

    expect({
      ops: await db.pendingOperations.toArray(),
      copies: (await db.docStates.toArray()).map((row) => row.docId),
    }).toEqual({ ops: [], copies: ["stream_other"] })
    await db.docStates.clear()
  })

  it("should keep a queued doc update and the doc's local copy when the session has expired", async () => {
    await db.docStates.put({
      workspaceId,
      docId: "stream_doc",
      state: new Uint8Array([0, 0]),
      seq: 1,
      unsent: null,
      _cachedAt: 1,
    })
    vi.spyOn(docsApiModule.docsApi, "listUpdates").mockResolvedValue({ updates: [], hasMore: false })
    vi.spyOn(docsApiModule.docsApi, "postUpdate").mockRejectedValue(new ApiError(401, "UNAUTHORIZED", "signed out"))
    await enqueueDocUpdate(workspaceId, "stream_doc", typedEdit)

    await process(scheduledServiceRejectingWith(new Error("unused")))

    expect({
      ops: (await db.pendingOperations.toArray()).map((op) => ({ payload: op.payload, retryCount: op.retryCount })),
      copies: (await db.docStates.toArray()).map((row) => row.docId),
    }).toEqual({
      ops: [{ payload: { docId: "stream_doc", update: typedEdit }, retryCount: 1 }],
      copies: ["stream_doc"],
    })
    await db.docStates.clear()
  })
})

describe("processOperationQueue permanent-4xx handling", () => {
  // The prod 2026-07-19 send-now loop: 11 IDB ops replaying a 409 on every
  // queue kick, forever. A permanent 4xx must kill the op AND the stale row
  // that keeps inviting the user to re-tap.
  it("drops a send_scheduled_now op on 409 and evicts the stale local row", async () => {
    await db.scheduledMessages.put(cachedScheduledRow())
    await enqueueOperation(workspaceId, "send_scheduled_now", { id: schedId })

    const scheduledService = scheduledServiceRejectingWith(
      new ApiError(409, "SCHEDULED_MESSAGE_ALREADY_SENT", "Already sent")
    )
    await process(scheduledService)

    expect(await db.pendingOperations.toArray()).toEqual([])
    expect(await db.scheduledMessages.get(schedId)).toBeUndefined()

    // A later kick must not replay the dropped op.
    await process(scheduledService)
    expect(scheduledService.sendNow).toHaveBeenCalledTimes(1)
  })

  it("retains the op for retry on a network error", async () => {
    await enqueueOperation(workspaceId, "send_scheduled_now", { id: schedId })

    const retryAt = await processOperationQueue(
      messageService,
      reactionService,
      scheduledServiceRejectingWith(new TypeError("Failed to fetch")),
      undefined,
      () => true,
      () => {}
    )

    const [op] = await db.pendingOperations.toArray()
    expect({ operation: op, retryAt }).toMatchObject({
      operation: { type: "send_scheduled_now", retryCount: 1 },
      retryAt: expect.any(Number),
    })
    expect(retryAt).toBe(op?.retryAfter)
  })
})

describe("processOperationQueue account ownership", () => {
  it("should stop replaying operations once its account switches away", async () => {
    await enqueueOperation(workspaceId, "send_scheduled_now", { id: schedId })

    let releaseSend: () => void = () => {}
    const scheduledService = {
      create: vi.fn(),
      delete: vi.fn(),
      sendNow: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseSend = () => resolve(undefined)
          })
      ),
    }

    const draining = processOperationQueue(
      messageService,
      reactionService,
      scheduledService as unknown as Parameters<typeof processOperationQueue>[2],
      undefined,
      () => true,
      () => {}
    )
    await vi.waitFor(() => expect(scheduledService.sendNow).toHaveBeenCalledTimes(1))

    const retired = retireAccountWork(1000)
    releaseSend()
    await retired
    await draining

    // The op stays exactly as the outgoing account left it — neither deleted
    // nor re-attempted under the account that replaced it.
    const [op] = await db.pendingOperations.toArray()
    expect(op).toMatchObject({ type: "send_scheduled_now", retryCount: 0 })
    expect(scheduledService.sendNow).toHaveBeenCalledTimes(1)
  })
})
