import { MemoRepository, type MemoCopy } from "@threahq/memory"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { StreamTypes, Visibilities } from "@threahq/types"
import { MessageRepository } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, memoId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { threaMemoryQueries } from "../../src/features/memos"

function axis(index: number): number[] {
  const vector = new Array(1536).fill(0)
  vector[index] = 1
  return vector
}

const MARCH_1 = new Date("2026-03-01T09:00:00Z")
const MARCH_9 = new Date("2026-03-09T09:00:00Z")
const MARCH_20 = new Date("2026-03-20T09:00:00Z")
const APRIL_1 = new Date("2026-04-01T09:00:00Z")
const MAY_1 = new Date("2026-05-01T09:00:00Z")

describe("memo source span", () => {
  let pool: Pool
  let testWorkspaceId: string
  let channelId: string
  let ownerId: string
  let messageIds: string[]
  const memos = {
    march: memoId(),
    april: memoId(),
    may: memoId(),
    unresolved: memoId(),
  }

  async function insertMemo(id: string, title: string, anchor: string, sourceMessageIds: string[]) {
    return MemoRepository.insert(pool, {
      id,
      workspaceId: testWorkspaceId,
      memoType: "message",
      sourceMessageId: anchor,
      title,
      abstract: `${title} abstract`,
      keyPoints: [],
      sourceMessageIds,
      participantIds: [ownerId],
      knowledgeType: "decision",
    })
  }

  const spanOf = (memo: { earliestSourceAt: Date | null; latestSourceAt: Date | null } | null) => ({
    earliest: memo?.earliestSourceAt?.toISOString() ?? null,
    latest: memo?.latestSourceAt?.toISOString() ?? null,
  })

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testWorkspaceId = workspaceId()
    channelId = streamId()
    const workosUserId = userId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Source Span",
        slug: `source-span-${testWorkspaceId}`,
        createdBy: workosUserId,
      })
      ownerId = (await addTestMember(client, testWorkspaceId, workosUserId)).id
      await StreamRepository.insert(client, {
        id: channelId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PRIVATE,
        slug: `source-span-${channelId}`,
        createdBy: ownerId,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, channelId, ownerId)

      const sources = await Promise.all(
        [MARCH_1, MARCH_9, MARCH_20, APRIL_1, MAY_1].map((createdAt, index) =>
          MessageRepository.insert(client, {
            workspaceId: testWorkspaceId,
            id: messageId(),
            streamId: channelId,
            sequence: BigInt(index + 1),
            authorId: ownerId,
            authorType: "user",
            createdAt,
            ...testMessageContent(`source ${index}`),
          })
        )
      )
      messageIds = sources.map((source) => source.id)
      await MessageRepository.softDelete(client, testWorkspaceId, messageIds[2]!)
    })

    await insertMemo(memos.march, "March memo", messageIds[0]!, [messageIds[0]!, messageIds[1]!, messageIds[2]!])
    await insertMemo(memos.april, "April memo", messageIds[3]!, [messageIds[3]!])
    await insertMemo(memos.may, "May memo", messageIds[4]!, [messageIds[4]!])
    await insertMemo(memos.unresolved, "Unresolved memo", messageId(), [])
    await Promise.all(
      [memos.march, memos.april, memos.may].map((id) =>
        MemoRepository.updateEmbedding(pool, testWorkspaceId, id, axis(0))
      )
    )
  })

  afterAll(async () => {
    await pool.end()
  })

  test("insert stores the span of the cited messages, deleted ones included, and null when none resolve", async () => {
    const [march, april, unresolved] = await Promise.all([
      MemoRepository.findById(pool, testWorkspaceId, memos.march),
      MemoRepository.findById(pool, testWorkspaceId, memos.april),
      MemoRepository.findById(pool, testWorkspaceId, memos.unresolved),
    ])

    expect({ march: spanOf(march), april: spanOf(april), unresolved: spanOf(unresolved) }).toEqual({
      march: { earliest: MARCH_1.toISOString(), latest: MARCH_20.toISOString() },
      april: { earliest: APRIL_1.toISOString(), latest: APRIL_1.toISOString() },
      unresolved: { earliest: null, latest: null },
    })
  })

  test("full-text, exact and hybrid queries apply the same source-span window", async () => {
    const filters = (window: { before?: Date; after?: Date }) => ({ streamIds: [channelId], ...window })
    const titles = (rows: { memo: { title: string } }[]) => rows.map((row) => row.memo.title).sort()
    const window = async (span: { before?: Date; after?: Date }) => {
      const params = { workspaceId: testWorkspaceId, query: "memo", filters: filters(span) }
      const [fullText, exact, hybrid] = await Promise.all([
        MemoRepository.fullTextSearch(pool, threaMemoryQueries, params),
        MemoRepository.exactSearch(pool, threaMemoryQueries, params),
        MemoRepository.hybridSearch(pool, threaMemoryQueries, {
          ...params,
          embedding: axis(0),
          semanticDistanceThreshold: null,
        }),
      ])
      return { fullText: titles(fullText), exact: titles(exact), hybrid: titles(hybrid) }
    }

    const [beforeMarch25, afterMarch25] = await Promise.all([
      window({ before: new Date("2026-03-25T00:00:00Z") }),
      window({ after: new Date("2026-03-25T00:00:00Z") }),
    ])

    const marchOnly = ["March memo"]
    const springOnly = ["April memo", "May memo"]
    expect({ beforeMarch25, afterMarch25 }).toEqual({
      beforeMarch25: { fullText: marchOnly, exact: marchOnly, hybrid: marchOnly },
      afterMarch25: { fullText: springOnly, exact: springOnly, hybrid: springOnly },
    })
  })

  test("filterSupersedable keeps memos whose stored span ends no later than the candidate's sources", async () => {
    const allowed = await MemoRepository.filterSupersedable(
      pool,
      testWorkspaceId,
      [memos.march, memos.april, memos.may, memos.unresolved],
      { conversationId: null, sourceMessageIds: [messageIds[3]!] }
    )

    expect(allowed.sort()).toEqual([memos.march, memos.april].sort())
  })

  test("upsertCopies keeps the host's span, falls back to local source copies, and never clears a stored span", async () => {
    const copy = (
      id: string,
      sourceMessageIds: string[],
      span: Pick<MemoCopy, "earliestSourceAt" | "latestSourceAt" | "cardVersion">
    ): MemoCopy => ({
      id,
      conversationId: conversationId(),
      title: "Shared copy",
      abstract: "Copied across the bridge.",
      keyPoints: [],
      sourceMessageIds,
      participantIds: [],
      knowledgeType: "decision",
      tags: [],
      version: 1,
      embedding: axis(0),
      createdAt: "2026-06-01T00:00:00.000Z",
      ...span,
    })
    const undatedHost = { earliestSourceAt: null, latestSourceAt: null }
    const dated = memoId()
    const local = memoId()
    const undated = memoId()
    const origin = workspaceId()
    const unreplicated = [messageId()]

    await MemoRepository.upsertCopies(pool, testWorkspaceId, origin, channelId, [
      copy(dated, unreplicated, {
        earliestSourceAt: MARCH_1.toISOString(),
        latestSourceAt: MARCH_9.toISOString(),
        cardVersion: 1,
      }),
      copy(local, [messageIds[3]!, messageIds[4]!], { ...undatedHost, cardVersion: 1 }),
      copy(undated, unreplicated, { ...undatedHost, cardVersion: 1 }),
    ])
    await MemoRepository.upsertCopies(pool, testWorkspaceId, origin, channelId, [
      copy(dated, unreplicated, { ...undatedHost, cardVersion: 2 }),
    ])
    const [datedCopy, localCopy, undatedCopy] = await Promise.all([
      MemoRepository.findById(pool, testWorkspaceId, dated),
      MemoRepository.findById(pool, testWorkspaceId, local),
      MemoRepository.findById(pool, testWorkspaceId, undated),
    ])

    expect({ dated: spanOf(datedCopy), local: spanOf(localCopy), undated: spanOf(undatedCopy) }).toEqual({
      dated: { earliest: MARCH_1.toISOString(), latest: MARCH_9.toISOString() },
      local: { earliest: APRIL_1.toISOString(), latest: MAY_1.toISOString() },
      undated: { earliest: null, latest: null },
    })
  })
})
