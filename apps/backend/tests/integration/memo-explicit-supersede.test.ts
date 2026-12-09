import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  ConversationRepository,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  type ConversationClassification,
  unpinnedResidency,
} from "@threahq/memory"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, memoId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { createThreaMemoryHost } from "../../src/features/memos"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
}

let embedCalls = 0
function nextEmbedding(): number[] {
  const axis = embedCalls++
  return Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0))
}

describe("memo capture: a cited memo is retired only by knowledge at least as new", () => {
  let pool: Pool
  let nextSequence = 1n

  /**
   * A service whose memorizer captures "Price is $12" from every conversation
   * it sees, citing `supersedes`, running `duringInference` before it answers.
   */
  function capturing({
    supersedes = [],
    embedding,
    duringInference = async () => {},
    titleFor = () => "Price is $12",
  }: {
    supersedes?: string[]
    embedding?: number[]
    duringInference?: () => Promise<void>
    titleFor?: (sourceMessageIds: string[]) => string
  }): MemoService {
    return new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => worthy },
      memorizer: {
        memorizeConversation: async (_formatted: string, context: { content: { id: string }[] }) => {
          await duringInference()
          return {
            memos: [
              {
                title: titleFor(context.content.map((m) => m.id)),
                abstract: "The plan costs $12 a month.",
                keyPoints: [],
                sourceMessageIds: context.content.map((m) => m.id),
                knowledgeType: "decision",
                tags: [],
                supersedesMemoIds: supersedes,
              },
            ],
            retiresMemoIds: [],
          }
        },
      } as never,
      embeddingService: {
        embedBatch: async (texts: string[]) => texts.map(() => embedding ?? nextEmbedding()),
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })
  }

  function reversing(target: string, duringInference?: () => Promise<void>): MemoService {
    return capturing({ supersedes: [target], duringInference })
  }

  async function seedChannel(): Promise<{ ws: string; author: string; channel: string }> {
    const ws = workspaceId()
    const channel = streamId()
    return withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Explicit Supersede",
        slug: `memo-explicit-supersede-${ws}`,
        createdBy: workosUserId,
      })
      const author = (await addTestMember(client, ws, workosUserId)).id
      await StreamRepository.insert(client, {
        id: channel,
        workspaceId: ws,
        type: "channel",
        visibility: "public",
        createdBy: author,
      })
      return { ws, author, channel }
    })
  }

  async function seedMessage(ws: string, author: string, channel: string, createdAt?: Date): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      id,
      workspaceId: ws,
      streamId: channel,
      sequence: nextSequence++,
      authorId: author,
      authorType: "user",
      createdAt,
      ...testMessageContent("the plan costs money"),
    })
    return id
  }

  /** An active memo whose only source is a message posted now. */
  async function seedMemo(
    ws: string,
    author: string,
    channel: string,
    options: { title?: string; createdAt?: Date } = {}
  ): Promise<string> {
    const id = memoId()
    const source = await seedMessage(ws, author, channel, options.createdAt)
    await MemoRepository.insert(pool, {
      id,
      workspaceId: ws,
      memoType: "message",
      sourceMessageId: source,
      title: options.title ?? "Price is $9",
      abstract: "The plan costs $9 a month.",
      sourceMessageIds: [source],
      participantIds: [],
      knowledgeType: "decision",
      tags: [],
    })
    return id
  }

  /** A conversation whose messages are posted now, queued for capture. */
  async function queueConversation(
    ws: string,
    author: string,
    channel: string,
    createdAt?: Date
  ): Promise<{ id: string; messages: string[] }> {
    const id = conversationId()
    const messages = [
      await seedMessage(ws, author, channel, createdAt),
      await seedMessage(ws, author, channel, createdAt),
    ]
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id,
        streamId: channel,
        workspaceId: ws,
      })
      for (const message of messages) {
        await ConversationRepository.addPrimaryMessage(client, ws, id, message, author)
      }
      await PendingItemRepository.queue(client, [
        { id: pendingItemId(), workspaceId: ws, streamId: channel, itemType: "conversation", itemId: id },
      ])
    })
    return { id, messages }
  }

  function axisEmbedding(axis: number): number[] {
    return Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0))
  }

  async function memoStatuses(ws: string): Promise<Record<string, string>> {
    const result = await pool.query<{ title: string; status: string }>(
      "SELECT title, status FROM memos WHERE workspace_id = $1",
      [ws]
    )
    return Object.fromEntries(result.rows.map((row) => [row.title, row.status]))
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("an older conversation captured late keeps the newer memo it contradicts", async () => {
    const { ws, author, channel } = await seedChannel()
    await queueConversation(ws, author, channel)
    const newer = await seedMemo(ws, author, channel)

    await reversing(newer).processBatch(ws, channel)

    expect(await memoStatuses(ws)).toEqual({ "Price is $9": "active", "Price is $12": "active" })
  })

  test("a newer conversation retires the older memo it reverses", async () => {
    const { ws, author, channel } = await seedChannel()
    const older = await seedMemo(ws, author, channel)
    await queueConversation(ws, author, channel)

    await reversing(older).processBatch(ws, channel)

    expect(await memoStatuses(ws)).toEqual({ "Price is $9": "superseded", "Price is $12": "active" })
  })

  test("a memo edited while the model ran survives, and the conversation re-runs against the edit", async () => {
    const { ws, author, channel } = await seedChannel()
    const older = await seedMemo(ws, author, channel)
    await queueConversation(ws, author, channel)

    await reversing(older, async () => {
      await MemoRepository.update(pool, ws, older, { title: "Price is $9, edited" })
    }).processBatch(ws, channel)

    expect(await memoStatuses(ws)).toEqual({ "Price is $9, edited": "active" })

    await reversing(older).processBatch(ws, channel)

    expect(await memoStatuses(ws)).toEqual({ "Price is $9, edited": "superseded", "Price is $12": "active" })
  })

  test("should leave the newer conversation's memo standing when two conversations in one batch reverse the same memo, queued newest first", async () => {
    const { ws, author, channel } = await seedChannel()
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)
    const reversed = await seedMemo(ws, author, channel, { createdAt: hoursAgo(3) })
    const newer = await queueConversation(ws, author, channel, hoursAgo(1))
    await queueConversation(ws, author, channel, hoursAgo(2))

    await capturing({
      supersedes: [reversed],
      titleFor: (ids) => (ids.some((id) => newer.messages.includes(id)) ? "Price is $15" : "Price is $12"),
    }).processBatch(ws, channel)

    expect(await memoStatuses(ws)).toEqual({
      "Price is $9": "superseded",
      "Price is $12": "superseded",
      "Price is $15": "active",
    })
  })

  test("should retire the reversed memo when the correction embeds within dedup distance of it or of another active memo", async () => {
    const { ws, author, channel } = await seedChannel()
    const nearReversed = await seedMemo(ws, author, channel, { title: "Price is $9, near the correction" })
    await MemoRepository.updateEmbedding(pool, ws, nearReversed, axisEmbedding(1500))
    await queueConversation(ws, author, channel)
    await capturing({ supersedes: [nearReversed], embedding: axisEmbedding(1500) }).processBatch(ws, channel)
    const nearReversedStatuses = await memoStatuses(ws)

    const other = await seedChannel()
    const reversed = await seedMemo(other.ws, other.author, other.channel)
    await MemoRepository.updateEmbedding(pool, other.ws, reversed, axisEmbedding(1500))
    const captured = await seedMemo(other.ws, other.author, other.channel, { title: "Price is $12, already captured" })
    await MemoRepository.updateEmbedding(pool, other.ws, captured, axisEmbedding(1501))
    await queueConversation(other.ws, other.author, other.channel)
    await capturing({ supersedes: [reversed], embedding: axisEmbedding(1501) }).processBatch(other.ws, other.channel)
    const nearOtherStatuses = await memoStatuses(other.ws)

    expect({ nearReversedStatuses, nearOtherStatuses }).toEqual({
      nearReversedStatuses: { "Price is $9, near the correction": "superseded", "Price is $12": "active" },
      nearOtherStatuses: { "Price is $9": "superseded", "Price is $12, already captured": "active" },
    })
  })
})
