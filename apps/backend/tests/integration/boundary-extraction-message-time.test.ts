/**
 * Placement reads history as of the placed message's own time: a backfill, whose
 * whole page is stored before anything is placed, must look to the extractor as
 * it looked when each message was sent. Real schema (INV-68).
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember, setupIsolatedTestDatabase, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository, StreamMemberRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { ConversationService } from "../../src/features/conversations"
import {
  BoundaryExtractionService,
  ConversationRepository,
  MessageConversationStateRepository,
  type BoundaryExtractor,
  type ExtractionContext,
  type ExtractionResult,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost } from "../../src/features/memos"
import { sql } from "../../src/db"
import { userId, workspaceId, streamId, messageId, conversationId } from "../../src/lib/id"

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** Opens a new conversation, or joins the conversation it is told to, read from the context it was shown. */
class RecordingExtractor implements BoundaryExtractor {
  readonly contexts = new Map<string, ExtractionContext>()
  /** New message id → the earlier message whose conversation it joins. */
  readonly joins = new Map<string, string>()
  /** New message id → a conversation it joins whatever the context showed. */
  readonly forced = new Map<string, string>()
  /** New message id → another message it asks to pull into the conversation it opens. */
  readonly pulls = new Map<string, string>()

  async extract(context: ExtractionContext): Promise<ExtractionResult> {
    const id = context.newMessage.id
    this.contexts.set(id, context)
    const joinVia = this.joins.get(id)
    const target =
      this.forced.get(id) ??
      (joinVia ? context.activeConversations.find((c) => c.contextMessageIds.includes(joinVia))?.id : undefined)
    return {
      assignments: [{ conversationId: target ?? null, isPrimary: true }],
      newConversationTopic: target ? undefined : `Topic of ${id}`,
      reassignments: this.pulls.has(id)
        ? [{ messageId: this.pulls.get(id)!, toConversationId: null, reason: "same topic" }]
        : undefined,
      confidence: 0.95,
    }
  }
}

describe("placement at the message's own time", () => {
  const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })
  let pool: Pool
  let cleanupDatabase: () => Promise<void>
  let extractor: RecordingExtractor
  let service: BoundaryExtractionService
  let conversationService: ConversationService
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string
  let seq = 1n

  const store = async (text: string, createdAt: Date, inStreamId = testStreamId) => {
    const id = messageId()
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id,
        streamId: inStreamId,
        sequence: seq++,
        authorId: testUserId,
        authorType: "user",
        createdAt,
        ...testMessageContent(text),
      })
    })
    return id
  }

  const sentAt = async (id: string) => (await MessageRepository.findById(pool, testWorkspaceId, id))!.createdAt
  const activityOf = async (id: string) =>
    (await ConversationRepository.findById(pool, testWorkspaceId, id))!.lastActivityAt
  const place = (id: string, inStreamId = testStreamId) => service.processMessage(id, inStreamId, testWorkspaceId)

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("placement_message_time")
    pool = isolated.pool
    cleanupDatabase = isolated.cleanup
    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Message Time Workspace",
        slug: `message-time-ws-${testWorkspaceId}`,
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

    conversationService = new ConversationService(pool)
  }, 120_000)

  beforeEach(() => {
    extractor = new RecordingExtractor()
    service = new BoundaryExtractionService(pool, extractor, memoryHost)
  })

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
  })

  test("a backfilled message is shown no later message, and each candidate is last active at its newest message", async () => {
    const start = Date.now() - 20 * DAY
    const first = await store("Release checklist for the spring build", new Date(start))
    const second = await store("Checklist item: rotate the signing key", new Date(start + 3 * HOUR))
    const third = await store("Unrelated: office plants need water", new Date(start + DAY))
    const middle = await store("Back on the release: signing key rotated", new Date(start + DAY + 2 * HOUR))
    await store("Release shipped", new Date(start + 2 * DAY))
    await store("Retro notes for the release", new Date(start + 3 * DAY))
    extractor.joins.set(second, first)

    for (const id of [first, second, third, middle]) await place(id)

    const firstConversation = (await ConversationRepository.findPrimaryByMessageId(pool, testWorkspaceId, first))!
    const thirdConversation = (await ConversationRepository.findPrimaryByMessageId(pool, testWorkspaceId, third))!
    const context = extractor.contexts.get(middle)!
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)
    expect({
      shown: context.recentMessages.map((m) => m.id),
      candidates: context.activeConversations.map((c) => ({ id: c.id, lastActivityAt: c.lastActivityAt })).sort(byId),
    }).toEqual({
      shown: [first, second, third, middle],
      candidates: [
        { id: firstConversation.id, lastActivityAt: await sentAt(second) },
        { id: thirdConversation.id, lastActivityAt: await sentAt(third) },
      ].sort(byId),
    })
  })

  test("a live message sent seconds after the one being placed is still shown", async () => {
    const now = Date.now()
    const placed = await store("Can someone review the migration?", new Date(now - 30_000))
    const followUp = await store("It is the one adding the index", new Date(now - 10_000))

    await place(placed)

    expect(extractor.contexts.get(placed)!.recentMessages.map((m) => m.id)).toEqual([placed, followUp])
  })

  test("a backfilled message is shown a nearby thread's earlier replies when later ones would fill the thread window", async () => {
    const start = Date.now() - 12 * DAY
    const anchor = await store("Anyone seen the invoice export fail?", new Date(start))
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
        parentAnchorId: anchor,
        rootStreamId: testStreamId,
      })
      await client.query(sql`UPDATE streams SET reply_count = 8 WHERE id = ${threadId}`)
    })
    const earlier = [
      await store("Yes, since this morning", new Date(start + 10 * 60_000), threadId),
      await store("Looking into it", new Date(start + 20 * 60_000), threadId),
    ]
    const post = await store("Lunch order goes in at noon", new Date(start + HOUR))
    for (let i = 0; i < 6; i++) {
      await store(`Export follow-up ${i}: ${"x".repeat(1000)}`, new Date(start + (2 + i) * HOUR), threadId)
    }
    await place(anchor)

    await place(post)

    expect(extractor.contexts.get(post)!.recentMessages.map((m) => m.id)).toEqual([anchor, post, ...earlier])
  })

  test("a thread reply sets its conversation's activity to the reply's time", async () => {
    const start = Date.now() - 10 * DAY
    const anchor = await store("Who owns the billing dashboard?", new Date(start))
    const anchorConversation = (await place(anchor))!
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
        parentAnchorId: anchor,
        rootStreamId: testStreamId,
      })
    })
    const reply = await store("The payments team does", new Date(start + 5 * HOUR), threadId)

    const placedIn = await place(reply, threadId)

    expect({ conversationId: placedIn!.id, lastActivityAt: await activityOf(anchorConversation.id) }).toEqual({
      conversationId: anchorConversation.id,
      lastActivityAt: await sentAt(reply),
    })
  })

  test("an older message placed after a newer one in the same conversation leaves activity at the newer time", async () => {
    const start = Date.now() - 5 * DAY
    const older = await store("Draft agenda for the offsite", new Date(start))
    const newer = await store("Agenda: add a session on hiring", new Date(start + 2 * HOUR))
    const conversation = (await place(newer))!
    extractor.forced.set(older, conversation.id)

    await place(older)

    expect({
      members: (await ConversationRepository.findById(pool, testWorkspaceId, conversation.id))!.messageIds.sort(),
      lastActivityAt: await activityOf(conversation.id),
    }).toEqual({ members: [older, newer].sort(), lastActivityAt: await sentAt(newer) })
  })

  test("a later message hidden from the model is neither settled nor moved by it", async () => {
    const now = Date.now()
    const placed = await store("Deploy is blocked on the flaky test", new Date(now - 5 * 60_000))
    const hidden = await store("Unblocked, the test passes now", new Date(now - 3 * 60_000))
    const provisionalId = conversationId()
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id: provisionalId,
        streamId: testStreamId,
        workspaceId: testWorkspaceId,
        topicSummary: "Send-time guess",
      })
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, provisionalId, hidden, testUserId)
      await MessageConversationStateRepository.insertSettling(client, {
        messageId: hidden,
        workspaceId: testWorkspaceId,
        streamId: testStreamId,
        conversationId: provisionalId,
      })
    })
    extractor.pulls.set(placed, hidden)

    await place(placed)

    const row = await MessageConversationStateRepository.findByMessageId(pool, testWorkspaceId, hidden)
    expect({
      shown: extractor.contexts.get(placed)!.recentMessages.map((m) => m.id),
      hiddenRow: { state: row?.state, conversationId: row?.conversationId },
    }).toEqual({
      shown: [placed],
      hiddenRow: { state: "settling", conversationId: provisionalId },
    })
  })

  test("a person moving a backfilled message stamps the wall clock on both conversations", async () => {
    const start = Date.now() - 15 * DAY
    const first = await store("Quarterly numbers are in", new Date(start))
    const second = await store("Separate topic: new laptop policy", new Date(start + 4 * HOUR))
    const source = (await place(first))!
    const target = (await place(second))!
    const before = await MessageConversationStateRepository.now(pool)

    await conversationService.reassignMessage({
      workspaceId: testWorkspaceId,
      conversationId: target.id,
      messageId: first,
      userId: testUserId,
    })

    expect({
      sourceAtWallClock: (await activityOf(source.id)) >= before,
      targetAtWallClock: (await activityOf(target.id)) >= before,
    }).toEqual({ sourceAtWallClock: true, targetAtWallClock: true })
  })
})
