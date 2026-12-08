import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { ConversationStatuses, type KnowledgeType } from "@threahq/types"
import {
  ConversationRepository,
  MessageFormatter,
  Memorizer,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  type ConversationClassification,
  unpinnedResidency,
} from "@threahq/memory"
import { threaActorDirectory, createThreaMemoryHost } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, memoId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
  containsActionItems: false,
}

describe("memo capture: a conversation showing an action item done retires it with no successor", () => {
  let pool: Pool
  let nextSequence = 1n

  async function seedChannel(): Promise<{ ws: string; author: string; channel: string }> {
    const ws = workspaceId()
    const channel = streamId()
    return withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Action Item Retire",
        slug: `memo-action-item-retire-${ws}`,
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

  async function seedMessage(ws: string, author: string, channel: string): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      id,
      workspaceId: ws,
      streamId: channel,
      sequence: nextSequence++,
      authorId: author,
      authorType: "user",
      ...testMessageContent("the staging certificate is renewed"),
    })
    return id
  }

  async function seedMemo(
    ws: string,
    author: string,
    channel: string,
    title: string,
    knowledgeType: KnowledgeType
  ): Promise<string> {
    const id = memoId()
    const source = await seedMessage(ws, author, channel)
    await MemoRepository.insert(pool, {
      id,
      workspaceId: ws,
      memoType: "message",
      sourceMessageId: source,
      title,
      abstract: title,
      sourceMessageIds: [source],
      participantIds: [],
      knowledgeType,
      tags: [],
    })
    return id
  }

  async function queueConversation(
    ws: string,
    author: string,
    channel: string
  ): Promise<{ id: string; messages: string[] }> {
    const id = conversationId()
    const messages = [await seedMessage(ws, author, channel), await seedMessage(ws, author, channel)]
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id,
        streamId: channel,
        workspaceId: ws,
        status: ConversationStatuses.RESOLVED,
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

  async function isQueued(ws: string, conversation: string): Promise<boolean> {
    const { rows } = await pool.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM memo_pending_items WHERE workspace_id = $1 AND item_id = $2",
      [ws, conversation]
    )
    return rows.length === 1 && rows[0]?.processed_at === null
  }

  async function memoStatus(ws: string, id: string): Promise<string | undefined> {
    return (await MemoRepository.findById(pool, ws, id))?.status
  }

  /** The production memorizer, behind a model that writes no memo and names `retiresMemoIds`. */
  function serviceRetiring(retiresMemoIds: string[], whileModelRuns?: () => Promise<void>): MemoService {
    return serviceAnswering(async () => {
      await whileModelRuns?.()
      return { memos: [], retiresMemoIds }
    })
  }

  /** The production memorizer, behind a model that answers each conversation by its id. */
  function serviceAnswering(answer: (conversationId: string) => Promise<unknown>): MemoService {
    const generateObject = async (params: {
      telemetry: { metadata: { subjectRefs: { type: string; id: string }[] } }
    }) => {
      const conversation = params.telemetry.metadata.subjectRefs.find((ref) => ref.type === "conversation")
      return { value: await answer(conversation?.id ?? "") }
    }
    const memorizer = new Memorizer(
      { generateObject } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter(threaActorDirectory)
    )
    return new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => worthy },
      memorizer,
      embeddingService: {
        embedBatch: async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0)),
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should retire the shown action item and keep the decision it was also handed, writing no memo", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const decision = await seedMemo(ws, author, channel, "Staging uses a 90-day certificate", "decision")
    await queueConversation(ws, author, channel)

    await serviceRetiring([todo, decision, "memo_unknown"]).processBatch(ws, channel)

    const [todoAfter, decisionAfter] = await Promise.all([
      MemoRepository.findById(pool, ws, todo),
      MemoRepository.findById(pool, ws, decision),
    ])
    const memoCount = await pool.query<{ count: string }>("SELECT count(*) FROM memos WHERE workspace_id = $1", [ws])
    expect({
      todo: { status: todoAfter?.status, revisionReason: todoAfter?.revisionReason },
      decision: decisionAfter?.status,
      memoCount: Number(memoCount.rows[0]?.count),
    }).toEqual({
      todo: { status: "superseded", revisionReason: expect.stringContaining("Action item done or dropped") },
      decision: "active",
      memoCount: 2,
    })
  })

  test("should keep the action item and requeue the conversation when a message it read is deleted while the model runs", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const conversation = await queueConversation(ws, author, channel)

    await serviceRetiring([todo], async () => {
      await MessageRepository.softDelete(pool, ws, conversation.messages[1]!)
    }).processBatch(ws, channel)

    expect({ todo: await memoStatus(ws, todo), queued: await isQueued(ws, conversation.id) }).toEqual({
      todo: "active",
      queued: true,
    })
  })

  test("should retire the memo an earlier conversation in the batch handed the action item on to", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const handOver = await queueConversation(ws, author, channel)
    const completion = await queueConversation(ws, author, channel)

    await serviceAnswering(async (conversation) =>
      conversation === handOver.id
        ? {
            memos: [
              {
                title: "Pelle renews the staging certificate",
                abstract: "Pelle took over renewing the staging certificate from Kim.",
                knowledgeType: "action_item",
                keyPoints: [],
                tags: [],
                sourceMessageIds: handOver.messages,
                supersedesMemoIds: [todo],
              },
            ],
            retiresMemoIds: null,
          }
        : { memos: [], retiresMemoIds: [todo] }
    ).processBatch(ws, channel)

    const { rows } = await pool.query<{ status: string }>(
      "SELECT status FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2",
      [ws, handOver.id]
    )
    expect({ todo: await memoStatus(ws, todo), successors: rows.map((row) => row.status) }).toEqual({
      todo: "superseded",
      successors: ["superseded"],
    })
  })
})
