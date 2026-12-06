import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { KnowledgeType } from "@threahq/types"
import {
  ConversationRepository,
  MessageFormatter,
  Memorizer,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  queueMemoConversations,
  type ConversationClassification,
  type ConversationClassifier,
  unpinnedResidency,
} from "@threahq/memory"
import { threaActorDirectory, createThreaMemoryHost } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, memoId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

/** A unit vector along `axis`, or the zero vector, which is near nothing. */
function vectorAlong(axis: number | null): number[] {
  return Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0))
}

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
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
    channel: string,
    messageCount = 2
  ): Promise<{ id: string; messages: string[] }> {
    const id = conversationId()
    const messages: string[] = []
    for (let i = 0; i < messageCount; i++) messages.push(await seedMessage(ws, author, channel))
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

  async function supersededBy(ws: string, id: string): Promise<string | null | undefined> {
    const { rows } = await pool.query<{ superseded_by_memo_id: string | null }>(
      "SELECT superseded_by_memo_id FROM memos WHERE workspace_id = $1 AND id = $2",
      [ws, id]
    )
    return rows[0]?.superseded_by_memo_id
  }

  async function memoTitlesOf(ws: string, conversation: string): Promise<string[]> {
    const { rows } = await pool.query<{ title: string }>(
      "SELECT title FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2 ORDER BY title",
      [ws, conversation]
    )
    return rows.map((row) => row.title)
  }

  /** The production memorizer, behind a model that writes no memo and names `retiresMemoIds`. */
  function serviceRetiring(retiresMemoIds: string[], whileModelRuns?: () => Promise<void>): MemoService {
    return serviceAnswering(async () => {
      await whileModelRuns?.()
      return { memos: [], retiresMemoIds }
    })
  }

  /** The production memorizer, behind a model that answers each conversation by its id. */
  function serviceAnswering(
    answer: (conversationId: string) => Promise<unknown>,
    embed: (text: string) => number[] = () => vectorAlong(null),
    classifier: ConversationClassifier = { classifyConversation: async () => worthy }
  ): MemoService {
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
      classifier,
      memorizer,
      embeddingService: { embedBatch: async (texts: string[]) => texts.map(embed) } as never,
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

  test("should retire the open item on the first batch when a one-message active conversation settles it", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const done = await queueConversation(ws, author, channel, 1)
    const shown: string[][] = []

    await serviceAnswering(async () => ({ memos: [], retiresMemoIds: [todo] }), undefined, {
      classifyConversation: async (_conversation, _messages, _existing, openActionItems) => {
        shown.push(openActionItems.map((memo) => memo.id))
        return { ...worthy, isKnowledgeWorthy: false, settlesOpenActionItem: true }
      },
    }).processBatch(ws, channel)

    const [todoAfter, conversation] = await Promise.all([
      MemoRepository.findById(pool, ws, todo),
      ConversationRepository.findById(pool, ws, done.id),
    ])
    expect({
      conversation: { status: conversation?.status, messageIds: conversation?.messageIds },
      shown,
      todo: { status: todoAfter?.status, revisionReason: todoAfter?.revisionReason },
      queued: await isQueued(ws, done.id),
    }).toEqual({
      conversation: { status: "active", messageIds: done.messages },
      shown: [[todo]],
      todo: { status: "superseded", revisionReason: expect.stringContaining("Action item done or dropped") },
      queued: false,
    })
  })

  test("should retire a conversation's own action item when a later message, worth no memo itself, shows it done", async () => {
    const { ws, author, channel } = await seedChannel()
    const conversation = await queueConversation(ws, author, channel)
    await serviceAnswering(async () => ({
      memos: [
        {
          title: "Kim renews the staging certificate",
          abstract: "Kim renews the staging certificate before the demo.",
          knowledgeType: "action_item",
          keyPoints: [],
          tags: [],
          sourceMessageIds: conversation.messages,
          supersedesMemoIds: null,
        },
      ],
      retiresMemoIds: null,
    })).processBatch(ws, channel)
    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2",
      [ws, conversation.id]
    )
    const own = rows.map((row) => row.id)
    const done = await seedMessage(ws, author, channel)
    await withTransaction(pool, async (client) => {
      await ConversationRepository.addPrimaryMessage(client, ws, conversation.id, done, author)
      await queueMemoConversations(client, ws, channel, [conversation.id])
    })

    await serviceAnswering(async () => ({ memos: [], retiresMemoIds: own }), undefined, {
      classifyConversation: async () => ({
        ...worthy,
        isKnowledgeWorthy: false,
        confidence: 0.2,
        shouldReviseExisting: true,
      }),
    }).processBatch(ws, channel)

    expect({
      own: await Promise.all(own.map((id) => memoStatus(ws, id))),
      queued: await isQueued(ws, conversation.id),
    }).toEqual({ own: ["superseded"], queued: false })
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

  test("should defer a completion whose hand-over was dropped as a duplicate, then retire the duplicate next batch", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const duplicate = await seedMemo(ws, author, channel, "Pelle renews the staging certificate", "action_item")
    await MemoRepository.updateEmbedding(pool, ws, duplicate, vectorAlong(0))
    const handOver = await queueConversation(ws, author, channel)
    const completion = await queueConversation(ws, author, channel)
    const handOverAbstract = "Pelle took over renewing the staging certificate from Kim."
    const followUp = {
      title: "Staging certificates renew yearly",
      abstract: "The team agreed staging certificates renew once a year.",
      knowledgeType: "decision",
      keyPoints: [],
      tags: [],
      sourceMessageIds: completion.messages,
      supersedesMemoIds: null,
    }
    const embed = (text: string) => vectorAlong(text === handOverAbstract ? 0 : null)

    await serviceAnswering(
      async (conversation) =>
        conversation === handOver.id
          ? {
              memos: [
                {
                  title: "Pelle renews the staging certificate",
                  abstract: handOverAbstract,
                  knowledgeType: "action_item",
                  keyPoints: [],
                  tags: [],
                  sourceMessageIds: handOver.messages,
                  supersedesMemoIds: [todo],
                },
              ],
              retiresMemoIds: null,
            }
          : { memos: [followUp], retiresMemoIds: [todo] },
      embed
    ).processBatch(ws, channel)

    const afterFirst = {
      todo: { status: await memoStatus(ws, todo), supersededBy: await supersededBy(ws, todo) },
      duplicate: await memoStatus(ws, duplicate),
      completionQueued: await isQueued(ws, completion.id),
      completionMemos: await memoTitlesOf(ws, completion.id),
    }

    await serviceAnswering(async () => ({ memos: [followUp], retiresMemoIds: [duplicate] }), embed).processBatch(
      ws,
      channel
    )

    expect({
      afterFirst,
      afterNext: {
        todo: await memoStatus(ws, todo),
        duplicate: await memoStatus(ws, duplicate),
        completionQueued: await isQueued(ws, completion.id),
        handOverMemos: await memoTitlesOf(ws, handOver.id),
        completionMemos: await memoTitlesOf(ws, completion.id),
      },
    }).toEqual({
      afterFirst: {
        todo: { status: "superseded", supersededBy: duplicate },
        duplicate: "active",
        completionQueued: true,
        completionMemos: [],
      },
      afterNext: {
        todo: "superseded",
        duplicate: "superseded",
        completionQueued: false,
        handOverMemos: [],
        completionMemos: ["Staging certificates renew yearly"],
      },
    })
  })

  test("should defer a second hand-over whose first was dropped as a duplicate, then hand the duplicate on next batch", async () => {
    const { ws, author, channel } = await seedChannel()
    const todo = await seedMemo(ws, author, channel, "Kim renews the staging certificate", "action_item")
    const duplicate = await seedMemo(ws, author, channel, "Pelle renews the staging certificate", "action_item")
    await MemoRepository.updateEmbedding(pool, ws, duplicate, vectorAlong(0))
    const handOver = await queueConversation(ws, author, channel)
    const secondHandOver = await queueConversation(ws, author, channel)
    const handOverAbstract = "Pelle took over renewing the staging certificate from Kim."
    const handOverMemo = (
      sourceMessageIds: string[],
      supersedesMemoIds: string[],
      title: string,
      abstract: string
    ) => ({
      title,
      abstract,
      knowledgeType: "action_item",
      keyPoints: [],
      tags: [],
      sourceMessageIds,
      supersedesMemoIds,
    })
    const toSam = (supersedes: string) => ({
      memos: [
        handOverMemo(
          secondHandOver.messages,
          [supersedes],
          "Sam renews the staging certificate",
          "Sam took over renewing the staging certificate."
        ),
      ],
      retiresMemoIds: null,
    })
    const embed = (text: string) => vectorAlong(text === handOverAbstract ? 0 : null)

    await serviceAnswering(
      async (conversation) =>
        conversation === handOver.id
          ? {
              memos: [
                handOverMemo(handOver.messages, [todo], "Pelle renews the staging certificate", handOverAbstract),
              ],
              retiresMemoIds: null,
            }
          : toSam(todo),
      embed
    ).processBatch(ws, channel)
    const queuedAfterFirst = await isQueued(ws, secondHandOver.id)

    await serviceAnswering(async () => toSam(duplicate), embed).processBatch(ws, channel)

    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2",
      [ws, secondHandOver.id]
    )
    expect({
      queuedAfterFirst,
      todo: await memoStatus(ws, todo),
      duplicate: { status: await memoStatus(ws, duplicate), supersededBy: await supersededBy(ws, duplicate) },
      handOverMemos: await memoTitlesOf(ws, handOver.id),
      secondHandOverMemos: await memoTitlesOf(ws, secondHandOver.id),
    }).toEqual({
      queuedAfterFirst: true,
      todo: "superseded",
      duplicate: { status: "superseded", supersededBy: rows[0]?.id },
      handOverMemos: [],
      secondHandOverMemos: ["Sam renews the staging certificate"],
    })
  })
})
