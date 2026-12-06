import type { AI } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { ConversationStatuses, type KnowledgeType } from "@threahq/types"
import { ConversationRepository } from "../../src/features/conversations"
import { Memorizer, MemoRepository, MemoService, PendingItemRepository } from "../../src/features/memos"
import type { ConversationClassification } from "../../src/features/memos/classifier"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import type { ConfigResolver } from "../../src/lib/ai/config-resolver"
import { MessageFormatter } from "../../src/lib/ai/message-formatter"
import { conversationId, memoId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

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

  async function queueConversation(ws: string, author: string, channel: string): Promise<void> {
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
  }

  /** The production memorizer, behind a model that writes no memo and names `retiresMemoIds`. */
  function serviceRetiring(retiresMemoIds: string[]): MemoService {
    const memorizer = new Memorizer(
      { generateObject: async () => ({ value: { memos: [], retiresMemoIds } }) } as unknown as AI,
      { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
      new MessageFormatter()
    )
    return new MemoService({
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
})
