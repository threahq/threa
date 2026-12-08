import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { withTransaction } from "./setup"
import {
  StreamService,
  StreamEventRepository,
  StreamMemberRepository,
  ReadStateRepository,
  usersReadThroughEffective,
} from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import { ActivityRepository, ActivityService } from "../../src/features/activity"
import { streamId, userId, workspaceId } from "../../src/lib/id"
import { deleteAllStreams, setupTestDatabase, testMessageContent } from "./setup"

describe("Unread Counts", () => {
  let pool: Pool
  let streamService: StreamService
  let eventService: EventService
  let activityService: ActivityService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    streamService = new StreamService(pool)
    eventService = new EventService(pool)
    activityService = new ActivityService({ pool })
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM user_activity")
    await pool.query("DELETE FROM reactions")
    await pool.query("DELETE FROM messages")
    await pool.query("DELETE FROM stream_events")
    await pool.query("DELETE FROM stream_sequences")
    await pool.query("DELETE FROM stream_read_state")
    await pool.query("DELETE FROM stream_members")
    await deleteAllStreams(pool)
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  describe("countUnreadByStreamBatch", () => {
    test("should return correct unread count when messages exist after lastReadEventId", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [testStreamId, testWorkspaceId, testUserId]
        )
        await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, testUserId)
      })

      // Create 3 messages
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Message 1"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Message 2"),
      })

      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Message 3"),
      })

      // Get the first event as last read
      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      const firstEventId = events[0].id

      // Should have 2 unread (messages 2 and 3)
      const counts = await streamService.getUnreadCounts(testWorkspaceId, [
        { streamId: testStreamId, memberId: testUserId, lastReadEventId: firstEventId },
      ])

      expect(counts.get(testStreamId)).toEqual({ unreadCount: 2, totalCount: 3 })
    })

    test("should not count user's own message as unread", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const authorId = userId()
      const otherUserId = userId()

      // Create a stream with two members
      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'channel', 'private', $3)`,
          [testStreamId, testWorkspaceId, authorId]
        )
        await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, authorId)
        await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, otherUserId)
      })

      // Author sends a message
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: authorId,
        authorType: "user",
        ...testMessageContent("Hello from author"),
      })

      // The author's read frontier should have advanced to include their own message
      const authorReadState = await ReadStateRepository.get(pool, testWorkspaceId, testStreamId, authorId)
      expect(authorReadState?.lastReadEventId).not.toBeNull()

      // Author should have 0 unread
      const authorCounts = await streamService.getUnreadCounts(testWorkspaceId, [
        { streamId: testStreamId, memberId: authorId, lastReadEventId: authorReadState!.lastReadEventId },
      ])
      expect(authorCounts.get(testStreamId)).toEqual({ unreadCount: 0, totalCount: 1 })

      // Other user should have 1 unread (no read-state row yet = never read)
      const otherReadState = await ReadStateRepository.get(pool, testWorkspaceId, testStreamId, otherUserId)
      expect(otherReadState).toBeNull()

      const otherCounts = await streamService.getUnreadCounts(testWorkspaceId, [
        { streamId: testStreamId, memberId: otherUserId, lastReadEventId: null },
      ])
      expect(otherCounts.get(testStreamId)).toEqual({ unreadCount: 1, totalCount: 1 })
    })

    test("should handle multiple streams in batch", async () => {
      const stream1 = streamId()
      const stream2 = streamId()
      const testWorkspaceId = workspaceId()
      const testUserId = userId()

      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [stream1, testWorkspaceId, testUserId]
        )
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [stream2, testWorkspaceId, testUserId]
        )
        await StreamMemberRepository.insert(client, testWorkspaceId, stream1, testUserId)
        await StreamMemberRepository.insert(client, testWorkspaceId, stream2, testUserId)
      })

      // Stream 1: 2 messages
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 1 - Message 1"),
      })
      await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: stream1,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Stream 1 - Message 2"),
      })

      // Stream 2: 3 messages
      for (let i = 1; i <= 3; i++) {
        await eventService.createMessage({
          workspaceId: testWorkspaceId,
          streamId: stream2,
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent(`Stream 2 - Message ${i}`),
        })
      }

      // Get first event from stream1, read all of stream2
      const events1 = await StreamEventRepository.list(pool, testWorkspaceId, stream1)
      const events2 = await StreamEventRepository.list(pool, testWorkspaceId, stream2)

      const counts = await streamService.getUnreadCounts(testWorkspaceId, [
        { streamId: stream1, memberId: testUserId, lastReadEventId: events1[0].id }, // Read 1, unread 1
        { streamId: stream2, memberId: testUserId, lastReadEventId: events2[2].id }, // Read all 3, unread 0
      ])

      expect(counts.get(stream1)).toEqual({ unreadCount: 1, totalCount: 2 })
      expect(counts.get(stream2)).toEqual({ unreadCount: 0, totalCount: 3 })
    })
  })

  describe("markAllAsRead", () => {
    test("should only affect streams in the specified workspace", async () => {
      const stream1 = streamId()
      const stream2 = streamId()
      const workspace1 = workspaceId()
      const workspace2 = workspaceId()
      const testUserId = userId()
      const otherUserId = userId()

      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [stream1, workspace1, testUserId]
        )
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)`,
          [stream2, workspace2, testUserId]
        )
        await StreamMemberRepository.insert(client, workspace1, stream1, testUserId)
        await StreamMemberRepository.insert(client, workspace2, stream2, testUserId)
        await StreamMemberRepository.insert(client, workspace1, stream1, otherUserId)
        await StreamMemberRepository.insert(client, workspace2, stream2, otherUserId)
      })

      // Add messages from another user so testUserId has unread messages
      await eventService.createMessage({
        workspaceId: workspace1,
        streamId: stream1,
        authorId: otherUserId,
        authorType: "user",
        ...testMessageContent("Workspace 1 message"),
      })
      await eventService.createMessage({
        workspaceId: workspace2,
        streamId: stream2,
        authorId: otherUserId,
        authorType: "user",
        ...testMessageContent("Workspace 2 message"),
      })

      // Mark all as read in workspace1 only
      const { updatedStreamIds } = await streamService.markAllAsRead(workspace1, testUserId)

      expect(updatedStreamIds).toHaveLength(1)
      expect(updatedStreamIds).toContain(stream1)
      expect(updatedStreamIds).not.toContain(stream2)

      // Stream2 should still have unread (otherUserId sent a message that testUserId hasn't read)
      const readState2 = await ReadStateRepository.get(pool, workspace2, stream2, testUserId)
      expect(readState2).toBeNull()
    })
  })

  describe("usersReadThroughEffective", () => {
    test("includes users at or past the target sequence, excludes behind / unread / dangling frontiers", async () => {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const atTarget = userId()
      const past = userId()
      const behind = userId()
      const unread = userId()
      const dangling = userId()

      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'channel', 'private', $3)`,
          [testStreamId, testWorkspaceId, atTarget]
        )
        for (const m of [atTarget, past, behind, unread, dangling]) {
          await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, m)
        }
      })

      // Three message events; the middle one is the target whose activity we'd born-read.
      for (const body of ["first", "target", "third"]) {
        await eventService.createMessage({
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          authorId: atTarget,
          authorType: "user",
          ...testMessageContent(body),
        })
      }

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      const [firstEvent, targetEvent, thirdEvent] = events

      await withTransaction(pool, async (client) => {
        await ReadStateRepository.set(client, testWorkspaceId, testStreamId, atTarget, targetEvent.id)
        await ReadStateRepository.set(client, testWorkspaceId, testStreamId, past, thirdEvent.id)
        await ReadStateRepository.set(client, testWorkspaceId, testStreamId, behind, firstEvent.id)
        await ReadStateRepository.set(client, testWorkspaceId, testStreamId, dangling, "evt_does_not_exist")
        // `unread` keeps no row (never read).
      })

      const result = await usersReadThroughEffective(
        pool,
        testWorkspaceId,
        testStreamId,
        [atTarget, past, behind, unread, dangling],
        targetEvent.sequence
      )

      // `atTarget` proves the >= boundary — a `>` would wrongly drop a reader sitting
      // exactly on the message; behind / unread / dangling are all excluded.
      expect(result).toEqual(new Set([atTarget, past]))
    })
  })

  // End-to-end coverage for the born-read insert path: a message notification
  // for a message the recipient has ALREADY read must land already read
  // (read_at set), so the read-time clear can't race ahead of the async row and
  // leave it stuck unread. Exercises the real service → repository UNNEST insert.
  describe("born-read activity insert", () => {
    async function setupDmWithMembers(): Promise<{
      testStreamId: string
      testWorkspaceId: string
      authorId: string
      readerId: string
    }> {
      const testStreamId = streamId()
      const testWorkspaceId = workspaceId()
      const authorId = userId()
      const readerId = userId()

      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'dm', 'private', $3)`,
          [testStreamId, testWorkspaceId, authorId]
        )
        await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, authorId)
        await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, readerId)
      })

      return { testStreamId, testWorkspaceId, authorId, readerId }
    }

    async function readActivityReadAt(userIdValue: string, messageIdValue: string): Promise<Date | null> {
      const result = await pool.query<{ read_at: Date | null }>(
        `SELECT read_at FROM user_activity WHERE user_id = $1 AND message_id = $2 AND activity_type = 'message'`,
        [userIdValue, messageIdValue]
      )
      expect(result.rows).toHaveLength(1)
      return result.rows[0].read_at
    }

    test("recipient who already read through the message gets a born-read row", async () => {
      const { testStreamId, testWorkspaceId, authorId, readerId } = await setupDmWithMembers()

      const message = await eventService.createMessage({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId,
        authorType: "user",
        ...testMessageContent("already read"),
      })

      const events = await StreamEventRepository.list(pool, testWorkspaceId, testStreamId)
      await streamService.markAsRead(testWorkspaceId, testStreamId, readerId, events[0].id)

      // A notification worker that resolved before the read can commit its stale unread insert afterward.
      await ActivityRepository.insertBatch(pool, {
        workspaceId: testWorkspaceId,
        userIds: [readerId],
        activityType: "message",
        streamId: testStreamId,
        messageId: message.id,
        actorId: authorId,
        actorType: "user",
      })

      const activities = await activityService.processMessageNotifications({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        messageId: message.id,
        actorId: authorId,
        actorType: "user",
        contentMarkdown: "already read",
        excludeUserIds: new Set(),
      })

      const readerRow = activities.find((a) => a.userId === readerId)
      expect(readerRow?.readAt).not.toBeNull()
      expect(await readActivityReadAt(readerId, message.id)).not.toBeNull()
    })
  })
})
