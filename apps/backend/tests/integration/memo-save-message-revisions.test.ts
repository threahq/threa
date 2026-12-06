import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { ConversationStatuses } from "@threahq/types"
import {
  ConversationMessagesChangedError,
  ConversationRepository,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  StubMemorizer,
  type ConversationClassification,
  type ConversationMemorizer,
  type MemorizerContext,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost } from "../../src/features/memos"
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
}

interface Channel {
  ws: string
  author: string
  channel: string
}

describe("memo save: message text that changed while the model ran", () => {
  let pool: Pool
  let nextSequence = 1n

  async function seedChannel(): Promise<Channel> {
    const ws = workspaceId()
    const channel = streamId()
    return withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Save Revisions",
        slug: `memo-save-revisions-${ws}`,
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

  async function seedMessage({ ws, author, channel }: Channel, text: string): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      id,
      workspaceId: ws,
      streamId: channel,
      sequence: nextSequence++,
      authorId: author,
      authorType: "user",
      ...testMessageContent(text),
    })
    return id
  }

  async function seedActionItem(seed: Channel): Promise<string> {
    const id = memoId()
    const source = await seedMessage(seed, "Kim will renew the staging certificate")
    await MemoRepository.insert(pool, {
      id,
      workspaceId: seed.ws,
      memoType: "message",
      sourceMessageId: source,
      title: "Kim renews the staging certificate",
      abstract: "Kim renews the staging certificate",
      sourceMessageIds: [source],
      participantIds: [],
      knowledgeType: "action_item",
      tags: [],
    })
    return id
  }

  async function seedConversation(
    seed: Channel,
    texts: string[],
    queued = true
  ): Promise<{ id: string; messages: string[] }> {
    const id = conversationId()
    const messages: string[] = []
    for (const text of texts) messages.push(await seedMessage(seed, text))
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id,
        streamId: seed.channel,
        workspaceId: seed.ws,
        status: ConversationStatuses.RESOLVED,
      })
      for (const message of messages) {
        await ConversationRepository.addPrimaryMessage(client, seed.ws, id, message, seed.author)
      }
      if (queued) {
        await PendingItemRepository.queue(client, [
          { id: pendingItemId(), workspaceId: seed.ws, streamId: seed.channel, itemType: "conversation", itemId: id },
        ])
      }
    })
    return { id, messages }
  }

  async function edit(ws: string, id: string, text: string): Promise<void> {
    const content = testMessageContent(text)
    await MessageRepository.updateContent(pool, ws, id, content.contentJson, content.contentMarkdown)
  }

  async function isQueued(ws: string, conversation: string): Promise<boolean> {
    const { rows } = await pool.query<{ processed_at: Date | null }>(
      "SELECT processed_at FROM memo_pending_items WHERE workspace_id = $1 AND item_id = $2",
      [ws, conversation]
    )
    return rows.length === 1 && rows[0]?.processed_at === null
  }

  async function abstractsOf(ws: string, conversation: string): Promise<string[]> {
    const { rows } = await pool.query<{ abstract: string }>(
      "SELECT abstract FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2",
      [ws, conversation]
    )
    return rows.map((row) => row.abstract)
  }

  async function capturedEventConversations(ws: string, channel: string): Promise<string[]> {
    const { rows } = await pool.query<{ conversation_id: string }>(
      `SELECT payload->>'conversationId' AS conversation_id FROM stream_events
       WHERE workspace_id = $1 AND stream_id = $2 AND event_type = 'memos:captured'`,
      [ws, channel]
    )
    return rows.map((row) => row.conversation_id)
  }

  /** Runs `whileModelRuns` inside the first memorizer call only, then answers as `memorizer` does. */
  function serviceWith(memorizer: ConversationMemorizer, whileModelRuns: () => Promise<void>): MemoService {
    let first = true
    const runOnce = async () => {
      if (!first) return
      first = false
      await whileModelRuns()
    }
    return new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => worthy },
      memorizer: {
        memorizeConversation: async (formatted: string, context: MemorizerContext) => {
          await runOnce()
          return memorizer.memorizeConversation(formatted, context)
        },
        reviseMemo: async (formatted: string, context: MemorizerContext) => {
          await runOnce()
          return memorizer.reviseMemo(formatted, context)
        },
      } as ConversationMemorizer,
      embeddingService: {
        embedBatch: async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0)),
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })
  }

  function retiring(memoIds: string[]): ConversationMemorizer {
    return {
      memorizeConversation: async () => ({ memos: [], retiresMemoIds: memoIds }),
      reviseMemo: async () => ({ memos: [], retiresMemoIds: memoIds }),
    }
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should write nothing for a conversation edited while the model ran, and capture the new text on the next batch", async () => {
    const seed = await seedChannel()
    const conversation = await seedConversation(seed, ["the release ships on Friday", "agreed, Friday it is"])
    const service = serviceWith(new StubMemorizer(), () =>
      edit(seed.ws, conversation.messages[0]!, "the release ships on Monday")
    )

    await service.processBatch(seed.ws, seed.channel)
    const afterEdit = {
      abstracts: await abstractsOf(seed.ws, conversation.id),
      queued: await isQueued(seed.ws, conversation.id),
    }
    await service.processBatch(seed.ws, seed.channel)

    expect({
      afterEdit,
      next: {
        abstracts: await abstractsOf(seed.ws, conversation.id),
        queued: await isQueued(seed.ws, conversation.id),
      },
    }).toEqual({
      afterEdit: { abstracts: [], queued: true },
      next: { abstracts: [expect.stringContaining("ships on Monday")], queued: false },
    })
  })

  test("should keep the action item a conversation would retire when its message is edited while the model ran, and retire it on the next batch", async () => {
    const seed = await seedChannel()
    const todo = await seedActionItem(seed)
    const conversation = await seedConversation(seed, ["the staging certificate is renewed", "thanks"])
    const service = serviceWith(retiring([todo]), () =>
      edit(seed.ws, conversation.messages[0]!, "the staging certificate is not renewed yet")
    )

    await service.processBatch(seed.ws, seed.channel)
    const afterEdit = {
      todo: (await MemoRepository.findById(pool, seed.ws, todo))?.status,
      queued: await isQueued(seed.ws, conversation.id),
    }
    await service.processBatch(seed.ws, seed.channel)

    expect({
      afterEdit,
      next: {
        todo: (await MemoRepository.findById(pool, seed.ws, todo))?.status,
        queued: await isQueued(seed.ws, conversation.id),
      },
    }).toEqual({
      afterEdit: { todo: "active", queued: true },
      next: { todo: "superseded", queued: false },
    })
  })

  test("should abort the save with nothing written while a writer holds a window message, and capture once it lets go", async () => {
    const seed = await seedChannel()
    const conversation = await seedConversation(seed, ["the release ships on Friday", "agreed, Friday it is"])
    const holder = await pool.connect()
    try {
      const service = serviceWith(new StubMemorizer(), async () => {
        await holder.query("BEGIN")
        await MessageRepository.findByIdForUpdate(holder, seed.ws, conversation.messages[1]!)
      })

      const aborted = await service.processBatch(seed.ws, seed.channel).then(
        () => null,
        (error: unknown) => error
      )
      const whileHeld = {
        aborted: aborted instanceof ConversationMessagesChangedError ? aborted.conversationIds : aborted,
        abstracts: await abstractsOf(seed.ws, conversation.id),
        captureEvents: await capturedEventConversations(seed.ws, seed.channel),
        queued: await isQueued(seed.ws, conversation.id),
      }
      await holder.query("ROLLBACK")
      await service.processBatch(seed.ws, seed.channel)

      expect({
        whileHeld,
        afterRelease: {
          abstracts: await abstractsOf(seed.ws, conversation.id),
          captureEvents: await capturedEventConversations(seed.ws, seed.channel),
          queued: await isQueued(seed.ws, conversation.id),
        },
      }).toEqual({
        whileHeld: { aborted: [conversation.id], abstracts: [], captureEvents: [], queued: true },
        afterRelease: {
          abstracts: [expect.stringContaining("ships on Friday")],
          captureEvents: [conversation.id],
          queued: false,
        },
      })
    } finally {
      await holder.query("ROLLBACK")
      holder.release()
    }
  })

  test("should save a conversation when only another conversation of the stream is edited while the model ran", async () => {
    const seed = await seedChannel()
    const conversation = await seedConversation(seed, ["the release ships on Friday", "agreed, Friday it is"])
    const other = await seedConversation(seed, ["lunch at noon?", "sure"], false)
    const service = serviceWith(new StubMemorizer(), () => edit(seed.ws, other.messages[0]!, "lunch at one?"))

    await service.processBatch(seed.ws, seed.channel)

    expect({
      abstracts: await abstractsOf(seed.ws, conversation.id),
      queued: await isQueued(seed.ws, conversation.id),
    }).toEqual({
      abstracts: [expect.stringContaining("ships on Friday")],
      queued: false,
    })
  })
})
