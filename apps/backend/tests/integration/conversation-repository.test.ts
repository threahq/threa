/**
 * Conversation Repository Integration Tests
 *
 * Tests verify:
 * 1. CRUD operations work correctly
 * 2. Message and participant associations live in the arrays on the
 *    conversations row; addPrimaryMessage / addSecondaryMessage / etc maintain them.
 * 3. Status filtering works
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { MessageRepository } from "../../src/features/messaging"
import { ConversationRepository, MemoRepository } from "@threahq/memory"
import { ConversationBoardRepository } from "../../src/features/conversations"
import { sql } from "../../src/db"
import { setupTestDatabase, testMessageContent } from "./setup"
import { userId, workspaceId, streamId, messageId, conversationId, memoId } from "../../src/lib/id"
import { ConversationStatuses } from "@threahq/types"

describe("ConversationRepository", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()

    // Create shared test data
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
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("insert", () => {
    test("creates conversation with all fields and derives messageIds/participantIds from assignments", async () => {
      const convId = conversationId()
      const msgId = messageId()

      const conversation = await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: testStreamId,
          sequence: BigInt(1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Test message"),
        })

        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Discussion about testing",
          topicSummarySource: "generated",
          completenessScore: 3,
          confidence: 0.85,
          status: ConversationStatuses.ACTIVE,
        })

        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msgId, testUserId)

        return ConversationRepository.findById(client, testWorkspaceId, convId)
      })

      expect(conversation).toMatchObject({
        id: convId,
        messageIds: [msgId],
        participantIds: [testUserId],
        topicSummary: "Discussion about testing",
        completenessScore: 3,
        confidence: 0.85,
        status: ConversationStatuses.ACTIVE,
      })
    })
  })

  describe("findByWorkspaceForViewer — board lenses", () => {
    // A public channel so the viewer reads these without a stream_members row
    // (INV-62), keeping the lens filter — not access — the thing under test.
    let lensStreamId: string
    let activeConv: string
    let stalledConv: string
    let idleIncompleteConv: string
    let idleCompleteConv: string
    let resolvedIdleConv: string
    let decisionConv: string
    let archivedMemoConv: string
    let seq = 1

    async function seedConversation(
      client: Parameters<typeof ConversationRepository.insert>[0],
      opts: { status?: (typeof ConversationStatuses)[keyof typeof ConversationStatuses]; completenessScore?: number }
    ): Promise<string> {
      const convId = conversationId()
      const msgId = messageId()
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: msgId,
        streamId: lensStreamId,
        sequence: BigInt(seq++),
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Lens message"),
      })
      await ConversationRepository.insert(client, {
        id: convId,
        streamId: lensStreamId,
        workspaceId: testWorkspaceId,
        status: opts.status,
        completenessScore: opts.completenessScore,
      })
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msgId, testUserId)
      return convId
    }

    beforeAll(async () => {
      lensStreamId = streamId()
      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: lensStreamId,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })
        activeConv = await seedConversation(client, { status: ConversationStatuses.ACTIVE, completenessScore: 5 })
        stalledConv = await seedConversation(client, { status: ConversationStatuses.STALLED, completenessScore: 5 })
        idleIncompleteConv = await seedConversation(client, {
          status: ConversationStatuses.ACTIVE,
          completenessScore: 2,
        })
        idleCompleteConv = await seedConversation(client, { status: ConversationStatuses.ACTIVE, completenessScore: 7 })
        // Resolved but idle + low-score: done, so it must NOT read as a loose end.
        resolvedIdleConv = await seedConversation(client, {
          status: ConversationStatuses.RESOLVED,
          completenessScore: 2,
        })
        decisionConv = await seedConversation(client, { status: ConversationStatuses.ACTIVE, completenessScore: 5 })
        archivedMemoConv = await seedConversation(client, { status: ConversationStatuses.ACTIVE, completenessScore: 5 })

        // A captured memo makes decisionConv a member of the Decisions lens.
        await MemoRepository.insert(client, {
          id: memoId(),
          workspaceId: testWorkspaceId,
          memoType: "conversation",
          sourceConversationId: decisionConv,
          title: "A decision",
          abstract: "What got settled.",
          keyPoints: [],
          sourceMessageIds: [],
          participantIds: [testUserId],
          knowledgeType: "decision",
          tags: [],
          status: "active",
        })
        // An archived memo is no longer captured knowledge — its conversation must
        // drop off the Decisions lens.
        await MemoRepository.insert(client, {
          id: memoId(),
          workspaceId: testWorkspaceId,
          memoType: "conversation",
          sourceConversationId: archivedMemoConv,
          title: "An archived note",
          abstract: "No longer active.",
          keyPoints: [],
          sourceMessageIds: [],
          participantIds: [testUserId],
          knowledgeType: "decision",
          tags: [],
          status: "archived",
        })
      })
      // Backdate the "idle" conversations past the staleness window; the fresh ones
      // keep their insert-time `last_activity_at` (≈ now).
      await pool.query(`UPDATE conversations SET last_activity_at = NOW() - INTERVAL '20 hours' WHERE id = ANY($1)`, [
        [idleIncompleteConv, idleCompleteConv, resolvedIdleConv],
      ])
    })

    test("mine lens keeps only the viewer's own conversations", async () => {
      const all = await ConversationBoardRepository.findByWorkspaceForViewer(pool, testWorkspaceId, testUserId, {
        lens: "all",
        limit: 100,
      })
      const rows = await ConversationBoardRepository.findByWorkspaceForViewer(pool, testWorkspaceId, testUserId, {
        lens: "mine",
        limit: 100,
      })
      const ids = new Set(rows.map((r) => r.id))
      // Every seeded conversation lists the test user as a participant.
      for (const id of [activeConv, stalledConv, decisionConv]) expect(ids.has(id)).toBe(true)

      const stranger = await ConversationBoardRepository.findByWorkspaceForViewer(
        pool,
        testWorkspaceId,
        "usr_not_a_member",
        {
          lens: "mine",
          limit: 100,
        }
      )
      expect(stranger.map((r) => r.id)).toEqual([])
      // The stranger CAN read the public channel — `mine` is what empties it, not access.
      const strangerAll = await ConversationBoardRepository.findByWorkspaceForViewer(
        pool,
        testWorkspaceId,
        "usr_not_a_member",
        { lens: "all", limit: 100 }
      )
      expect(strangerAll.map((r) => r.id)).toEqual(all.map((r) => r.id))
    })
  })

  describe("findByWorkspaceForViewer — stream scope", () => {
    let scopedChannelId: string
    let otherChannelId: string
    let threadId: string
    let channelConv: string
    let threadConv: string
    let otherConv: string

    async function seedScopedConversation(
      client: Parameters<typeof ConversationRepository.insert>[0],
      convStreamId: string,
      sequence: number
    ): Promise<string> {
      const convId = conversationId()
      const msgId = messageId()
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: msgId,
        streamId: convStreamId,
        sequence: BigInt(sequence),
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("Scope message"),
      })
      await ConversationRepository.insert(client, {
        id: convId,
        streamId: convStreamId,
        workspaceId: testWorkspaceId,
      })
      await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msgId, testUserId)
      return convId
    }

    beforeAll(async () => {
      scopedChannelId = streamId()
      otherChannelId = streamId()
      threadId = streamId()
      await withTransaction(pool, async (client) => {
        for (const id of [scopedChannelId, otherChannelId]) {
          await StreamRepository.insert(client, {
            id,
            workspaceId: testWorkspaceId,
            type: "channel",
            visibility: "public",
            companionMode: "off",
            createdBy: testUserId,
          })
        }
        channelConv = await seedScopedConversation(client, scopedChannelId, 1)
        // A thread under the scoped channel: its conversation is thread-anchored,
        // and must still match the CHANNEL's scope via the root rule.
        const parentMsgId = messageId()
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: parentMsgId,
          streamId: scopedChannelId,
          sequence: BigInt(2),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Thread parent"),
        })
        await StreamRepository.insert(client, {
          id: threadId,
          workspaceId: testWorkspaceId,
          type: "thread",
          parentStreamId: scopedChannelId,
          parentAnchorId: parentMsgId,
          rootStreamId: scopedChannelId,
          companionMode: "off",
          createdBy: testUserId,
        })
        threadConv = await seedScopedConversation(client, threadId, 1)
        otherConv = await seedScopedConversation(client, otherChannelId, 1)
      })
    })

    test("scope keeps the channel's conversations — including thread-anchored ones — and drops the rest", async () => {
      const rows = await ConversationBoardRepository.findByWorkspaceForViewer(pool, testWorkspaceId, testUserId, {
        scopeStreamIds: [scopedChannelId],
        limit: 100,
      })
      const ids = new Set(rows.map((r) => r.id))
      expect(ids.has(channelConv)).toBe(true)
      expect(ids.has(threadConv)).toBe(true)
      expect(ids.has(otherConv)).toBe(false)
    })

    test("type scope matches by ROOT type — a thread-anchored conversation counts as its channel", async () => {
      const rows = await ConversationBoardRepository.findByWorkspaceForViewer(pool, testWorkspaceId, testUserId, {
        scopeStreamTypes: ["channel"],
        limit: 100,
      })
      const ids = new Set(rows.map((r) => r.id))
      expect(ids.has(channelConv)).toBe(true)
      // Anchored in a thread, but its root is a channel — must match.
      expect(ids.has(threadConv)).toBe(true)
    })
  })

  describe("findByWorkspaceForViewer — keyset paging", () => {
    test("should return every conversation across pages when two share a millisecond of last_activity_at", async () => {
      const pageStreamId = streamId()
      const convIds = [conversationId(), conversationId()]
      await withTransaction(pool, async (client) => {
        await StreamRepository.insert(client, {
          id: pageStreamId,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility: "public",
          companionMode: "off",
          createdBy: testUserId,
        })
        for (const [index, convId] of convIds.entries()) {
          const msgId = messageId()
          await MessageRepository.insert(client, {
            workspaceId: testWorkspaceId,
            id: msgId,
            streamId: pageStreamId,
            sequence: BigInt(index + 1),
            authorId: testUserId,
            authorType: "user",
            ...testMessageContent("Paged message"),
          })
          await ConversationRepository.insert(client, {
            id: convId,
            streamId: pageStreamId,
            workspaceId: testWorkspaceId,
            status: ConversationStatuses.ACTIVE,
          })
          await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msgId, testUserId)
        }
      })
      await pool.query(
        `UPDATE conversations
         SET last_activity_at = date_trunc('milliseconds', NOW())
           + CASE WHEN id = $1 THEN INTERVAL '400 microseconds' ELSE INTERVAL '700 microseconds' END
         WHERE id = ANY($2)`,
        [convIds[0], convIds]
      )
      const page = (cursor?: { lastActivityAt: string; id: string }) =>
        ConversationBoardRepository.findByWorkspaceForViewer(pool, testWorkspaceId, testUserId, {
          scopeStreamIds: [pageStreamId],
          limit: 1,
          cursor,
        })

      const first = await page()
      const second = await page({ lastActivityAt: first[0].lastActivityAt.toISOString(), id: first[0].id })

      expect([...first, ...second].map((row) => row.id).sort()).toEqual([...convIds].sort())
    })
  })

  describe("update", () => {
    test("expected revision, source, and workspace mismatches leave the topic unchanged", async () => {
      const convId = conversationId()
      const first = await withTransaction(pool, async (client) => {
        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          topicSummary: "Current topic",
          topicSummarySource: "generated",
        })
        return ConversationRepository.findById(client, testWorkspaceId, convId)
      })

      for (const guard of [
        { workspaceId: testWorkspaceId, expectedRevision: first!.topicSummaryRevision! + 1 },
        { workspaceId: testWorkspaceId, expectedSource: "explicit" as const },
        { workspaceId: workspaceId(), expectedRevision: first!.topicSummaryRevision },
      ]) {
        expect(
          await ConversationRepository.updateTopicSummary(pool, {
            ...guard,
            conversationId: convId,
            topicSummary: "Stale topic",
            source: "generated",
            sharedRootStreamId: null,
          })
        ).toBeNull()
      }
      expect(await ConversationRepository.findById(pool, testWorkspaceId, convId)).toMatchObject({
        topicSummary: "Current topic",
        topicSummarySource: "generated",
        topicSummaryRevision: first!.topicSummaryRevision,
      })
    })
  })

  describe("applyExtractionUpdate", () => {
    test("persists score, status, and summary; a user-locked status is never overridden", async () => {
      const convId = conversationId()

      await withTransaction(pool, async (client) => {
        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          completenessScore: 2,
          status: ConversationStatuses.ACTIVE,
        })
      })

      await withTransaction(pool, async (client) => {
        await ConversationRepository.applyExtractionUpdate(client, testWorkspaceId, convId, {
          completenessScore: 5,
          status: ConversationStatuses.STALLED,
          summary: "Rolling summary from the extractor",
          sharedRootStreamId: null,
        })
      })

      const afterExtraction = await withTransaction(pool, async (client) =>
        ConversationRepository.findById(client, testWorkspaceId, convId)
      )
      expect(afterExtraction).toMatchObject({
        completenessScore: 5,
        status: ConversationStatuses.STALLED,
        summary: "Rolling summary from the extractor",
      })

      // The user resolves the conversation (locking status); a later extraction
      // pass may refine score/summary but must not reopen it.
      await withTransaction(pool, async (client) => {
        await ConversationRepository.update(client, testWorkspaceId, convId, {
          status: ConversationStatuses.RESOLVED,
          statusLockedByUser: true,
        })
        await ConversationRepository.applyExtractionUpdate(client, testWorkspaceId, convId, {
          completenessScore: 7,
          status: ConversationStatuses.ACTIVE,
          summary: "Refined summary",
          sharedRootStreamId: null,
        })
      })

      const afterLockedPass = await withTransaction(pool, async (client) =>
        ConversationRepository.findById(client, testWorkspaceId, convId)
      )
      expect(afterLockedPass).toMatchObject({
        completenessScore: 7,
        status: ConversationStatuses.RESOLVED,
        summary: "Refined summary",
      })
    })
  })

  describe("assignments + bumpActivity", () => {
    test("derives messageIds from assignments and bumpActivity updates lastActivityAt", async () => {
      const convId = conversationId()
      const msg1Id = messageId()
      const msg2Id = messageId()

      await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg1Id,
          streamId: testStreamId,
          sequence: BigInt(200),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("First message"),
        })

        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msg2Id,
          streamId: testStreamId,
          sequence: BigInt(201),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Second message"),
        })

        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })

        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msg1Id, testUserId)
      })

      const originalConv = await withTransaction(pool, async (client) => {
        return ConversationRepository.findById(client, testWorkspaceId, convId)
      })

      // Small delay to ensure different timestamps
      await new Promise((r) => setTimeout(r, 10))

      const updated = await withTransaction(pool, async (client) => {
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msg2Id, testUserId)
        await ConversationRepository.bumpActivityForIds(client, testWorkspaceId, [convId])
        return ConversationRepository.findById(client, testWorkspaceId, convId)
      })

      expect(updated?.messageIds).toEqual([msg1Id, msg2Id])
      expect(updated?.lastActivityAt.getTime()).toBeGreaterThan(originalConv!.lastActivityAt.getTime())
    })
  })

  describe("workspace scoping (INV-8)", () => {
    test("findByIds filters out conversations from other workspaces", async () => {
      const otherWorkspaceId = workspaceId()
      const otherUserId = userId()
      const otherStreamId = streamId()
      const ownConvId = conversationId()
      const otherConvId = conversationId()

      await withTransaction(pool, async (client) => {
        await WorkspaceRepository.insert(client, {
          id: otherWorkspaceId,
          name: "Other Workspace",
          slug: `other-ws-${otherWorkspaceId}`,
          createdBy: otherUserId,
        })
        const otherMember = await addTestMember(client, otherWorkspaceId, otherUserId)
        await StreamRepository.insert(client, {
          id: otherStreamId,
          workspaceId: otherWorkspaceId,
          type: "scratchpad",
          visibility: "private",
          companionMode: "off",
          createdBy: otherMember.id,
        })

        await ConversationRepository.insert(client, {
          id: ownConvId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        await ConversationRepository.insert(client, {
          id: otherConvId,
          streamId: otherStreamId,
          workspaceId: otherWorkspaceId,
        })
      })

      const ownResult = await withTransaction(pool, async (client) => {
        return ConversationRepository.findByIds(client, testWorkspaceId, [ownConvId, otherConvId])
      })

      // Only the own-workspace conv comes back even though both IDs were requested.
      expect(ownResult.map((c) => c.id)).toEqual([ownConvId])
    })
  })

  describe("primary/secondary array maintenance", () => {
    test("addPrimaryMessage promotes a secondary entry in place (clears it from secondary_message_ids)", async () => {
      const convId = conversationId()
      const msgId = messageId()

      const conversation = await withTransaction(pool, async (client) => {
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id: msgId,
          streamId: testStreamId,
          sequence: BigInt(400),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent("Promotion test message"),
        })

        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })

        await ConversationRepository.addSecondaryMessage(client, testWorkspaceId, convId, msgId)
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, convId, msgId, testUserId)

        return ConversationRepository.findById(client, testWorkspaceId, convId)
      })

      expect(conversation?.messageIds).toEqual([msgId])
      expect(conversation?.secondaryMessageIds).toEqual([])
    })
  })

  describe("sweepStale", () => {
    const DAY_SECONDS = 24 * 60 * 60
    const WEEK_SECONDS = 7 * DAY_SECONDS

    async function insertIdleConversation(
      status: string,
      idleHours: number,
      writtenHoursAgo = idleHours
    ): Promise<string> {
      const convId = conversationId()
      await withTransaction(pool, async (client) => {
        await ConversationRepository.insert(client, {
          id: convId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
          status: status as "active" | "stalled" | "resolved",
        })
        await client.query(sql`
          UPDATE conversations
          SET last_activity_at = NOW() - make_interval(hours => ${idleHours}),
              updated_at = NOW() - make_interval(hours => ${writtenHoursAgo})
          WHERE id = ${convId}
        `)
      })
      return convId
    }

    function sweep() {
      return withTransaction(pool, async (client) =>
        ConversationRepository.sweepStale(client, {
          stalledAfterSeconds: DAY_SECONDS,
          resolvedAfterSeconds: WEEK_SECONDS,
          limit: 100,
        })
      )
    }

    test("fades idle conversations by idle time and leaves live ones alone", async () => {
      const liveActive = await insertIdleConversation(ConversationStatuses.ACTIVE, 1)
      const idleActive = await insertIdleConversation(ConversationStatuses.ACTIVE, 25)
      const longIdleActive = await insertIdleConversation(ConversationStatuses.ACTIVE, 8 * 24)
      const longIdleStalled = await insertIdleConversation(ConversationStatuses.STALLED, 8 * 24)
      const recentStalled = await insertIdleConversation(ConversationStatuses.STALLED, 48)

      const swept = await sweep()
      const byId = new Map(swept.map((c) => [c.id, c]))

      expect(byId.get(idleActive)?.status).toBe(ConversationStatuses.STALLED)
      expect(byId.get(longIdleActive)?.status).toBe(ConversationStatuses.RESOLVED)
      expect(byId.get(longIdleStalled)?.status).toBe(ConversationStatuses.RESOLVED)
      // Live and recently-stalled rows are not transitioned.
      expect(byId.has(liveActive)).toBe(false)
      expect(byId.has(recentStalled)).toBe(false)

      const untouched = await withTransaction(pool, async (client) =>
        ConversationRepository.findById(client, testWorkspaceId, liveActive)
      )
      expect(untouched?.status).toBe(ConversationStatuses.ACTIVE)
    })

    test("should leave an idle conversation alone when it was written within the stalled window", async () => {
      const placedByBackfill = await insertIdleConversation(ConversationStatuses.ACTIVE, 8 * 24, 1)
      const idleAndUnwritten = await insertIdleConversation(ConversationStatuses.ACTIVE, 8 * 24)

      const swept = new Map((await sweep()).map((c) => [c.id, c.status]))

      expect({ placedByBackfill: swept.get(placedByBackfill), idleAndUnwritten: swept.get(idleAndUnwritten) }).toEqual({
        placedByBackfill: undefined,
        idleAndUnwritten: ConversationStatuses.RESOLVED,
      })
    })
  })

  describe("reactivateIfInactive", () => {
    test("should not reopen a user-resolved conversation when reactivateIfInactive runs", async () => {
      const userResolved = conversationId()
      const sweptResolved = conversationId()
      await withTransaction(pool, async (client) => {
        for (const id of [userResolved, sweptResolved]) {
          await ConversationRepository.insert(client, {
            id,
            streamId: testStreamId,
            workspaceId: testWorkspaceId,
            status: ConversationStatuses.RESOLVED,
          })
        }
        await ConversationRepository.update(client, testWorkspaceId, userResolved, {
          status: ConversationStatuses.RESOLVED,
          statusLockedByUser: true,
        })
      })

      const reopened = {
        userResolved: await ConversationRepository.reactivateIfInactive(pool, testWorkspaceId, userResolved),
        sweptResolved: await ConversationRepository.reactivateIfInactive(pool, testWorkspaceId, sweptResolved),
      }
      const statuses = new Map(
        (await ConversationRepository.findByIds(pool, testWorkspaceId, [userResolved, sweptResolved])).map((c) => [
          c.id,
          c.status,
        ])
      )

      expect({
        reopened,
        userResolved: statuses.get(userResolved),
        sweptResolved: statuses.get(sweptResolved),
      }).toEqual({
        reopened: { userResolved: false, sweptResolved: true },
        userResolved: ConversationStatuses.RESOLVED,
        sweptResolved: ConversationStatuses.ACTIVE,
      })
    })
  })
})
