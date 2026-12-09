import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import type { Pool, PoolClient } from "pg"
import { MemoryModes } from "@threahq/types"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import {
  ConversationRepository,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  type ConversationClassification,
  MEMO_CONVERSATION_WINDOW_CHARS,
  MEMO_MAX_FAILED_ATTEMPTS,
  queueMemoConversations,
  retireMemosCitingDeletedMessage,
  unpinnedResidency,
} from "@threahq/memory"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { threaMemoryQueries, createThreaMemoryHost } from "../../src/features/memos"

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

async function fail(): Promise<never> {
  throw new Error("provider unavailable")
}

describe("memo batch: pending items", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserId: string

  function serviceWith(overrides: {
    classify?: (conversation: { messageIds: string[] }) => Promise<ConversationClassification>
    embed?: () => Promise<number[][]>
    /** Collects the message ids each memorizer call was shown. */
    memorized?: string[][]
  }): MemoService {
    const memorize = async (_formatted: string, context: { content: { id: string }[] }) => {
      overrides.memorized?.push(context.content.map((m) => m.id))
      return {
        memos: [
          {
            title: "Start with auth",
            abstract: "The migration starts with the auth service.",
            keyPoints: [],
            sourceMessageIds: context.content.map((m) => m.id),
            knowledgeType: "decision",
            tags: [],
          },
        ],
        retiresMemoIds: [],
      }
    }
    return new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: overrides.classify ?? (async () => worthy) },
      memorizer: { memorizeConversation: memorize, reviseMemo: memorize } as never,
      embeddingService: { embedBatch: overrides.embed ?? (async () => [nextEmbedding()]) } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })
  }

  /** An active conversation in its own stream, its messages posted now, queued for capture. */
  async function seedQueuedConversation(sequences: bigint[] = [1n, 2n]) {
    const ids = { streamId: streamId(), conversationId: conversationId() }
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: ids.streamId,
        workspaceId: testWorkspaceId,
        type: "channel",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
      await ConversationRepository.insert(client, {
        id: ids.conversationId,
        streamId: ids.streamId,
        workspaceId: testWorkspaceId,
      })
      for (const sequence of sequences) {
        await addMessage(client, ids, sequence)
      }
      await requeue(client, ids)
    })
    return ids
  }

  async function addMessage(
    client: PoolClient,
    ids: { streamId: string; conversationId: string },
    sequence: bigint,
    message: { text: string; createdAt?: Date } = { text: "we start the migration with the auth service" }
  ): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(client, {
      workspaceId: testWorkspaceId,
      id,
      streamId: ids.streamId,
      sequence,
      authorId: testUserId,
      authorType: "user",
      createdAt: message.createdAt,
      ...testMessageContent(message.text),
    })
    await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, ids.conversationId, id, testUserId)
    return id
  }

  async function requeue(client: PoolClient, ids: { streamId: string; conversationId: string }) {
    await PendingItemRepository.queue(client, [
      {
        id: pendingItemId(),
        workspaceId: testWorkspaceId,
        streamId: ids.streamId,
        itemType: "conversation",
        itemId: ids.conversationId,
      },
    ])
  }

  async function pendingState(convId: string) {
    const { rows } = await pool.query(`SELECT * FROM memo_pending_items WHERE item_id = $1`, [convId])
    return {
      processed: rows[0].processed_at !== null,
      fingerprint: rows[0].classified_fingerprint,
      failedAttempts: rows[0].failed_attempts,
    }
  }

  async function memoCount(convId: string): Promise<number> {
    return (await MemoRepository.findActiveBySourceConversation(pool, threaMemoryQueries, testWorkspaceId, convId, []))
      .length
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testWorkspaceId = workspaceId()
    const workosUserId = userId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Memo Batch Pending Items",
        slug: `memo-batch-pending-items-${testWorkspaceId}`,
        createdBy: workosUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, workosUserId)).id
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("a conversation longer than one pass is read in passes that resume where the last one stopped", async () => {
    const seeded = await seedQueuedConversation()
    const longText = (part: number) => `part ${part} `.repeat(Math.ceil((MEMO_CONVERSATION_WINDOW_CHARS * 0.45) / 7))
    const earlier = await withTransaction(pool, async (client) => {
      const ids: string[] = []
      for (const part of [0, 1, 2]) {
        ids.push(
          await addMessage(client, seeded, BigInt(10 + part), {
            text: longText(part),
            createdAt: new Date(Date.UTC(2026, 6, 1, 10, part)),
          })
        )
      }
      return ids
    })
    const recent = (await ConversationRepository.findById(
      pool,
      testWorkspaceId,
      seeded.conversationId
    ))!.messageIds.filter((id) => !earlier.includes(id))
    const memorized: string[][] = []
    const revising = () => serviceWith({ memorized, classify: async () => ({ ...worthy, shouldReviseExisting: true }) })
    const readThrough = async () =>
      (await PendingItemRepository.findUnprocessed(pool, testWorkspaceId, seeded.streamId)).find(
        (p) => p.itemId === seeded.conversationId
      )?.readThrough

    await serviceWith({ memorized }).processBatch(testWorkspaceId, seeded.streamId)
    const afterFirst = { state: await pendingState(seeded.conversationId), readThrough: await readThrough() }
    await revising().processBatch(testWorkspaceId, seeded.streamId)
    const afterSecond = await pendingState(seeded.conversationId)
    const followUp = await withTransaction(pool, async (client) => {
      const id = await addMessage(client, seeded, 20n, { text: longText(3) })
      await requeue(client, seeded)
      return id
    })
    await revising().processBatch(testWorkspaceId, seeded.streamId)

    expect({ afterFirst, afterSecond, memorized: memorized.map((ids) => [...ids].sort()) }).toEqual({
      afterFirst: {
        state: { processed: false, fingerprint: null, failedAttempts: 0 },
        readThrough: new Date(Date.UTC(2026, 6, 1, 10, 1)),
      },
      afterSecond: { processed: true, fingerprint: expect.any(String), failedAttempts: 0 },
      memorized: [
        [earlier[0], earlier[1]].sort(),
        [earlier[1], earlier[2], ...recent].sort(),
        [earlier[2], ...recent, followUp].sort(),
      ],
    })
  })

  test("deleting a source of a long conversation's memo reads the conversation again from the start", async () => {
    const seeded = await seedQueuedConversation()
    const longText = (part: number) => `part ${part} `.repeat(Math.ceil((MEMO_CONVERSATION_WINDOW_CHARS * 0.45) / 7))
    const earlier = await withTransaction(pool, async (client) => {
      const ids: string[] = []
      for (const part of [0, 1, 2, 3]) {
        ids.push(
          await addMessage(client, seeded, BigInt(10 + part), {
            text: longText(part),
            createdAt: new Date(Date.UTC(2026, 6, 1, 10, part)),
          })
        )
      }
      return ids
    })
    const memorized: string[][] = []
    const revising = () => serviceWith({ memorized, classify: async () => ({ ...worthy, shouldReviseExisting: true }) })
    await serviceWith({ memorized }).processBatch(testWorkspaceId, seeded.streamId)
    await revising().processBatch(testWorkspaceId, seeded.streamId)

    await withTransaction(pool, async (client) => {
      await MessageRepository.softDelete(client, testWorkspaceId, earlier[1])
      await retireMemosCitingDeletedMessage(client, testWorkspaceId, seeded.streamId, earlier[1])
      await queueMemoConversations(client, testWorkspaceId, seeded.streamId, [seeded.conversationId], {
        rereadFromStart: true,
      })
    })
    await revising().processBatch(testWorkspaceId, seeded.streamId)

    expect([...memorized[2]].sort()).toEqual([earlier[0], earlier[2]].sort())
  })

  test("a conversation judged not worthy writes no memo, is not asked again while unchanged, and is asked again once a message is added", async () => {
    const seeded = await seedQueuedConversation([1n])
    const [first] = (await ConversationRepository.findById(pool, testWorkspaceId, seeded.conversationId))!.messageIds
    const classified: string[][] = []
    const notWorthy = serviceWith({
      classify: async (conversation) => {
        classified.push(conversation.messageIds)
        return { ...worthy, isKnowledgeWorthy: false }
      },
    })

    await notWorthy.processBatch(testWorkspaceId, seeded.streamId)
    await withTransaction(pool, (client) => requeue(client, seeded))
    await notWorthy.processBatch(testWorkspaceId, seeded.streamId)
    const added = await withTransaction(pool, async (client) => {
      const id = await addMessage(client, seeded, 2n)
      await requeue(client, seeded)
      return id
    })
    await notWorthy.processBatch(testWorkspaceId, seeded.streamId)

    expect({
      classified,
      memos: await memoCount(seeded.conversationId),
      state: await pendingState(seeded.conversationId),
    }).toEqual({
      classified: [[first], [first, added]],
      memos: 0,
      state: { processed: true, fingerprint: expect.any(String), failedAttempts: 0 },
    })
  })

  test("the next batch retries a failed item and captures it", async () => {
    const seeded = await seedQueuedConversation()

    await serviceWith({ classify: fail }).processBatch(testWorkspaceId, seeded.streamId)
    await serviceWith({}).processBatch(testWorkspaceId, seeded.streamId)

    expect(await pendingState(seeded.conversationId)).toEqual({
      processed: true,
      fingerprint: expect.any(String),
      failedAttempts: 1,
    })
    expect(await memoCount(seeded.conversationId)).toBe(1)
  })

  test(`gives up after ${MEMO_MAX_FAILED_ATTEMPTS} failed attempts`, async () => {
    const seeded = await seedQueuedConversation()
    const failing = serviceWith({ classify: fail })

    for (let attempt = 0; attempt < MEMO_MAX_FAILED_ATTEMPTS; attempt++) {
      await failing.processBatch(testWorkspaceId, seeded.streamId)
    }

    expect(await pendingState(seeded.conversationId)).toEqual({
      processed: true,
      fingerprint: null,
      failedAttempts: MEMO_MAX_FAILED_ATTEMPTS,
    })
  })

  test("should keep a conversation pending when a new message requeues it while the batch runs", async () => {
    const seeded = await seedQueuedConversation()
    let requeued = false
    const service = serviceWith({
      classify: async () => {
        if (!requeued) {
          requeued = true
          await withTransaction(pool, async (client) => {
            await addMessage(client, seeded, 3n)
            await requeue(client, seeded)
          })
        }
        return worthy
      },
    })

    await service.processBatch(testWorkspaceId, seeded.streamId)

    expect((await pendingState(seeded.conversationId)).processed).toBe(false)
  })

  test("should not count a failed attempt when a spend limit denies classification", async () => {
    const seeded = await seedQueuedConversation()
    const denied = serviceWith({
      classify: async () => {
        throw new AISpendDeniedError(
          { workspaceId: testWorkspaceId, functionId: "memo-classify-conversation" },
          "workspace_limit"
        )
      },
    })

    for (let attempt = 0; attempt < MEMO_MAX_FAILED_ATTEMPTS; attempt++) {
      await denied.processBatch(testWorkspaceId, seeded.streamId)
    }

    expect(await pendingState(seeded.conversationId)).toEqual({
      processed: false,
      fingerprint: null,
      failedAttempts: 0,
    })
  })

  test("a batch started while another runs on the same stream makes no model call", async () => {
    const seeded = await seedQueuedConversation()
    let classifyCalls = 0
    let firstEntered!: () => void
    const entered = new Promise<void>((resolve) => (firstEntered = resolve))
    let releaseFirst!: () => void
    const held = new Promise<void>((resolve) => (releaseFirst = resolve))
    const service = serviceWith({
      classify: async () => {
        if (++classifyCalls === 1) {
          firstEntered()
          await held
        }
        throw new Error("provider unavailable")
      },
    })

    const first = service.processBatch(testWorkspaceId, seeded.streamId)
    await entered
    await service.processBatch(testWorkspaceId, seeded.streamId)
    releaseFirst()
    await first

    expect({ classifyCalls, ...(await pendingState(seeded.conversationId)) }).toEqual({
      classifyCalls: 1,
      processed: false,
      fingerprint: null,
      failedAttempts: 1,
    })
  })

  test("a batch whose claim lapsed and was taken over saves nothing", async () => {
    const seeded = await seedQueuedConversation()
    let classifyCalls = 0
    const slow = serviceWith({
      classify: async () => {
        if (++classifyCalls === 1) {
          await pool.query(`UPDATE memo_stream_state SET batch_claim_expires_at = NOW() WHERE stream_id = $1`, [
            seeded.streamId,
          ])
          await serviceWith({}).processBatch(testWorkspaceId, seeded.streamId)
        }
        return worthy
      },
    })

    const result = await slow.processBatch(testWorkspaceId, seeded.streamId)

    expect({ result, memos: await memoCount(seeded.conversationId) }).toEqual({
      result: { processed: 0, memosCreated: 0 },
      memos: 1,
    })
  })

  test("switching memory off cannot commit while a save that passed the memory gate is writing", async () => {
    const seeded = await seedQueuedConversation()
    const findNearDuplicate = MemoRepository.findNearDuplicate
    let switchError: { code?: string } | undefined
    const spy = spyOn(MemoRepository, "findNearDuplicate").mockImplementation(async (...args) => {
      const client = await pool.connect()
      try {
        await client.query("SET lock_timeout = '200ms'")
        await StreamRepository.update(client, testWorkspaceId, seeded.streamId, { memoryMode: MemoryModes.OFF })
      } catch (error) {
        switchError = error as { code?: string }
      } finally {
        await client.query("RESET lock_timeout")
        client.release()
      }
      return findNearDuplicate(...args)
    })

    try {
      await serviceWith({}).processBatch(testWorkspaceId, seeded.streamId)
    } finally {
      spy.mockRestore()
    }

    expect({ switchError: switchError?.code, memos: await memoCount(seeded.conversationId) }).toEqual({
      switchError: "55P03",
      memos: 1,
    })
  })
})
