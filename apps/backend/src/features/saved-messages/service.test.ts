import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { AuthorTypes, CompanionModes, SavedStatuses, StreamTypes, Visibilities } from "@threahq/types"
import { SavedMessagesService } from "./service"
import { SavedMessagesRepository } from "./repository"
// Streams before messaging to avoid a latent circular-init in public-api/schemas.ts.
import { StreamRepository } from "../streams"
import * as streamsBarrel from "../streams"
import { MessageRepository } from "../messaging"
import { ConversationRepository, MessageConversationStateRepository } from "@threahq/memory"
import { OutboxRepository } from "../../lib/outbox"
import { QueueRepository } from "@threahq/backend-common"
import * as dbModule from "../../db"
import * as viewModule from "./view"
import type { Stream } from "../streams"
import type { Message } from "../messaging"
import type { SavedMessage } from "./repository"

const WORKSPACE_ID = "ws_1"
const USER_ID = "usr_1"
const MESSAGE_ID = "msg_1"
const STREAM_ID = "stream_1"
const SAVED_ID = "saved_01"
const NOW = new Date("2026-04-16T12:00:00.000Z")
// `FUTURE` must be in the test runtime's real future so clampRemindAt doesn't
// rewrite it to `Date.now()`; dates in 2099 comfortably outlive any clock.
const FUTURE = new Date("2099-01-01T00:00:00.000Z")

function fakeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: STREAM_ID,
    workspaceId: WORKSPACE_ID,
    type: StreamTypes.CHANNEL,
    displayName: "General",
    slug: "general",
    description: null,
    descriptionJson: null,
    visibility: Visibilities.PUBLIC,
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    replyCount: 0,
    lastReplyAt: null,
    companionMode: CompanionModes.OFF,
    companionPersonaId: null,
    originWorkspaceId: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    disconnectedAt: null,
    ...overrides,
  }
}

function fakeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: MESSAGE_ID,
    streamId: STREAM_ID,
    sequence: 1n,
    authorId: "usr_author",
    authorType: AuthorTypes.USER,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "hello",
    replyCount: 0,
    clientMessageId: null,
    sentVia: null,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: NOW,
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
    ...overrides,
  }
}

function fakeSaved(overrides: Partial<SavedMessage> = {}): SavedMessage {
  return {
    id: SAVED_ID,
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    messageId: MESSAGE_ID,
    streamId: STREAM_ID,
    conversationId: null,
    status: SavedStatuses.SAVED,
    title: null,
    note: null,
    remindAt: null,
    reminderSentAt: null,
    reminderQueueMessageId: null,
    reminderGeneration: 0,
    savedAt: NOW,
    statusChangedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

function setupService() {
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
  // Saving settles a provisional conversation assignment; nothing is settling in
  // these fixtures, so the engagement hook short-circuits.
  spyOn(MessageConversationStateRepository, "settle").mockResolvedValue([])
  spyOn(streamsBarrel, "listAccessibleStreamIds").mockImplementation(
    async (_db, _ws, _userId, streamIds) => new Set(streamIds)
  )
  // resolveSavedView is covered by its own tests; stub out here
  spyOn(viewModule, "resolveSavedView").mockImplementation(
    async (_db: any, _workspaceId: string, _userId: string, rows: SavedMessage[]) =>
      rows.map((r) => ({
        id: r.id,
        workspaceId: r.workspaceId,
        userId: r.userId,
        messageId: r.messageId,
        streamId: r.streamId,
        conversationId: r.conversationId,
        status: r.status,
        title: r.title,
        note: r.note,
        remindAt: r.remindAt?.toISOString() ?? null,
        reminderSentAt: r.reminderSentAt?.toISOString() ?? null,
        savedAt: r.savedAt.toISOString(),
        statusChangedAt: r.statusChangedAt.toISOString(),
        message: null,
        unavailableReason: null,
      }))
  )
  return new SavedMessagesService({ pool: {} as any })
}

describe("SavedMessagesService.save", () => {
  afterEach(() => mock.restore())

  it("throws 404 when the message's stream is not in the caller's workspace", async () => {
    const service = setupService()
    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage())
    const findStream = spyOn(StreamRepository, "findById").mockResolvedValue(null)

    await expect(
      service.save({ workspaceId: WORKSPACE_ID, userId: USER_ID, messageId: MESSAGE_ID, remindAt: null })
    ).rejects.toMatchObject({ status: 404 })
    expect(findStream).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, STREAM_ID)
  })

  it("throws 403 when the user cannot read the stream", async () => {
    const service = setupService()
    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage())
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    spyOn(streamsBarrel, "listAccessibleStreamIds").mockResolvedValue(new Set())

    await expect(
      service.save({ workspaceId: WORKSPACE_ID, userId: USER_ID, messageId: MESSAGE_ID, remindAt: null })
    ).rejects.toMatchObject({ status: 403 })
  })

  it("emits saved:upserted outbox event with the live-resolved view", async () => {
    const service = setupService()
    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage())
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    spyOn(SavedMessagesRepository, "upsert").mockResolvedValue({
      saved: fakeSaved(),
      inserted: true,
      previousReminderQueueMessageId: null,
    })

    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.save({ workspaceId: WORKSPACE_ID, userId: USER_ID, messageId: MESSAGE_ID, remindAt: null })

    expect(outboxSpy).toHaveBeenCalledTimes(1)
    const [, eventType, payload] = outboxSpy.mock.calls[0]!
    expect(eventType).toBe("saved:upserted")
    expect(payload).toMatchObject({
      workspaceId: WORKSPACE_ID,
      targetUserId: USER_ID,
      saved: expect.objectContaining({ id: SAVED_ID, status: SavedStatuses.SAVED }),
    })
  })

  it("drops a conversation origin whose root does not match the message's access root", async () => {
    const service = setupService()
    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage())
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    // Conversation belongs to a different root stream — a stale/foreign hint.
    spyOn(ConversationRepository, "findByIds").mockResolvedValue([{ id: "conv_1", streamId: "stream_other" } as any])
    let capturedConversationId: string | null = "unset"
    spyOn(SavedMessagesRepository, "upsert").mockImplementation(async (_db: any, params: any) => {
      capturedConversationId = params.conversationId
      return { saved: fakeSaved(), inserted: true, previousReminderQueueMessageId: null }
    })
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.save({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      messageId: MESSAGE_ID,
      conversationId: "conv_1",
      remindAt: null,
    })

    expect(capturedConversationId).toBeNull()
  })
})

describe("SavedMessagesService.createStandalone", () => {
  afterEach(() => mock.restore())

  it("enqueues a reminder when remindAt is provided", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "insertStandalone").mockResolvedValue(
      fakeSaved({ messageId: null, streamId: null, title: "Standup prep", remindAt: FUTURE })
    )
    const updateReminderSpy = spyOn(SavedMessagesRepository, "updateReminder").mockResolvedValue(
      fakeSaved({ messageId: null, streamId: null, title: "Standup prep", remindAt: FUTURE })
    )
    spyOn(QueueRepository, "insert").mockResolvedValue({} as any)
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.createStandalone({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      title: "Standup prep",
      note: null,
      remindAt: FUTURE,
    })

    // The queue row id is pinned back onto the saved row inside the same tx
    expect(updateReminderSpy).toHaveBeenCalled()
    expect(updateReminderSpy.mock.calls[0]![4]).toMatchObject({ remindAt: FUTURE })
  })
})

describe("SavedMessagesService.updateContent", () => {
  afterEach(() => mock.restore())

  it("updates note on a message-anchored row and emits saved:upserted", async () => {
    const service = setupService()
    const updateSpy = spyOn(SavedMessagesRepository, "updateContent").mockResolvedValue(
      fakeSaved({ note: "deadline moved to Friday" })
    )
    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const view = await service.updateContent({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      savedId: SAVED_ID,
      note: "deadline moved to Friday",
    })

    expect(updateSpy.mock.calls[0]![4]).toEqual({ title: undefined, note: "deadline moved to Friday" })
    expect(view.note).toBe("deadline moved to Friday")
    expect(outboxSpy.mock.calls[0]![1]).toBe("saved:upserted")
  })
})

describe("SavedMessagesService.updateStatus", () => {
  afterEach(() => mock.restore())

  it("emits saved:upserted after a successful status change", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved())
    spyOn(SavedMessagesRepository, "updateStatus").mockResolvedValue(
      fakeSaved({ status: SavedStatuses.DONE, statusChangedAt: FUTURE })
    )
    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.updateStatus({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      savedId: SAVED_ID,
      status: SavedStatuses.DONE,
    })

    expect(outboxSpy).toHaveBeenCalledWith(
      expect.anything(),
      "saved:upserted",
      expect.objectContaining({ saved: expect.objectContaining({ status: SavedStatuses.DONE }) })
    )
  })
})

describe("SavedMessagesService.updateReminder", () => {
  afterEach(() => mock.restore())

  it("rejects setting a reminder on non-saved rows with 409", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved({ status: SavedStatuses.DONE }))

    await expect(
      service.updateReminder({
        workspaceId: WORKSPACE_ID,
        userId: USER_ID,
        savedId: SAVED_ID,
        remindAt: FUTURE,
      })
    ).rejects.toMatchObject({ status: 409 })
  })
})

describe("SavedMessagesService.delete", () => {
  afterEach(() => mock.restore())

  it("emits saved:deleted when a row is removed", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved())
    spyOn(SavedMessagesRepository, "delete").mockResolvedValue(true)
    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.delete({ workspaceId: WORKSPACE_ID, userId: USER_ID, savedId: SAVED_ID })

    expect(outboxSpy).toHaveBeenCalledWith(
      expect.anything(),
      "saved:deleted",
      expect.objectContaining({ savedId: SAVED_ID, messageId: MESSAGE_ID })
    )
  })
})

describe("SavedMessagesService reminder queue integration", () => {
  afterEach(() => mock.restore())

  it("save with remindAt cancels the previous queue row and enqueues a fresh one", async () => {
    const service = setupService()
    spyOn(MessageRepository, "findById").mockResolvedValue(fakeMessage())
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    spyOn(SavedMessagesRepository, "upsert").mockResolvedValue({
      saved: fakeSaved({ remindAt: FUTURE }),
      inserted: false,
      previousReminderQueueMessageId: "remq_old",
    })
    spyOn(SavedMessagesRepository, "updateReminder").mockResolvedValue(fakeSaved({ remindAt: FUTURE }))
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const cancelSpy = spyOn(QueueRepository, "cancelById").mockResolvedValue(true)
    const insertSpy = spyOn(QueueRepository, "insert").mockResolvedValue({} as any)

    await service.save({ workspaceId: WORKSPACE_ID, userId: USER_ID, messageId: MESSAGE_ID, remindAt: FUTURE })

    expect(cancelSpy).toHaveBeenCalledWith(expect.anything(), "remq_old")
    expect(insertSpy).toHaveBeenCalledTimes(1)
    const [, insertParams] = insertSpy.mock.calls[0]!
    expect(insertParams).toMatchObject({ queueName: "saved.reminder_fire" })
    expect(insertParams.processAfter).toEqual(FUTURE)
  })

  it("markDone cancels a pending reminder when one exists", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved({ reminderQueueMessageId: "remq_pending" }))
    spyOn(SavedMessagesRepository, "updateStatus").mockResolvedValue(
      fakeSaved({ status: SavedStatuses.DONE, statusChangedAt: FUTURE })
    )
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const cancelSpy = spyOn(QueueRepository, "cancelById").mockResolvedValue(true)

    await service.updateStatus({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      savedId: SAVED_ID,
      status: SavedStatuses.DONE,
    })

    expect(cancelSpy).toHaveBeenCalledWith(expect.anything(), "remq_pending")
  })
})

describe("SavedMessagesService.markReminderFired", () => {
  afterEach(() => mock.restore())

  const params = { workspaceId: WORKSPACE_ID, userId: USER_ID, savedId: SAVED_ID }

  it("emits saved_reminder:fired when the row is still pending", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved())
    const markSpy = spyOn(SavedMessagesRepository, "markReminderSent").mockResolvedValue(
      fakeSaved({ reminderSentAt: NOW })
    )
    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.markReminderFired(params)

    expect(result.fired).toBe(true)
    expect(markSpy.mock.calls.map((c) => c.slice(1, 3))).toEqual([[WORKSPACE_ID, SAVED_ID]])
    expect(viewModule.resolveSavedView).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      USER_ID,
      expect.anything()
    )
    expect(outboxSpy).toHaveBeenCalledWith(
      expect.anything(),
      "saved_reminder:fired",
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        targetUserId: USER_ID,
        savedId: SAVED_ID,
        messageId: MESSAGE_ID,
        streamId: STREAM_ID,
      })
    )
  })

  it("no-ops when markReminderSent returns null (race with another worker)", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "findById").mockResolvedValue(fakeSaved())
    spyOn(SavedMessagesRepository, "markReminderSent").mockResolvedValue(null)
    const outboxSpy = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.markReminderFired(params)

    expect(result.fired).toBe(false)
    expect(outboxSpy).not.toHaveBeenCalled()
  })
})

describe("SavedMessagesService.list", () => {
  afterEach(() => mock.restore())

  it("requests limit+1 rows and sets nextCursor when there are more", async () => {
    const service = setupService()
    spyOn(SavedMessagesRepository, "listByUser").mockResolvedValue([
      fakeSaved({ id: "saved_a" }),
      fakeSaved({ id: "saved_b" }),
      fakeSaved({ id: "saved_c" }),
    ])

    const result = await service.list({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      status: SavedStatuses.SAVED,
      limit: 2,
    })

    expect(result.saved).toHaveLength(2)
    expect(result.nextCursor).toBe("saved_b")
  })
})
