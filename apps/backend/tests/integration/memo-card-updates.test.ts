import { MemoExplorerService, MemoRepository, StubReranker, unpinnedResidency } from "@threahq/memory"
import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTransaction, addTestMember, testMessageContent } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { EventService } from "../../src/features/messaging"
import type { EmbeddingServiceLike } from "@threahq/memory"
import { userId, workspaceId, streamId, messageId, memoId } from "../../src/lib/id"
import type { JSONContent } from "@threahq/types"
import { createThreaMemoryHost } from "../../src/features/memos"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

function bodyCiting(text: string, id: string): { contentJson: JSONContent; contentMarkdown: string } {
  return {
    contentJson: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            { type: "memoEmbed", attrs: { memoId: id, title: "Cited" } },
          ],
        },
      ],
    },
    contentMarkdown: `${text} [Cited](memo:${id})`,
  }
}

describe("memo:updated", () => {
  let pool: Pool
  let eventService: EventService
  let explorer: MemoExplorerService
  let testWorkspaceId: string
  let testUserId: string
  let sourceChannel: string
  let otherPrivateChannel: string
  let publicChannel: string
  let memo: string
  let sequence = 1n

  async function outboxFor(memoIdToFind: string): Promise<Array<{ stream_id: string; title: string }>> {
    const result = await pool.query<{ payload: { streamId: string; summary: { title: string } } }>(
      `SELECT payload FROM outbox WHERE event_type = 'memo:updated' ORDER BY id ASC`
    )
    return result.rows
      .filter((row) => (row.payload as unknown as { memoId: string }).memoId === memoIdToFind)
      .map((row) => ({ stream_id: row.payload.streamId, title: row.payload.summary.title }))
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    eventService = new EventService(pool)
    explorer = new MemoExplorerService({
      host: memoryHost,
      pool,
      embeddingService: { embed: async () => [0.1] } as unknown as EmbeddingServiceLike,
      reranker: new StubReranker(),
    })
    testWorkspaceId = workspaceId()
    testUserId = userId()
    sourceChannel = streamId()
    otherPrivateChannel = streamId()
    publicChannel = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Memo Card Updates",
        slug: `memo-updates-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
      for (const [id, visibility] of [
        [sourceChannel, "public"],
        [otherPrivateChannel, "private"],
        [publicChannel, "public"],
      ] as const) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: testWorkspaceId,
          type: "channel",
          visibility,
          slug: `s-${id.slice(-8)}`,
          createdBy: testUserId,
        })
      }
    })

    memo = memoId()
    const sourceMsg = messageId()
    await withTransaction(pool, async (client) => {
      const { MessageRepository } = await import("../../src/features/messaging")
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: sourceMsg,
        streamId: sourceChannel,
        sequence: sequence++,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("source"),
      })
      await MemoRepository.insert(client, {
        id: memo,
        workspaceId: testWorkspaceId,
        memoType: "message",
        sourceMessageId: sourceMsg,
        title: "Launch in May",
        abstract: "abstract",
        keyPoints: [],
        sourceMessageIds: [sourceMsg],
        participantIds: [testUserId],
        knowledgeType: "decision",
        tags: ["launch"],
        status: "active",
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("reaches every stream that cites the memo, once each, with the new card content", async () => {
    await eventService.createMessage({
      workspaceId: testWorkspaceId,
      streamId: publicChannel,
      authorId: testUserId,
      authorType: "user",
      ...bodyCiting("see", memo),
    })
    await eventService.createMessage({
      workspaceId: testWorkspaceId,
      streamId: otherPrivateChannel,
      authorId: testUserId,
      authorType: "user",
      ...bodyCiting("also see", memo),
    })

    await explorer.update(
      testWorkspaceId,
      memo,
      {
        accessibleStreamIds: [sourceChannel, publicChannel, otherPrivateChannel],
        userId: testUserId,
        audiences: [{ kind: "users", userIds: [testUserId] }],
      },
      { title: "Launch in June" }
    )

    const events = await outboxFor(memo)
    expect(events.map((e) => e.title)).toEqual(["Launch in June", "Launch in June"])
    expect(events.map((e) => e.stream_id).sort()).toEqual([otherPrivateChannel, publicChannel].sort())
  })

  test("skips a citing stream whose room may not see the memo", async () => {
    const privateMemo = memoId()
    const sourceMsg = messageId()
    await withTransaction(pool, async (client) => {
      const { MessageRepository } = await import("../../src/features/messaging")
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: sourceMsg,
        streamId: otherPrivateChannel,
        sequence: sequence++,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("source"),
      })
      await MemoRepository.insert(client, {
        id: privateMemo,
        workspaceId: testWorkspaceId,
        memoType: "message",
        sourceMessageId: sourceMsg,
        title: "Acquisition target",
        abstract: "abstract",
        keyPoints: [],
        sourceMessageIds: [sourceMsg],
        participantIds: [testUserId],
        knowledgeType: "decision",
        tags: [],
        status: "active",
      })
    })

    await eventService.createMessage({
      workspaceId: testWorkspaceId,
      streamId: publicChannel,
      authorId: testUserId,
      authorType: "user",
      ...bodyCiting("pasted", privateMemo),
    })
    await eventService.createMessage({
      workspaceId: testWorkspaceId,
      streamId: otherPrivateChannel,
      authorId: testUserId,
      authorType: "user",
      ...bodyCiting("in its own room", privateMemo),
    })

    await explorer.update(
      testWorkspaceId,
      privateMemo,
      {
        accessibleStreamIds: [otherPrivateChannel, publicChannel],
        userId: testUserId,
        audiences: [{ kind: "users", userIds: [testUserId] }],
      },
      { title: "Acquisition target: Initech" }
    )

    const events = await outboxFor(privateMemo)
    expect(events.map((e) => e.stream_id)).toEqual([otherPrivateChannel])
  })

  test("carries only the card's fields — never the memo's substance", async () => {
    const events = await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM outbox WHERE event_type = 'memo:updated' LIMIT 1`
    )
    const summary = events.rows[0]?.payload.summary as Record<string, unknown>
    expect(Object.keys(summary).sort()).toEqual([
      "knowledgeType",
      "memoId",
      "memoType",
      "tags",
      "title",
      "updatedAt",
      "version",
    ])
  })

  test("every card-field update bumps the card version monotonically", async () => {
    await explorer.update(
      testWorkspaceId,
      memo,
      {
        accessibleStreamIds: [sourceChannel, publicChannel, otherPrivateChannel],
        userId: testUserId,
        audiences: [{ kind: "users", userIds: [testUserId] }],
      },
      { title: "Launch in July" }
    )

    const result = await pool.query<{ payload: { summary: { version: number } } }>(
      `SELECT payload FROM outbox WHERE event_type = 'memo:updated' AND payload->>'memoId' = $1 ORDER BY id ASC`,
      [memo]
    )
    const versions = result.rows.map((r) => r.payload.summary.version)
    expect([...versions].sort((a, b) => a - b)).toEqual(versions)
    expect(versions.at(-1)).toBeGreaterThan(versions[0])
  })
})
