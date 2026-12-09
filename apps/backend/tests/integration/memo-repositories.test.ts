import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import {
  ConversationRepository,
  PendingItemRepository,
  MemoRepository,
  MemoStreamStateRepository as StreamStateRepository,
} from "@threahq/memory"
import { setupTestDatabase } from "./setup"
import { userId, workspaceId, streamId, memoId, pendingItemId, conversationId } from "../../src/lib/id"
import { threaMemoryQueries } from "../../src/features/memos"

describe("Memo Repositories", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()

    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Memo Test Workspace",
        slug: `memo-test-${testWorkspaceId}`,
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

  describe("PendingItemRepository", () => {
    describe("queue", () => {
      test("deduplicates items by workspace/type/itemId", async () => {
        const itemId = `msg_dedupe_${Date.now()}`
        const firstId = pendingItemId()

        await withTransaction(pool, async (client) => {
          await PendingItemRepository.queue(client, [
            {
              id: firstId,
              workspaceId: testWorkspaceId,
              streamId: testStreamId,
              itemType: "message",
              itemId,
            },
          ])
        })

        const secondQueue = await withTransaction(pool, async (client) => {
          return PendingItemRepository.queue(client, [
            {
              id: pendingItemId(),
              workspaceId: testWorkspaceId,
              streamId: testStreamId,
              itemType: "message",
              itemId,
            },
          ])
        })

        expect(secondQueue.map(({ id, version, processedAt }) => ({ id, version, processedAt }))).toEqual([
          { id: firstId, version: 1, processedAt: null },
        ])
      })
    })
  })

  describe("StreamStateRepository", () => {
    describe("findStreamsReadyToProcess (debounce logic)", () => {
      test("excludes stream with recent processing and recent activity", async () => {
        const localStreamId = streamId()

        await withTransaction(pool, async (client) => {
          await StreamRepository.insert(client, {
            id: localStreamId,
            workspaceId: testWorkspaceId,
            type: "channel",
            visibility: "public",
            companionMode: "off",
            createdBy: testUserId,
          })

          await StreamStateRepository.markProcessed(client, testWorkspaceId, localStreamId)

          await StreamStateRepository.upsertActivity(client, testWorkspaceId, localStreamId)

          await PendingItemRepository.queue(client, [
            {
              id: pendingItemId(),
              workspaceId: testWorkspaceId,
              streamId: localStreamId,
              itemType: "message",
              itemId: `msg_recent_${Date.now()}`,
            },
          ])
        })

        const ready = await withTransaction(pool, async (client) => {
          return StreamStateRepository.findStreamsReadyToProcess(client)
        })

        expect(ready.some((s) => s.streamId === localStreamId)).toBe(false)
      })

      test("includes stream when quiet interval exceeded (activity stopped)", async () => {
        const localStreamId = streamId()

        await withTransaction(pool, async (client) => {
          await StreamRepository.insert(client, {
            id: localStreamId,
            workspaceId: testWorkspaceId,
            type: "channel",
            visibility: "public",
            companionMode: "off",
            createdBy: testUserId,
          })

          await StreamStateRepository.markProcessed(client, testWorkspaceId, localStreamId)

          await client.query(
            `
            UPDATE memo_stream_state
            SET last_activity_at = NOW() - INTERVAL '2 seconds'
            WHERE workspace_id = $1 AND stream_id = $2
          `,
            [testWorkspaceId, localStreamId]
          )

          await PendingItemRepository.queue(client, [
            {
              id: pendingItemId(),
              workspaceId: testWorkspaceId,
              streamId: localStreamId,
              itemType: "message",
              itemId: `msg_quiet_${Date.now()}`,
            },
          ])
        })

        const ready = await withTransaction(pool, async (client) => {
          return StreamStateRepository.findStreamsReadyToProcess(client, {
            quietIntervalSeconds: 1,
            capIntervalSeconds: 300,
          })
        })

        expect(ready.some((s) => s.streamId === localStreamId)).toBe(true)
      })

      test("includes stream when cap interval exceeded", async () => {
        const localStreamId = streamId()

        await withTransaction(pool, async (client) => {
          await StreamRepository.insert(client, {
            id: localStreamId,
            workspaceId: testWorkspaceId,
            type: "channel",
            visibility: "public",
            companionMode: "off",
            createdBy: testUserId,
          })

          await client.query(
            `
            INSERT INTO memo_stream_state (workspace_id, stream_id, last_processed_at, last_activity_at)
            VALUES ($1, $2, NOW() - INTERVAL '10 seconds', NOW())
            ON CONFLICT (workspace_id, stream_id) DO UPDATE
            SET last_processed_at = NOW() - INTERVAL '10 seconds',
                last_activity_at = NOW()
          `,
            [testWorkspaceId, localStreamId]
          )

          await PendingItemRepository.queue(client, [
            {
              id: pendingItemId(),
              workspaceId: testWorkspaceId,
              streamId: localStreamId,
              itemType: "message",
              itemId: `msg_cap_${Date.now()}`,
            },
          ])
        })

        const ready = await withTransaction(pool, async (client) => {
          return StreamStateRepository.findStreamsReadyToProcess(client, {
            capIntervalSeconds: 5,
            quietIntervalSeconds: 300,
          })
        })

        expect(ready.some((s) => s.streamId === localStreamId)).toBe(true)
      })
    })
  })

  describe("MemoRepository", () => {
    describe("archive and unarchive", () => {
      test("should return null when archiving a superseded memo or unarchiving one that is not archived", async () => {
        const sourceConversationId = conversationId()
        await ConversationRepository.insert(pool, {
          id: sourceConversationId,
          streamId: testStreamId,
          workspaceId: testWorkspaceId,
        })
        const insertMemo = async (status: "active" | "superseded") => {
          const id = memoId()
          await MemoRepository.insert(pool, {
            id,
            workspaceId: testWorkspaceId,
            memoType: "conversation",
            sourceConversationId,
            title: `A ${status} memo`,
            abstract: "Abstract",
            keyPoints: [],
            sourceMessageIds: [],
            participantIds: [],
            knowledgeType: "decision",
            tags: [],
            status,
          })
          return id
        }
        const superseded = await insertMemo("superseded")
        const active = await insertMemo("active")

        const archiveSuperseded = await MemoRepository.archive(pool, testWorkspaceId, superseded)
        const unarchiveSuperseded = await MemoRepository.unarchive(pool, testWorkspaceId, superseded)
        const unarchiveActive = await MemoRepository.unarchive(pool, testWorkspaceId, active)
        const archiveActive = await MemoRepository.archive(pool, testWorkspaceId, active)
        const unarchiveArchived = await MemoRepository.unarchive(pool, testWorkspaceId, active)
        const supersededNow = await MemoRepository.findById(pool, testWorkspaceId, superseded)

        expect({
          archiveSuperseded,
          unarchiveSuperseded,
          unarchiveActive,
          archiveActive: archiveActive?.status,
          unarchiveArchived: unarchiveArchived?.status,
          supersededNow: supersededNow?.status,
        }).toEqual({
          archiveSuperseded: null,
          unarchiveSuperseded: null,
          unarchiveActive: null,
          archiveActive: "archived",
          unarchiveArchived: "active",
          supersededNow: "superseded",
        })
      })
    })

    describe("getAllTags", () => {
      test("returns unique tags from all memos in workspace", async () => {
        const localWorkspaceId = workspaceId()
        const localStreamId = streamId()
        const localUserId = userId()
        const localConversationId = conversationId()
        let localMemberId = ""

        await withTransaction(pool, async (client) => {
          await WorkspaceRepository.insert(client, {
            id: localWorkspaceId,
            name: "Tags Test Workspace",
            slug: `tags-test-${localWorkspaceId}`,
            createdBy: localUserId,
          })
          localMemberId = (await addTestMember(client, localWorkspaceId, localUserId)).id
          await StreamRepository.insert(client, {
            id: localStreamId,
            workspaceId: localWorkspaceId,
            type: "scratchpad",
            visibility: "private",
            companionMode: "off",
            createdBy: localMemberId,
          })
          await ConversationRepository.insert(client, {
            id: localConversationId,
            streamId: localStreamId,
            workspaceId: localWorkspaceId,
          })

          await MemoRepository.insert(client, {
            id: memoId(),
            workspaceId: localWorkspaceId,
            memoType: "conversation",
            sourceConversationId: localConversationId,
            title: "Memo with tags 1",
            abstract: "Abstract",
            keyPoints: [],
            sourceMessageIds: [],
            participantIds: [],
            knowledgeType: "decision",
            tags: ["architecture", "api"],
            status: "active",
          })

          await MemoRepository.insert(client, {
            id: memoId(),
            workspaceId: localWorkspaceId,
            memoType: "conversation",
            sourceConversationId: localConversationId,
            title: "Memo with tags 2",
            abstract: "Abstract",
            keyPoints: [],
            sourceMessageIds: [],
            participantIds: [],
            knowledgeType: "learning",
            tags: ["api", "database"],
            status: "active",
          })
        })

        const tags = await withTransaction(pool, async (client) => {
          return MemoRepository.getAllTags(client, threaMemoryQueries, localWorkspaceId, {
            scopeUserId: null,
            rootStreamId: localStreamId,
          })
        })

        expect(tags).toContain("architecture")
        expect(tags).toContain("api")
        expect(tags).toContain("database")
        expect(tags.filter((t) => t === "api").length).toBe(1)
      })
    })
  })
})
