import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { withTransaction } from "./setup"
import { EventService, MessageRepository } from "../../src/features/messaging"
import { StreamEventRepository } from "../../src/features/streams"
import { eventId, streamId, userId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase, testMessageContent } from "./setup"

describe("Event Sourcing", () => {
  let pool: Pool
  let eventService: EventService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    eventService = new EventService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM reactions")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  describe("Message Creation", () => {
    test("should create event, projection, and outbox entry atomically", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const message = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Hello, world!"),
      })

      expect(message.id).toMatch(/^msg_/)
      expect(message).toMatchObject({
        streamId: testStreamId,
        authorId: testUserId,
        contentMarkdown: "Hello, world!",
        sequence: 1n,
      })

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)

      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        streamId: testStreamId,
        sequence: 1n,
        eventType: "message_created",
        actorId: testUserId,
        actorType: "user",
      })
      expect(events[0].payload).toMatchObject({
        messageId: message.id,
        contentMarkdown: "Hello, world!",
      })
    })

    test("should isolate sequences per stream", async () => {
      const stream1 = streamId()
      const stream2 = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 1 - First"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream2,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 2 - First"),
      })

      const msg1_2 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 1 - Second"),
      })

      const msg2_2 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream2,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 2 - Second"),
      })

      expect(msg1_2.sequence).toBe(2n)
      expect(msg2_2.sequence).toBe(2n)
    })
  })

  describe("Message Editing", () => {
    test("should create edit event and update projection", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const original = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Original content"),
      })

      const edited = await eventService.editMessageInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: original.id,
        ...testMessageContent("Edited content"),
        actorId: testUserId,
      })

      expect(edited).not.toBeNull()
      expect(edited!.contentMarkdown).toBe("Edited content")
      expect(edited!.editedAt).not.toBeNull()

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)

      expect(events).toHaveLength(2)
      expect(events[0].eventType).toBe("message_created")
      expect(events[1].eventType).toBe("message_edited")
      expect(events[1].payload).toMatchObject({
        messageId: original.id,
        contentMarkdown: "Edited content",
      })
    })
  })

  describe("Message Deletion", () => {
    test("should create delete event and soft-delete projection", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const message = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("To be deleted"),
      })

      const deleted = await eventService.deleteMessageInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: message.id,
        actorId: testUserId,
      })

      expect(deleted).not.toBeNull()
      expect(deleted!.deletedAt).not.toBeNull()

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)

      expect(events).toHaveLength(2)
      expect(events[1].eventType).toBe("message_deleted")
      expect(events[1].payload).toMatchObject({
        messageId: message.id,
      })
    })

    test("should exclude deleted messages from list queries", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const msg1 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Keep me"),
      })

      const msg2 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Delete me"),
      })

      await eventService.deleteMessageInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: msg2.id,
        actorId: testUserId,
      })

      const messages = await eventService.getMessages(testWorkspaceId, testStreamId)

      expect(messages).toHaveLength(1)
      expect(messages[0].id).toBe(msg1.id)
    })
  })

  describe("Reactions", () => {
    test("should add reaction event and update projection", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const message = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("React to me"),
      })

      const updated = await eventService.addReactionInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: message.id,
        emoji: "👍",
        userId: testUserId,
      })

      expect(updated).not.toBeNull()
      expect(updated!.message.reactions).toEqual({
        "👍": [testUserId],
      })

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      const reactionEvent = events.find((e) => e.eventType === "reaction_added")

      expect(reactionEvent).toBeDefined()
      expect(reactionEvent!.payload).toMatchObject({
        messageId: message.id,
        emoji: "👍",
        userId: testUserId,
      })
    })

    test("should remove reaction event and update projection", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const message = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("React then unreact"),
      })

      await eventService.addReactionInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: message.id,
        emoji: "👍",
        userId: testUserId,
      })

      const afterRemove = await eventService.removeReactionInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: message.id,
        emoji: "👍",
        userId: testUserId,
      })

      expect(afterRemove!.message.reactions["👍"]).toBeUndefined()

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      const eventTypes = events.map((e) => e.eventType)

      expect(eventTypes).toContain("reaction_added")
      expect(eventTypes).toContain("reaction_removed")
    })
  })

  describe("Event Listing", () => {
    test("should list events in sequence order", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("First"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Second"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Third"),
      })

      const events = await eventService.listEvents(testWorkspaceId, testStreamId)

      expect(events).toMatchObject([{ sequence: 1n }, { sequence: 2n }, { sequence: 3n }])
    })
  })

  describe("Broadcast sequence (INV-61)", () => {
    test("messages consume dense broadcast slots; edits, deletes, and reactions do not", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      const msg1 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("first"),
      })
      await eventService.editMessageInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: msg1.id,
        actorId: testUserId,
        ...testMessageContent("first (edited)"),
      })
      await eventService.addReactionInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: msg1.id,
        userId: testUserId,
        emoji: "👍",
      })
      const msg2 = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("second"),
      })
      await eventService.deleteMessageInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: msg2.id,
        actorId: testUserId,
      })

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      const byType = new Map(events.map((event) => [event.eventType, event]))

      expect(byType.get("message_edited")?.broadcastSequence).toBeNull()
      expect(byType.get("message_deleted")?.broadcastSequence).toBeNull()
      expect(byType.get("reaction_added")?.broadcastSequence).toBeNull()

      const messageEvents = events.filter((event) => event.eventType === "message_created")
      expect(messageEvents.map((event) => event.broadcastSequence)).toEqual([1n, 2n])
      expect(messageEvents[1].sequence > 2n).toBe(true)
    })

    test("another viewer's command events leave the visible broadcast chain dense", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const viewerA = userId()
      const viewerB = userId()

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: viewerA,
        authorType: "user",
        ...testMessageContent("before"),
      })
      await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        eventType: "command_dispatched",
        payload: { commandId: "cmd_1", command: "/recap" },
        actorId: viewerB,
        actorType: "user",
      })
      await StreamEventRepository.insert(pool, {
        id: eventId(),
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        eventType: "command_completed",
        payload: { commandId: "cmd_1" },
        actorId: viewerB,
        actorType: "user",
      })
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: viewerB,
        authorType: "user",
        ...testMessageContent("after"),
      })

      const viewerAEvents = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId, { viewerId: viewerA })
      expect(viewerAEvents.map((event) => event.eventType)).toEqual(["message_created", "message_created"])
      expect(viewerAEvents.map((event) => event.broadcastSequence)).toEqual([1n, 2n])
      expect(viewerAEvents[1].sequence - viewerAEvents[0].sequence > 1n).toBe(true)

      const viewerBEvents = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId, { viewerId: viewerB })
      const commandEvents = viewerBEvents.filter((event) => event.eventType === "command_dispatched")
      expect(commandEvents.map((event) => event.broadcastSequence)).toEqual([null])
    })

    test("insertMany assigns broadcast slots in list order, skipping non-broadcast types", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const memberA = userId()
      const memberB = userId()

      const events = await StreamEventRepository.insertMany(pool, [
        {
          id: eventId(),
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          eventType: "member_added",
          payload: {},
          actorId: memberA,
          actorType: "user",
        },
        {
          id: eventId(),
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          eventType: "reaction_added",
          payload: {},
          actorId: memberA,
          actorType: "user",
        },
        {
          id: eventId(),
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          eventType: "member_added",
          payload: {},
          actorId: memberB,
          actorType: "user",
        },
      ])

      expect(events.map((event) => [event.sequence, event.broadcastSequence])).toEqual([
        [1n, 1n],
        [2n, null],
        [3n, 2n],
      ])
    })
  })

  describe("Transaction Atomicity", () => {
    test("should rollback all changes on failure", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      try {
        await withTransaction(pool, async (client) => {
          await StreamEventRepository.insert(client, {
            id: "evt_test",
            workspaceId: testWorkspaceId,
            streamId: testStreamId,
            eventType: "message_created",
            payload: { messageId: "msg_test", content: "Test", contentFormat: "markdown" },
            actorId: testUserId,
            actorType: "user",
          })

          await MessageRepository.insert(client, {
            workspaceId: testWorkspaceId,
            id: "msg_test",
            streamId: testStreamId,
            sequence: 1n,
            authorId: testUserId,
            authorType: "user",
            ...testMessageContent("Test"),
          })

          throw new Error("Simulated failure")
        })
      } catch {}

      const survivors = await pool.query<{ source: string; id: string }>(
        `SELECT 'event' AS source, id FROM stream_events WHERE stream_id = $1
         UNION ALL
         SELECT 'message', id FROM messages WHERE stream_id = $1
         UNION ALL
         SELECT 'outbox', id::text FROM outbox WHERE payload->>'streamId' = $1`,
        [testStreamId]
      )

      expect(survivors.rows).toEqual([])
    })
  })
})
