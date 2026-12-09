/**
 * Boundary Extraction Service Integration Tests
 *
 * Tests verify:
 * 1. New message creates new conversation when extractor returns null conversationId
 * 2. New message joins existing conversation when extractor returns existing ID
 * 3. Completeness updates are applied to affected conversations
 * 4. Outbox events are emitted for new and updated conversations
 * 5. Participant is added to conversation
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, mock, spyOn } from "bun:test"
import { Pool } from "pg"
import { deleteAllStreams, withTransaction, addTestMember, seedCompletedLinkPreview } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamEventRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import {
  ConversationRepository,
  MessageConversationStateRepository,
  BoundaryExtractionService,
  type BoundaryExtractor,
  type ExtractionContext,
  type ExtractionResult,
  type SplitContext,
  type SplitProposal,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost } from "../../src/features/memos"
import { setupTestDatabase, testMessageContent } from "./setup"
import { sql } from "../../src/db"
import { userId, workspaceId, streamId, messageId, conversationId, eventId } from "../../src/lib/id"
import { ConversationStatuses } from "@threahq/types"
import { streamConnectionId } from "@threahq/backend-common"

/**
 * Stub extractor that returns configurable results and tracks calls.
 */
class StubBoundaryExtractor implements BoundaryExtractor {
  private nextResult: ExtractionResult = {
    assignments: [{ conversationId: null, isPrimary: true }],
    newConversationTopic: "Default topic",
    confidence: 0.8,
  }

  extractCallCount = 0
  lastContext: ExtractionContext | null = null

  setNextResult(result: ExtractionResult): void {
    this.nextResult = result
  }

  resetCallCount(): void {
    this.extractCallCount = 0
  }

  async extract(context: ExtractionContext): Promise<ExtractionResult> {
    this.extractCallCount++
    this.lastContext = context
    return this.nextResult
  }

  lastSplitContext: SplitContext | null = null

  async splitConversation(context: SplitContext): Promise<SplitProposal> {
    this.lastSplitContext = context
    return {
      groups: [{ title: "Whole", messageIds: context.messages.map((m) => m.id) }],
      confidence: 1,
      reasoning: null,
    }
  }
}

describe("BoundaryExtractionService", () => {
  let pool: Pool
  let service: BoundaryExtractionService
  let stubExtractor: StubBoundaryExtractor
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()

    // Create shared test data - use withTransaction (commits) not withTransaction (rolls back)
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
    })

    stubExtractor = new StubBoundaryExtractor()
    service = new BoundaryExtractionService(
      pool,
      stubExtractor,
      createThreaMemoryHost({ residency: unpinnedResidency })
    )
  })

  afterAll(async () => {
    await pool.end()
  })

  afterEach(async () => {
    // Clean up test data after each test
    await withTransaction(pool, async (client) => {
      // Clean up in reverse dependency order
      await client.query("DELETE FROM outbox")
      await client.query("DELETE FROM conversations")
      await client.query("DELETE FROM messages")
      await deleteAllStreams(client, testStreamId)
    })
  })

  beforeEach(() => {
    // Reset extractor to default behavior
    stubExtractor.setNextResult({
      assignments: [{ conversationId: null, isPrimary: true }],
      newConversationTopic: "Default topic",
      confidence: 0.8,
    })
    stubExtractor.resetCallCount()
  })

  async function countConversations(localStreamId: string): Promise<number> {
    const { rows } = await pool.query(
      sql`SELECT COUNT(*)::int AS n FROM conversations WHERE stream_id = ${localStreamId} AND workspace_id = ${testWorkspaceId}`
    )
    return rows[0].n
  }

  describe("processMessage", () => {
    test("creates new conversation when extractor returns null conversationId", async () => {
      const msgId = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: testStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Starting a new topic"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: null, isPrimary: true }],
        newConversationTopic: "Starting a new topic",
        confidence: 0.85,
      })

      const result = await service.processMessage(msgId, testStreamId, testWorkspaceId)

      expect(result).toMatchObject({
        messageIds: expect.arrayContaining([msgId]),
        participantIds: expect.arrayContaining([testUserId]),
        topicSummary: "Starting a new topic",
        confidence: 0.85,
        status: ConversationStatuses.ACTIVE,
      })
    })

    test("adds message to existing conversation when extractor returns conversationId", async () => {
      const existingConvId = conversationId()
      const msg1Id = messageId()
      const msg2Id = messageId()

      // Create existing conversation
      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: testStreamId,
          sequence: BigInt(10),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("First message"),
        })

        await ConversationRepository.insert(client, {
          id: existingConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Existing conversation",
        })

        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, existingConvId, msg1Id, testUserId)

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: testStreamId,
          sequence: BigInt(11),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Continuation of topic"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: existingConvId, isPrimary: true }],
        confidence: 0.9,
      })

      const result = await service.processMessage(msg2Id, testStreamId, testWorkspaceId)

      expect(result).not.toBeNull()
      expect(result?.id).toBe(existingConvId)
      expect(result?.messageIds).toContain(msg1Id)
      expect(result?.messageIds).toContain(msg2Id)
    })

    test("should keep a conversation active when a message lands in a resolved conversation and the extractor echoes resolved", async () => {
      const resolvedConvId = conversationId()
      const earlierId = messageId()
      const resumingId = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: earlierId,
          streamId: testStreamId,
          sequence: BigInt(20),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("We settled on Sunday for the upgrade"),
        })
        await ConversationRepository.insert(client, {
          id: resolvedConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Upgrade window",
          status: ConversationStatuses.RESOLVED,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, resolvedConvId, earlierId, testUserId)
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: resumingId,
          streamId: testStreamId,
          sequence: BigInt(21),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Actually, Sunday clashes with the release"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: resolvedConvId, isPrimary: true }],
        completenessUpdates: [{ conversationId: resolvedConvId, score: 5, status: ConversationStatuses.RESOLVED }],
        confidence: 0.9,
      })
      await service.processMessage(resumingId, testStreamId, testWorkspaceId)

      const conversation = await ConversationRepository.findById(pool, testWorkspaceId, resolvedConvId)
      expect({ status: conversation?.status, completenessScore: conversation?.completenessScore }).toEqual({
        status: ConversationStatuses.ACTIVE,
        completenessScore: 5,
      })
    })

    test("should leave a message in its declared conversation when the extractor would place it elsewhere", async () => {
      const declaredConvId = conversationId()
      const msgId = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: testStreamId,
          sequence: BigInt(20),
          authorId: testUserId,
          authorType: "user",
          conversationIntent: "existing",
          ...testMessageContent("Filed by the sender"),
        })
        await ConversationRepository.insert(client, {
          id: declaredConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Declared conversation",
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, declaredConvId, msgId, testUserId)
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: null, isPrimary: true }],
        newConversationTopic: "Extractor's own topic",
        confidence: 0.95,
      })

      const result = await service.processMessage(msgId, testStreamId, testWorkspaceId)

      expect({
        resultId: result?.id,
        extractCalls: stubExtractor.extractCallCount,
        conversations: await countConversations(testStreamId),
      }).toEqual({ resultId: declaredConvId, extractCalls: 0, conversations: 1 })
    })

    test("emits conversation:created outbox event for new conversation", async () => {
      const msgId = messageId()
      const localStreamId = streamId()

      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: localStreamId,
          workspaceId: testWorkspaceId,
          type: "scratchpad",
          visibility: "private",
          companionMode: "off",
          createdBy: testUserId,
        })

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: localStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("New conversation starter"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: null, isPrimary: true }],
        newConversationTopic: "New conversation starter",
        confidence: 0.75,
      })

      const result = await service.processMessage(msgId, localStreamId, testWorkspaceId)

      // Check outbox for the event
      const outboxEvents = await withTransaction(pool, async (client) => {
        const res = await client.query(
          `SELECT * FROM outbox WHERE event_type = 'conversation:created' AND payload->>'workspaceId' = $1 ORDER BY created_at DESC LIMIT 1`,
          [testWorkspaceId]
        )
        return res.rows
      })

      expect(outboxEvents.length).toBeGreaterThan(0)
      const payload = outboxEvents[0].payload
      expect(payload.streamId).toBe(localStreamId)
      expect(payload.conversation.id).toBe(result?.id)
      // Staleness fields should be present
      expect(typeof payload.conversation.temporalStaleness).toBe("number")
      expect(typeof payload.conversation.effectiveCompleteness).toBe("number")
    })
  })

  describe("multi-assignment", () => {
    test("cross-topic split: new message assigned as primary to a new conv AND secondary to an existing conv", async () => {
      // A message that opens a new topic but also references / belongs in
      // an earlier, related conversation. The extractor returns two
      // assignments — primary on a fresh conv, secondary on the existing one.
      const existingConvId = conversationId()
      const msg1Id = messageId()
      const msg2Id = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: testStreamId,
          sequence: BigInt(600),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Earlier topic A discussion"),
        })

        await ConversationRepository.insert(client, {
          id: existingConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Topic A",
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, existingConvId, msg1Id, testUserId)

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: testStreamId,
          sequence: BigInt(601),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Opening topic B, which also touches topic A"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [
          { conversationId: null, isPrimary: true },
          { conversationId: existingConvId, isPrimary: false },
        ],
        newConversationTopic: "Topic B",
        confidence: 0.82,
      })

      const result = await service.processMessage(msg2Id, testStreamId, testWorkspaceId)

      // Primary lands on the freshly created conv.
      expect(result).not.toBeNull()
      expect(result?.id).not.toBe(existingConvId)
      expect(result?.messageIds).toContain(msg2Id)
      expect(result?.secondaryMessageIds).not.toContain(msg2Id)

      // Existing conv picks up msg2 as a secondary, not a primary.
      const updatedExisting = await withTransaction(pool, async (client) => {
        return ConversationRepository.findById(client, testWorkspaceId, existingConvId)
      })
      expect(updatedExisting?.messageIds).toEqual([msg1Id])
      expect(updatedExisting?.secondaryMessageIds).toContain(msg2Id)

      // Two conversation:message_assigned events, one isPrimary=true, one isPrimary=false.
      const assignedEvents = await withTransaction(pool, async (client) => {
        const res = await client.query<{
          payload: { messageId: string; conversationId: string; isPrimary: boolean; reason: string }
        }>(`SELECT payload FROM outbox WHERE event_type = 'conversation:message_assigned' ORDER BY created_at ASC`)
        return res.rows.map((r) => r.payload)
      })
      const forMsg2 = assignedEvents.filter((e) => e.messageId === msg2Id)
      expect(forMsg2).toHaveLength(2)
      expect(forMsg2).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ conversationId: result?.id, isPrimary: true, reason: "initial" }),
          expect.objectContaining({ conversationId: existingConvId, isPrimary: false, reason: "secondary" }),
        ])
      )
    })

    /** A channel message `anchorId` with a thread under it holding one user reply. */
    async function seedMessageThread(params: { anchorText: string; replyText: string; sequence: bigint }) {
      const anchorId = messageId()
      const threadId = streamId()
      const replyId = messageId()
      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: anchorId,
          streamId: testStreamId,
          sequence: params.sequence,
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent(params.anchorText),
        })
        await StreamRepository.insert(client, {
          id: threadId,
          workspaceId: testWorkspaceId,
          type: "thread",
          visibility: "private",
          companionMode: "off",
          createdBy: testUserId,
          parentStreamId: testStreamId,
          parentAnchorId: anchorId,
          rootStreamId: testStreamId,
        })
        await StreamRepository.bumpThreadReplyCount(client, testWorkspaceId, threadId, 1)
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: replyId,
          streamId: threadId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent(params.replyText),
        })
      })
      return { anchorId, threadId, replyId }
    }

    test("should place a user's reply in a message-anchored thread in the anchor's conversation without the extractor", async () => {
      const { anchorId, threadId, replyId } = await seedMessageThread({
        anchorText: "Should we move the deploy to Thursday?",
        replyText: "Thursday works for me",
        sequence: BigInt(700),
      })
      const anchorConvId = conversationId()
      await withTransaction(pool, async (client) => {
        await ConversationRepository.insert(client, {
          id: anchorConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Deploy day",
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, anchorConvId, anchorId, testUserId)
      })

      const result = await service.processMessage(replyId, threadId, testWorkspaceId)

      const settling = await pool.query(sql`SELECT 1 FROM message_conversation_state WHERE message_id = ${replyId}`)
      const assigned = await pool.query<{ payload: { messageId: string; parentStreamId?: string; reason: string } }>(
        sql`SELECT payload FROM outbox WHERE event_type = 'conversation:message_assigned' AND payload->>'workspaceId' = ${testWorkspaceId}`
      )
      expect({
        conversationId: result?.id,
        memberIds: result?.messageIds,
        extractCalls: stubExtractor.extractCallCount,
        settlingRows: settling.rowCount,
        assigned: assigned.rows.map((r) => r.payload),
      }).toEqual({
        conversationId: anchorConvId,
        memberIds: [anchorId, replyId],
        extractCalls: 0,
        settlingRows: 0,
        assigned: [
          expect.objectContaining({ messageId: replyId, parentStreamId: testStreamId, reason: "thread_reply" }),
        ],
      })
    })

    test("should fold the thread's own conversation into the anchor's once the anchor is placed", async () => {
      const { anchorId, threadId, replyId } = await seedMessageThread({
        anchorText: "Who owns the backup rotation?",
        replyText: "I can take it this quarter",
        sequence: BigInt(730),
      })
      const threadConv = await service.processMessage(replyId, threadId, testWorkspaceId)

      const anchorConv = await service.processMessage(anchorId, testStreamId, testWorkspaceId)

      const reply = await ConversationRepository.findPrimaryByMessageId(pool, testWorkspaceId, replyId)
      const folded = await ConversationRepository.findById(pool, testWorkspaceId, threadConv!.id)
      const reassigned = await pool.query<{ payload: Record<string, unknown> }>(
        sql`SELECT payload FROM outbox WHERE event_type = 'conversation:message_reassigned' AND payload->>'workspaceId' = ${testWorkspaceId}`
      )
      expect({
        replyConversationId: reply?.id,
        folded: { status: folded?.status, memberIds: folded?.messageIds },
        reassigned: reassigned.rows.map((r) => r.payload),
      }).toEqual({
        replyConversationId: anchorConv!.id,
        folded: { status: ConversationStatuses.RESOLVED, memberIds: [] },
        reassigned: [
          expect.objectContaining({
            messageId: replyId,
            streamId: threadId,
            fromConversationId: threadConv!.id,
            toConversationId: anchorConv!.id,
            reason: "thread_follows_anchor",
          }),
        ],
      })
    })

    test("should move a thread's replies with its reassigned anchor, except a reply a human filed", async () => {
      const { anchorId, threadId, replyId } = await seedMessageThread({
        anchorText: "Postgres upgrade window?",
        replyText: "Sunday night is quietest",
        sequence: BigInt(741),
      })
      const filedReplyId = messageId()
      const openerId = messageId()
      const triggerId = messageId()
      const anchorConvId = conversationId()
      const targetConvId = conversationId()
      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: filedReplyId,
          streamId: threadId,
          sequence: BigInt(2),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Unrelated, but the CI cache is broken"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: openerId,
          streamId: testStreamId,
          sequence: BigInt(740),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Planning the database maintenance"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: triggerId,
          streamId: testStreamId,
          sequence: BigInt(742),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("So the upgrade is part of the maintenance plan"),
        })
        await ConversationRepository.insert(client, {
          id: anchorConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, anchorConvId, anchorId, testUserId)
        await ConversationRepository.insert(client, {
          id: targetConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, targetConvId, openerId, testUserId)
      })
      await service.processMessage(replyId, threadId, testWorkspaceId)
      await service.processMessage(filedReplyId, threadId, testWorkspaceId)
      await withTransaction(pool, async (client) => {
        await MessageConversationStateRepository.insertSettling(client, {
          messageId: filedReplyId,
          workspaceId: testWorkspaceId,
          streamId: threadId,
          conversationId: anchorConvId,
        })
        await MessageConversationStateRepository.settle(client, testWorkspaceId, [filedReplyId], "user")
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: targetConvId, isPrimary: true }],
        reassignments: [
          { messageId: anchorId, toConversationId: targetConvId, reason: "Part of the maintenance plan" },
        ],
        confidence: 0.9,
      })
      await service.processMessage(triggerId, testStreamId, testWorkspaceId)

      const primaries = await ConversationRepository.findPrimariesByMessageIds(pool, testWorkspaceId, [
        anchorId,
        replyId,
        filedReplyId,
      ])
      expect({
        anchor: primaries.get(anchorId)?.id,
        reply: primaries.get(replyId)?.id,
        filedReply: primaries.get(filedReplyId)?.id,
      }).toEqual({ anchor: targetConvId, reply: targetConvId, filedReply: anchorConvId })
    })

    /** A shared channel: a linked message, a thread under it, and a card-anchored thread outside the tree. */
    async function seedSharedChannel() {
      const sharedStreamId = streamId()
      const replyThreadStreamId = streamId()
      const cardThreadStreamId = streamId()
      const priorMsgId = messageId()
      const triggerMsgId = messageId()
      const threadReplyId = messageId()
      const cardThreadReplyId = messageId()
      const prUrl = "https://github.com/acme/private/pull/7"

      const cardEvent = await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: sharedStreamId,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })
        await client.query(
          sql`INSERT INTO stream_connections (workspace_id, id, role, state, stream_id, remote_workspace_id, remote_workspace_name, expires_at, revision)
              VALUES (${testWorkspaceId}, ${streamConnectionId()}, 'host', 'active', ${sharedStreamId}, ${workspaceId()}, 'Partner', NOW() + INTERVAL '1 day', 1)`
        )
        return StreamEventRepository.insert(client, {
          id: eventId(),
          workspaceId: testWorkspaceId,
          streamId: sharedStreamId,
          eventType: "delegation:created",
          payload: { delegationId: "dlg_x", title: "Do a thing", brief: "b", contextRefs: [] },
          actorId: testUserId,
          actorType: "user",
        })
      })

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: priorMsgId,
          streamId: sharedStreamId,
          sequence: cardEvent.sequence - 1n,
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Before the card"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: triggerMsgId,
          streamId: sharedStreamId,
          sequence: cardEvent.sequence + 1n,
          authorId: testUserId,
          authorType: "user",
          contentJson: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "see " },
                  { type: "channelLink", attrs: { id: testStreamId, slug: "outside" } },
                  { type: "text", text: ` per ${prUrl}` },
                ],
              },
            ],
          },
          contentMarkdown: `see [#outside](channel:${testStreamId}) per ${prUrl}`,
        })
        await seedCompletedLinkPreview(client, {
          workspaceId: testWorkspaceId,
          messageId: triggerMsgId,
          url: prUrl,
          title: "Rotate the prod password",
        })
        for (const [threadId, anchorId, replyId] of [
          [replyThreadStreamId, priorMsgId, threadReplyId],
          [cardThreadStreamId, cardEvent.id, cardThreadReplyId],
        ]) {
          await StreamRepository.insert(client, {
            id: threadId,
            workspaceId: testWorkspaceId,
            type: "thread",
            visibility: "private",
            companionMode: "off",
            createdBy: testUserId,
            parentStreamId: sharedStreamId,
            rootStreamId: sharedStreamId,
            parentAnchorId: anchorId,
          })
          await StreamRepository.bumpThreadReplyCount(client, testWorkspaceId, threadId, 1)
          await MessageRepository.insert(client, {
            workspaceId: testWorkspaceId,
            id: replyId,
            streamId: threadId,
            sequence: BigInt(1),
            authorId: testUserId,
            authorType: "user",
            ...testMessageContent("A reply"),
          })
        }
      })

      return { sharedStreamId, replyThreadStreamId, priorMsgId, triggerMsgId, threadReplyId, cardThreadReplyId }
    }

    test("should read the channel as its partner does when the channel is shared", async () => {
      const { sharedStreamId, priorMsgId, triggerMsgId, threadReplyId } = await seedSharedChannel()

      await service.processMessage(triggerMsgId, sharedStreamId, testWorkspaceId)

      expect({
        newMessage: stubExtractor.lastContext?.newMessage.contentMarkdown,
        recentMessageIds: stubExtractor.lastContext?.recentMessages.map((m) => m.id).toSorted(),
        linkPreviews: [...(stubExtractor.lastContext?.linkPreviewsByMessageId?.values() ?? [])].flat(),
      }).toEqual({
        newMessage: "see #outside per https://github.com/acme/private/pull/7",
        recentMessageIds: [priorMsgId, triggerMsgId, threadReplyId].toSorted(),
        linkPreviews: [],
      })
    })
  })

  describe("reassignment", () => {
    test("moves an earlier message to a different existing conversation without aborting the transaction", async () => {
      const convAId = conversationId()
      const convBId = conversationId()
      const msg0Id = messageId()
      const msg1Id = messageId()
      const msg2Id = messageId()
      const msg3Id = messageId()

      await withTransaction(pool, async (client) => {
        // msg0 anchors convB inside the surrounding-window so Phase 1 discovers
        // convB as a candidate target. Without this, the reassignment to convB
        // would fail the validUpdateTargets check and be silently skipped.
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg0Id,
          streamId: testStreamId,
          sequence: BigInt(299),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Topic B opener"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: testStreamId,
          sequence: BigInt(300),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Topic A start"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: testStreamId,
          sequence: BigInt(301),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Maybe topic A, maybe topic B"),
        })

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

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg3Id,
          streamId: testStreamId,
          sequence: BigInt(302),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Definitely topic B, and so was the ambiguous earlier one"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: convBId, isPrimary: true }],
        confidence: 0.9,
        reassignments: [
          {
            messageId: msg2Id,
            toConversationId: convBId,
            reason: "Earlier ambiguous message now clearly belongs to topic B",
            confidence: 0.85,
          },
        ],
      })

      const result = await service.processMessage(msg3Id, testStreamId, testWorkspaceId)

      expect(result?.id).toBe(convBId)
      expect(result?.messageIds).toEqual(expect.arrayContaining([msg2Id, msg3Id]))

      const convA = await withTransaction(pool, async (client) => {
        return ConversationRepository.findById(client, testWorkspaceId, convAId)
      })
      expect(convA?.messageIds).toEqual([msg1Id])
      expect(convA?.messageIds).not.toContain(msg2Id)
    })

    test("emits conversation:message_reassigned outbox event", async () => {
      const convAId = conversationId()
      const convBId = conversationId()
      const msg0Id = messageId()
      const msg1Id = messageId()
      const msg2Id = messageId()

      await withTransaction(pool, async (client) => {
        // msg0 anchors convB inside the surrounding-window so Phase 1 discovers
        // convB as a valid reassignment target.
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg0Id,
          streamId: testStreamId,
          sequence: BigInt(499),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Topic B opener"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: testStreamId,
          sequence: BigInt(500),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Was assigned to A"),
        })

        await ConversationRepository.insert(client, {
          id: convAId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convAId, msg1Id, testUserId)

        await ConversationRepository.insert(client, {
          id: convBId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convBId, msg0Id, testUserId)

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: testStreamId,
          sequence: BigInt(501),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("New message reveals msg1 belonged in B"),
        })
      })

      stubExtractor.setNextResult({
        assignments: [{ conversationId: convBId, isPrimary: true }],
        confidence: 0.9,
        reassignments: [
          {
            messageId: msg1Id,
            toConversationId: convBId,
            reason: "Belonged in B all along",
          },
        ],
      })

      await service.processMessage(msg2Id, testStreamId, testWorkspaceId)

      const reassignedEvents = await withTransaction(pool, async (client) => {
        const res = await client.query<{
          payload: { messageId: string; fromConversationId: string; toConversationId: string }
        }>(
          `SELECT payload FROM outbox WHERE event_type = 'conversation:message_reassigned' AND payload->>'workspaceId' = $1`,
          [testWorkspaceId]
        )
        return res.rows
      })

      expect(reassignedEvents.length).toBeGreaterThan(0)
      expect(reassignedEvents[0].payload).toMatchObject({
        messageId: msg1Id,
        fromConversationId: convAId,
        toConversationId: convBId,
      })
    })

    test("should keep a message with a declared conversation in place when the extractor proposes another", async () => {
      const convAId = conversationId()
      const convBId = conversationId()
      const openerId = messageId()
      const declaredId = messageId()
      const triggerId = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: openerId,
          streamId: testStreamId,
          sequence: BigInt(599),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Topic B opener"),
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: declaredId,
          streamId: testStreamId,
          sequence: BigInt(600),
          authorId: testUserId,
          authorType: "user",
          conversationIntent: "existing",
          ...testMessageContent("Filed into A by its author"),
        })
        await ConversationRepository.insert(client, {
          id: convAId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convAId, declaredId, testUserId)
        await ConversationRepository.insert(client, {
          id: convBId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convBId, openerId, testUserId)
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: triggerId,
          streamId: testStreamId,
          sequence: BigInt(601),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Topic B again, and the filed one looks like B too"),
        })
      })

      stubExtractor.setNextResult({ assignments: [{ conversationId: convBId, isPrimary: true }], confidence: 0.9 })
      const declaredResult = await service.processMessage(declaredId, testStreamId, testWorkspaceId)
      const afterTrigger = (
        await ConversationRepository.findPrimariesByMessageIds(pool, testWorkspaceId, [declaredId])
      ).get(declaredId)?.id

      stubExtractor.setNextResult({
        assignments: [{ conversationId: convBId, isPrimary: true }],
        confidence: 0.9,
        reassignments: [{ messageId: declaredId, toConversationId: convBId, reason: "Looks like topic B" }],
      })
      await service.processMessage(triggerId, testStreamId, testWorkspaceId)
      const afterReassignment = (
        await ConversationRepository.findPrimariesByMessageIds(pool, testWorkspaceId, [declaredId])
      ).get(declaredId)?.id

      expect({ declaredResult: declaredResult?.id, afterTrigger, afterReassignment }).toEqual({
        declaredResult: convAId,
        afterTrigger: convAId,
        afterReassignment: convAId,
      })
    })
  })

  describe("scratchpad handling", () => {
    test("creates single conversation for scratchpad and adds all messages to it", async () => {
      const localStreamId = streamId()
      const msg1Id = messageId()
      const msg2Id = messageId()
      const msg3Id = messageId()

      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: localStreamId,
          workspaceId: testWorkspaceId,
          type: "scratchpad",
          displayName: "My Notes",
          visibility: "private",
          companionMode: "off",
          createdBy: testUserId,
        })

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: localStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("First note"),
        })
      })

      // Process first message - creates conversation
      const result1 = await service.processMessage(msg1Id, localStreamId, testWorkspaceId)
      expect(result1).not.toBeNull()
      expect(result1?.messageIds).toContain(msg1Id)
      const conversationId1 = result1?.id

      // Add more messages
      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: localStreamId,
          sequence: BigInt(2),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Second note"),
        })

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg3Id,
          streamId: localStreamId,
          sequence: BigInt(3),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Third note"),
        })
      })

      // Process remaining messages - should add to same conversation
      const result2 = await service.processMessage(msg2Id, localStreamId, testWorkspaceId)
      const result3 = await service.processMessage(msg3Id, localStreamId, testWorkspaceId)

      // All results should reference the same conversation
      expect(result2?.id).toBe(conversationId1)
      expect(result3?.id).toBe(conversationId1)

      // Final conversation should contain all messages
      expect(result3?.messageIds).toContain(msg1Id)
      expect(result3?.messageIds).toContain(msg2Id)
      expect(result3?.messageIds).toContain(msg3Id)

      // Extractor should never have been called
      expect(stubExtractor.extractCallCount).toBe(0)
    })

    test("reuses and reactivates a sweep-faded scratchpad conversation instead of minting a second", async () => {
      const localStreamId = streamId()
      const msg1Id = messageId()
      const msg2Id = messageId()

      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: localStreamId,
          workspaceId: testWorkspaceId,
          type: "scratchpad",
          displayName: "Long-lived notes",
          visibility: "private",
          companionMode: "off",
          createdBy: testUserId,
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: localStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("First note"),
        })
      })

      const result1 = await service.processMessage(msg1Id, localStreamId, testWorkspaceId)
      const conversationId1 = result1!.id

      // The staleness sweep faded the scratchpad's conversation.
      await withTransaction(pool, async (client) => {
        await client.query(sql`UPDATE conversations SET status = 'stalled' WHERE id = ${conversationId1}`)
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: localStreamId,
          sequence: BigInt(2),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Back after a week"),
        })
      })

      const result2 = await service.processMessage(msg2Id, localStreamId, testWorkspaceId)

      // Same conversation, live again — never a second same-named card.
      expect(result2?.id).toBe(conversationId1)
      expect(result2?.status).toBe("active")
      expect(result2?.messageIds).toContain(msg2Id)
    })

    async function seedScratchpadWithConversation(): Promise<{ streamId: string; conversationId: string }> {
      const localStreamId = streamId()
      const msgId = messageId()
      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: localStreamId,
          workspaceId: testWorkspaceId,
          type: "scratchpad",
          displayName: "Notes",
          visibility: "private",
          companionMode: "off",
          createdBy: testUserId,
        })
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: localStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("First note"),
        })
      })
      const first = await service.processMessage(msgId, localStreamId, testWorkspaceId)
      return { streamId: localStreamId, conversationId: first!.id }
    }

    test("joins the conversation a concurrent pass created after this pass looked", async () => {
      const seeded = await seedScratchpadWithConversation()
      const msgId = messageId()
      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: seeded.streamId,
          sequence: BigInt(2),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Second note"),
        })
      })
      try {
        const realFindByStream = ConversationRepository.findByStream.bind(ConversationRepository)
        let lookups = 0
        spyOn(ConversationRepository, "findByStream").mockImplementation(async (...args) =>
          lookups++ === 0 ? [] : realFindByStream(...args)
        )

        const result = await service.processMessage(msgId, seeded.streamId, testWorkspaceId)

        expect({ id: result?.id, created: await countConversations(seeded.streamId) }).toEqual({
          id: seeded.conversationId,
          created: 1,
        })
      } finally {
        mock.restore()
      }
    })
  })
})
