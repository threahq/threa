/**
 * ConversationService.reassignMessage Integration Tests
 *
 * User corrections from the timeline conversation overlay: moving a message's
 * primary membership to another conversation must update both membership
 * arrays, record a conversation_feedback row (ground truth for the boundary
 * extractor), and emit outbox events for real-time delivery (INV-4, INV-7).
 */

import { describe, test, expect, beforeAll, afterAll, afterEach } from "bun:test"
import { Pool } from "pg"
import {
  deleteAllStreams,
  withTransaction,
  addTestMember,
  setupIsolatedTestDatabase,
  testMessageContent,
} from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { ConversationRepository } from "@threahq/memory"
import { ConversationService } from "../../src/features/conversations"
import { userId, workspaceId, streamId, messageId, conversationId } from "../../src/lib/id"

describe("ConversationService.reassignMessage", () => {
  let pool: Pool
  let cleanupDatabase: () => Promise<void>
  let service: ConversationService
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("conversation_reassign")
    pool = isolated.pool
    cleanupDatabase = isolated.cleanup

    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Test Workspace",
        slug: `test-ws-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "channel",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, testUserId)
    })

    service = new ConversationService(pool)
  }, 120_000)

  afterAll(async () => {
    await cleanupDatabase()
  }, 120_000)

  afterEach(async () => {
    await withTransaction(pool, async (client) => {
      await client.query("DELETE FROM outbox")
      await client.query("DELETE FROM conversation_feedback")
      await client.query("DELETE FROM conversations")
      await client.query("DELETE FROM messages")
      await deleteAllStreams(client, testStreamId)
    })
  })

  async function waitForBlockedStreamLock(): Promise<void> {
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const result = await pool.query<{ blocked: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%streams%'
        ) AS blocked
      `)
      if (result.rows[0]?.blocked) return
      await Bun.sleep(10)
    }
    throw new Error("Timed out waiting for production stream lock contention")
  }

  async function raceMessagePlacement(params: { messageId: string; invoke: () => Promise<unknown> }): Promise<unknown> {
    const archivedThreadId = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: archivedThreadId,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
        parentStreamId: testStreamId,
        rootStreamId: testStreamId,
      })
      await client.query("UPDATE streams SET archived_at = NOW() WHERE id = $1", [archivedThreadId])
    })

    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      await blocker.query("SELECT id FROM streams WHERE id = $1 FOR UPDATE", [testStreamId])
      const operation = params.invoke()
      await waitForBlockedStreamLock()
      await pool.query("UPDATE messages SET stream_id = $1 WHERE id = $2", [archivedThreadId, params.messageId])
      await blocker.query("COMMIT")
      return await operation
    } finally {
      await blocker.query("ROLLBACK").catch(() => {})
      blocker.release()
    }
  }

  /** Insert two conversations (A owning msg1+msg2, B owning msg0) in the shared test stream. */
  async function seedTwoConversations() {
    const convAId = conversationId()
    const convBId = conversationId()
    const msg0Id = messageId()
    const msg1Id = messageId()
    const msg2Id = messageId()

    await withTransaction(pool, async (client) => {
      for (const [id, seq, content] of [
        [msg0Id, 1, "Topic B opener"],
        [msg1Id, 2, "Topic A start"],
        [msg2Id, 3, "Ambiguous follow-up"],
      ] as const) {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id,
          streamId: testStreamId,
          sequence: BigInt(seq),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent(content),
        })
      }

      await ConversationRepository.insert(client, {
        id: convAId,
        streamId: testStreamId,
        workspaceId: testWorkspaceId,
        topicSummary: "Topic A",
      })
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convAId, msg1Id, testUserId)
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convAId, msg2Id, testUserId)

      await ConversationRepository.insert(client, {
        id: convBId,
        streamId: testStreamId,
        workspaceId: testWorkspaceId,
        topicSummary: "Topic B",
      })
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convBId, msg0Id, testUserId)
    })

    return { convAId, convBId, msg0Id, msg1Id, msg2Id }
  }

  test("moves primary membership and returns both updated conversations", async () => {
    const { convAId, convBId, msg2Id, msg0Id, msg1Id } = await seedTwoConversations()

    const result = await service.reassignMessage({
      workspaceId: testWorkspaceId,
      conversationId: convBId,
      messageId: msg2Id,
      userId: testUserId,
    })

    expect(result.conversation).toMatchObject({ id: convBId, messageIds: [msg0Id, msg2Id] })
    expect(result.previousConversation).toMatchObject({ id: convAId, messageIds: [msg1Id] })

    const convA = await withTransaction(pool, (client) =>
      ConversationRepository.findById(client, testWorkspaceId, convAId)
    )
    const convB = await withTransaction(pool, (client) =>
      ConversationRepository.findById(client, testWorkspaceId, convBId)
    )
    expect(convA?.messageIds).toEqual([msg1Id])
    expect(convB?.messageIds).toEqual([msg0Id, msg2Id])
  })

  test("assigns a message that has no primary conversation yet", async () => {
    const { convBId } = await seedTwoConversations()
    const orphanMsgId = messageId()

    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: orphanMsgId,
        streamId: testStreamId,
        sequence: BigInt(10),
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Not yet extracted"),
      })
    })

    const result = await service.reassignMessage({
      workspaceId: testWorkspaceId,
      conversationId: convBId,
      messageId: orphanMsgId,
      userId: testUserId,
    })

    expect(result.conversation.messageIds).toContain(orphanMsgId)
    expect(result.previousConversation).toBeNull()

    const events = await withTransaction(pool, async (client) => {
      const res = await client.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM outbox WHERE event_type = 'conversation:message_assigned'`
      )
      return res.rows
    })
    expect(events[0]?.payload).toMatchObject({
      messageId: orphanMsgId,
      conversationId: convBId,
      isPrimary: true,
      reason: "user_correction",
    })
  })

  test("rejects a message from a different root than the conversation", async () => {
    const { convBId } = await seedTwoConversations()
    const otherStreamId = streamId()
    const foreignMsgId = messageId()

    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: otherStreamId,
        workspaceId: testWorkspaceId,
        type: "channel",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, otherStreamId, testUserId)
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: foreignMsgId,
        streamId: otherStreamId,
        sequence: BigInt(1),
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Lives elsewhere"),
      })
    })

    await expect(
      service.reassignMessage({
        workspaceId: testWorkspaceId,
        conversationId: convBId,
        messageId: foreignMsgId,
        userId: testUserId,
      })
    ).rejects.toMatchObject({ code: "CONVERSATION_NOT_IN_ROOT" })
  })

  test("reassign retries stale placement and denies the archived current stream without mutation", async () => {
    const { convAId, convBId, msg2Id, msg0Id, msg1Id } = await seedTwoConversations()
    await expect(
      raceMessagePlacement({
        messageId: msg2Id,
        invoke: () =>
          service.reassignMessage({
            workspaceId: testWorkspaceId,
            conversationId: convBId,
            messageId: msg2Id,
            userId: testUserId,
          }),
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "STREAM_READ_ONLY",
      details: { reason: "archived" },
    })
    const rows = await pool.query("SELECT id, message_ids FROM conversations WHERE id = ANY($1) ORDER BY id", [
      [convAId, convBId],
    ])
    const effects = await pool.query(
      "SELECT (SELECT COUNT(*)::int FROM conversation_feedback) AS feedback, (SELECT COUNT(*)::int FROM outbox WHERE event_type LIKE 'conversation:%') AS outbox"
    )
    expect({ conversations: rows.rows, effects: effects.rows }).toEqual({
      conversations: expect.arrayContaining([
        expect.objectContaining({ id: convAId, message_ids: [msg1Id, msg2Id] }),
        expect.objectContaining({ id: convBId, message_ids: [msg0Id] }),
      ]),
      effects: [{ feedback: 0, outbox: 0 }],
    })
  }, 15_000)

  test("settle retries stale placement and denies the archived current stream without feedback or outbox", async () => {
    const { convAId, msg2Id } = await seedTwoConversations()
    await expect(
      raceMessagePlacement({
        messageId: msg2Id,
        invoke: () =>
          service.settleMessage({
            workspaceId: testWorkspaceId,
            conversationId: convAId,
            messageId: msg2Id,
            userId: testUserId,
          }),
      })
    ).rejects.toMatchObject({
      status: 403,
      code: "STREAM_READ_ONLY",
      details: { reason: "archived" },
    })
    const effects = await pool.query(
      "SELECT (SELECT COUNT(*)::int FROM conversation_feedback) AS feedback, (SELECT COUNT(*)::int FROM outbox WHERE event_type LIKE 'conversation:%') AS outbox"
    )
    expect(effects.rows).toEqual([{ feedback: 0, outbox: 0 }])
  }, 15_000)

  test("rejects a conversation from a different workspace", async () => {
    const { convBId, msg2Id } = await seedTwoConversations()

    await expect(
      service.reassignMessage({
        workspaceId: workspaceId(), // some other workspace
        conversationId: convBId,
        messageId: msg2Id,
        userId: testUserId,
      })
    ).rejects.toMatchObject({ code: "CONVERSATION_NOT_FOUND" })
  })
})
