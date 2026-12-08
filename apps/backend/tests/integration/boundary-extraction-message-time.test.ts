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
import {
  BoundaryExtractionService,
  ConversationRepository,
  type BoundaryExtractor,
  type ExtractionContext,
  type ExtractionResult,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost } from "../../src/features/memos"
import { sql } from "../../src/db"
import { userId, workspaceId, streamId, messageId } from "../../src/lib/id"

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
})
