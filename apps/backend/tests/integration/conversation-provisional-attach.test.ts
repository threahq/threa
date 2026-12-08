/**
 * Send-time provisional conversation attach: an UNDECLARED human message joins
 * the stream's most recent conversation in the send transaction, marked
 * settling, so the board sees it before the debounced extractor runs — and the
 * extractor can still overturn it. Real schema (INV-68).
 */

import { describe, test, expect, beforeAll, afterAll, afterEach, spyOn } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember, setupIsolatedTestDatabase, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import {
  ConversationRepository,
  MessageConversationStateRepository,
  BoundaryExtractionService,
  PROVISIONAL_ATTACH_WINDOW_MINUTES,
  createConversationAssigner,
  type BoundaryExtractor,
  type ExtractionContext,
  type ExtractionResult,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost } from "../../src/features/memos"
import { sql } from "../../src/db"
import { userId, workspaceId, streamId, conversationId } from "../../src/lib/id"

class StubExtractor implements BoundaryExtractor {
  next: ExtractionResult = {
    assignments: [{ conversationId: null, isPrimary: true }],
    newConversationTopic: "Topic",
    confidence: 0.9,
  }
  async extract(_context: ExtractionContext): Promise<ExtractionResult> {
    return this.next
  }
}

describe("provisional conversation attach", () => {
  const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })
  const conversationAssigner = createConversationAssigner(memoryHost)
  let pool: Pool
  let cleanupDatabase: () => Promise<void>
  let eventService: EventService
  let extractor: StubExtractor
  let extraction: BoundaryExtractionService
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string
  let scratchpadId: string
  let otherUserId: string

  const send = async (
    text: string,
    overrides: {
      streamId?: string
      authorId?: string
      authorType?: "user" | "persona"
      conversation?: { intent: "existing"; conversationId: string } | { intent: "newSubtopic" }
    } = {}
  ) => {
    return eventService.createMessageReturningConversationInternal({
      workspaceId: testWorkspaceId,
      streamId: overrides.streamId ?? testStreamId,
      authorId: overrides.authorId ?? testUserId,
      authorType: overrides.authorType ?? "user",
      ...testMessageContent(text),
      ...(overrides.conversation ? { conversation: overrides.conversation } : {}),
    })
  }

  const seedConversation = async (params: {
    streamId?: string
    messageIds?: string[]
    lastActivityAt?: string
    authorId?: string
  }) => {
    const id = conversationId()
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id,
        streamId: params.streamId ?? testStreamId,
        workspaceId: testWorkspaceId,
        topicSummary: "Seeded",
      })
      if (params.messageIds?.length) {
        for (const messageId of params.messageIds) {
          await ConversationRepository.addPrimaryMessage(
            client,
            testWorkspaceId,
            id,
            messageId,
            params.authorId ?? testUserId
          )
        }
      }
      if (params.lastActivityAt) {
        await client.query(sql`
          UPDATE conversations SET last_activity_at = NOW() - ${params.lastActivityAt}::interval WHERE id = ${id}
        `)
      }
    })
    return id
  }

  const settlingRow = async (id: string) => {
    const result = await pool.query(sql`SELECT * FROM message_conversation_state WHERE message_id = ${id}`)
    return result.rows[0] ?? null
  }

  const conversationUpdatedPayloads = async () => {
    const result = await pool.query<{
      payload: { conversationId: string; settlingMessageIds: string[] }
    }>(sql`SELECT payload FROM outbox WHERE event_type = 'conversation:updated'`)
    return result.rows.map((r) => r.payload)
  }

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("provisional_attach")
    pool = isolated.pool
    cleanupDatabase = isolated.cleanup
    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()
    scratchpadId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Provisional Workspace",
        slug: `provisional-ws-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      otherUserId = (await addTestMember(client, testWorkspaceId, userId())).id
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "channel",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, testStreamId, testUserId)
      await StreamRepository.insert(client, {
        id: scratchpadId,
        workspaceId: testWorkspaceId,
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, scratchpadId, testUserId)
    })

    eventService = new EventService(pool, conversationAssigner)
    extractor = new StubExtractor()
    extraction = new BoundaryExtractionService(pool, extractor, memoryHost)
  }, 120_000)

  afterAll(async () => {
    await cleanupDatabase()
  }, 120_000)

  afterEach(async () => {
    await withTransaction(pool, async (client) => {
      await client.query("DELETE FROM message_conversation_state")
      await client.query("DELETE FROM outbox")
      await client.query("DELETE FROM conversation_feedback")
      await client.query("DELETE FROM conversations")
      await client.query("DELETE FROM stream_events")
      await client.query("DELETE FROM messages")
      await client.query(sql`DELETE FROM streams WHERE type = 'thread'`)
    })
    extractor.next = {
      assignments: [{ conversationId: null, isPrimary: true }],
      newConversationTopic: "Topic",
      confidence: 0.9,
    }
  })

  test("an undeclared channel message joins the stream's recent conversation, settling, in the send transaction", async () => {
    const opener = await send("Opening message")
    const convId = await seedConversation({ messageIds: [opener.message.id] })
    await pool.query("DELETE FROM outbox")

    const sent = await send("Undeclared follow-up")

    const conversation = await ConversationRepository.findById(pool, testWorkspaceId, convId)
    const row = await settlingRow(sent.message.id)
    const intentRow = await pool.query<{ conversation_intent: string | null }>(
      sql`SELECT conversation_intent FROM messages WHERE id = ${sent.message.id}`
    )
    expect({
      returnedConversationId: sent.conversationId,
      memberIds: conversation!.messageIds,
      state: row?.state,
      rowConversationId: row?.conversation_id,
      intent: intentRow.rows[0]!.conversation_intent,
    }).toEqual({
      returnedConversationId: convId,
      memberIds: [opener.message.id, sent.message.id],
      state: "settling",
      rowConversationId: convId,
      intent: null,
    })

    // Activity bumped and the aggregate broadcast carries the settling member.
    expect(conversation!.lastActivityAt.getTime()).toBeGreaterThan(0)
    expect(await conversationUpdatedPayloads()).toContainEqual(
      expect.objectContaining({ conversationId: convId, settlingMessageIds: [sent.message.id] })
    )
  })

  describe("window measured on the injected clock", () => {
    const sendAt = async (clock: Date, text: string) => {
      const clocked = new EventService(pool, conversationAssigner, () => clock)
      return clocked.createMessageReturningConversationInternal({
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent(text),
      })
    }

    const seedOpenedConversation = async () => {
      const opener = await send("Opener")
      const convId = await seedConversation({ messageIds: [opener.message.id] })
      const seeded = await ConversationRepository.findById(pool, testWorkspaceId, convId)
      return { convId, lastActivityAt: seeded!.lastActivityAt }
    }

    test("a send past the window on the injected clock is not joined, whatever wall time says", async () => {
      const { lastActivityAt } = await seedOpenedConversation()

      const sent = await sendAt(
        new Date(lastActivityAt.getTime() + (PROVISIONAL_ATTACH_WINDOW_MINUTES + 1) * 60_000),
        "Long after"
      )

      expect({ returnedConversationId: sent.conversationId, settling: await settlingRow(sent.message.id) }).toEqual({
        returnedConversationId: undefined,
        settling: null,
      })
    })
  })

  test("should place an undeclared thread reply in the anchor message's conversation for good", async () => {
    const anchor = await send("Anchor message")
    const convId = await seedConversation({ messageIds: [anchor.message.id] })
    const threadId = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: threadId,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
        parentStreamId: testStreamId,
        parentAnchorId: anchor.message.id,
        rootStreamId: testStreamId,
      })
    })
    const extract = spyOn(extractor, "extract")

    const reply = await send("Thread reply", { streamId: threadId })
    const afterPass = await extraction.processMessage(reply.message.id, threadId, testWorkspaceId)

    const conversation = await ConversationRepository.findById(pool, testWorkspaceId, convId)
    expect({
      returnedConversationId: reply.conversationId,
      afterPassConversationId: afterPass?.id,
      memberIds: conversation!.messageIds,
      settling: await settlingRow(reply.message.id),
      extractCalls: extract.mock.calls.length,
    }).toEqual({
      returnedConversationId: convId,
      afterPassConversationId: convId,
      memberIds: [anchor.message.id, reply.message.id],
      settling: null,
      extractCalls: 0,
    })
    extract.mockRestore()
  })

  test("a send-time attach and a worker placement racing on an empty thread's first replies mint one conversation", async () => {
    const anchor = await send("Anchor message")
    const threadId = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: threadId,
        workspaceId: testWorkspaceId,
        type: "thread",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
        parentStreamId: testStreamId,
        parentAnchorId: anchor.message.id,
        rootStreamId: testStreamId,
      })
    })
    const unplaced = await new EventService(pool).createMessageReturningConversationInternal({
      workspaceId: testWorkspaceId,
      streamId: threadId,
      authorId: testUserId,
      authorType: "user",
      ...testMessageContent("First reply, placed by the worker"),
    })

    const lockWaiters = async (count: number) => {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const { rows } = await pool.query<{ waiting: number }>(`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `)
        if (rows[0]!.waiting >= count) return
        await Bun.sleep(10)
      }
      throw new Error(`Timed out waiting for ${count} placements to block`)
    }

    // Holding a SHARE lock on the table lets both placements read but blocks their inserts, so without the
    // thread-placement lock each reads an empty thread before the other's conversation lands.
    const blocker = await pool.connect()
    let placed: Awaited<ReturnType<typeof extraction.processMessage>>
    let sent: Awaited<ReturnType<typeof send>>
    try {
      await blocker.query("BEGIN")
      await blocker.query("LOCK TABLE conversations IN SHARE MODE")
      const placing = extraction.processMessage(unplaced.message.id, threadId, testWorkspaceId)
      await lockWaiters(1)
      const sending = send("Second reply, attached at send time", { streamId: threadId })
      await lockWaiters(2)
      await blocker.query("COMMIT")
      ;[placed, sent] = await Promise.all([placing, sending])
    } finally {
      blocker.release()
    }

    const conversations = await ConversationRepository.findByStream(pool, testWorkspaceId, threadId)
    expect({
      sentConversationId: sent.conversationId,
      conversations: conversations.map((c) => ({ id: c.id, memberIds: c.messageIds })),
    }).toEqual({
      sentConversationId: placed!.id,
      conversations: [{ id: placed!.id, memberIds: [unplaced.message.id, sent.message.id] }],
    })
  })

  test("the extractor overturns a provisional attach — membership, participants, the settling row and the events all move", async () => {
    const opener = await send("Opener", { authorId: otherUserId })
    const guessedConvId = await seedConversation({ messageIds: [opener.message.id], authorId: otherUserId })
    const otherConvId = await seedConversation({})

    const sent = await send("Actually a different topic")
    expect(sent.conversationId).toBe(guessedConvId)
    await pool.query("DELETE FROM outbox")

    extractor.next = {
      assignments: [{ conversationId: otherConvId, isPrimary: true }],
      confidence: 0.4,
    }
    const decided = await extraction.processMessage(sent.message.id, testStreamId, testWorkspaceId)

    const guessed = await ConversationRepository.findById(pool, testWorkspaceId, guessedConvId)
    const other = await ConversationRepository.findById(pool, testWorkspaceId, otherConvId)
    const row = await settlingRow(sent.message.id)
    expect({
      decidedConversationId: decided?.id,
      guessedMembers: guessed!.messageIds,
      guessedParticipants: guessed!.participantIds,
      otherMembers: other!.messageIds,
      rowConversationId: row?.conversation_id,
      state: row?.state,
    }).toEqual({
      decidedConversationId: otherConvId,
      guessedMembers: [opener.message.id],
      // The evicted author is gone; the remaining message's author stays.
      guessedParticipants: [otherUserId],
      otherMembers: [sent.message.id],
      rowConversationId: otherConvId,
      state: "settling",
    })

    // INV-23: the move is announced, and both sides' aggregates are refreshed.
    const reassigned = await pool.query<{ payload: Record<string, unknown> }>(
      sql`SELECT payload FROM outbox WHERE event_type = 'conversation:message_reassigned'`
    )
    expect(reassigned.rows.map((r) => r.payload)).toContainEqual(
      expect.objectContaining({
        messageId: sent.message.id,
        streamId: testStreamId,
        fromConversationId: guessedConvId,
        toConversationId: otherConvId,
      })
    )
    const updated = await conversationUpdatedPayloads()
    expect(updated).toContainEqual(expect.objectContaining({ conversationId: guessedConvId, settlingMessageIds: [] }))
    expect(updated).toContainEqual(
      expect.objectContaining({ conversationId: otherConvId, settlingMessageIds: [sent.message.id] })
    )
  })

  test("an overturn recomputes participants from the CURRENT source row, keeping a concurrently-attached author", async () => {
    const opener = await send("Opener")
    const guessedConvId = await seedConversation({ messageIds: [opener.message.id] })
    const otherConvId = await seedConversation({})

    const sent = await send("Provisionally attached")
    // Simulates a concurrent send landing in the source conversation after the
    // pass read its snapshot: a new author joins message_ids/participant_ids.
    const concurrent = await send("Concurrent send", { authorId: otherUserId })
    await withTransaction(pool, async (client) => {
      await ConversationRepository.addPrimaryMessage(
        client,
        testWorkspaceId,
        guessedConvId,
        concurrent.message.id,
        otherUserId
      )
    })

    extractor.next = { assignments: [{ conversationId: otherConvId, isPrimary: true }], confidence: 0.9 }
    await extraction.processMessage(sent.message.id, testStreamId, testWorkspaceId)

    const guessed = await ConversationRepository.findById(pool, testWorkspaceId, guessedConvId)
    expect({ members: guessed!.messageIds, participants: guessed!.participantIds.sort() }).toEqual({
      members: [opener.message.id, concurrent.message.id],
      participants: [testUserId, otherUserId].sort(),
    })
  })

  test("a failing provisional attach does not fail the send and leaves no partial writes", async () => {
    const opener = await send("Opener")
    const convId = await seedConversation({ messageIds: [opener.message.id] })

    const spy = spyOn(MessageConversationStateRepository, "insertSettling").mockImplementation(async () => {
      throw new Error("boom")
    })
    let sent: Awaited<ReturnType<typeof send>>
    try {
      sent = await send("Send must survive")
    } finally {
      spy.mockRestore()
    }

    const conversation = await ConversationRepository.findById(pool, testWorkspaceId, convId)
    const persisted = await pool.query(sql`SELECT id FROM messages WHERE id = ${sent!.message.id}`)
    expect({
      messagePersisted: persisted.rows.length,
      returnedConversationId: sent!.conversationId,
      // The membership write inside the failed block rolled back with it.
      memberIds: conversation!.messageIds,
      settling: await settlingRow(sent!.message.id),
    }).toEqual({
      messagePersisted: 1,
      returnedConversationId: undefined,
      memberIds: [opener.message.id],
      settling: null,
    })
  })
})
