import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { KnowledgeType, SavedSuggestionStatus } from "@threahq/types"
import {
  ConversationRepository,
  MessageFormatter,
  Memorizer,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  type ConversationClassification,
  type ConversationClassifier,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost, threaActorDirectory, threaCaptureTimeline } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { SavedMessagesService } from "../../src/features/saved-messages"
import { SavedSuggestionsService } from "../../src/features/saved-suggestions"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

const threaHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
  settlesOpenActionItem: false,
}

interface MemoAnswer {
  title: string
  knowledgeType: KnowledgeType
  ownerUserId: string | null
  dueAt?: string | null
  supersedesMemoIds?: string[]
}

describe("suggestions from captured action items", () => {
  let pool: Pool
  let suggestions: SavedSuggestionsService
  let ws: string
  let channel: string
  let ada: { id: string; name: string }
  let bea: { id: string; name: string }
  let cleo: { id: string; name: string }
  let nextSequence = 1n

  beforeAll(async () => {
    pool = await setupTestDatabase()
    suggestions = new SavedSuggestionsService({ pool, savedItemCreator: new SavedMessagesService({ pool }) })
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seedWorkspace(): Promise<void> {
    ws = workspaceId()
    channel = streamId()
    await withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Action Item Suggestions",
        slug: `memo-action-item-suggestions-${ws}`,
        createdBy: workosUserId,
      })
      ada = await addTestMember(client, ws, workosUserId)
      bea = await addTestMember(client, ws, userId())
      cleo = await addTestMember(client, ws, userId())
      await StreamRepository.insert(client, {
        id: channel,
        workspaceId: ws,
        type: "channel",
        visibility: "public",
        createdBy: ada.id,
      })
    })
  }

  async function seedMessage(author: string): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      id,
      workspaceId: ws,
      streamId: channel,
      sequence: nextSequence++,
      authorId: author,
      authorType: "user",
      ...testMessageContent("the release notes go out on Friday"),
    })
    return id
  }

  /** One conversation between two people (Ada and Bea unless named), memorized in its own batch into the memos `answer` lists. */
  async function capture(
    answer: MemoAnswer[],
    retiresMemoIds: string[] | null = null,
    classifier: ConversationClassifier = { classifyConversation: async () => worthy },
    authors: [string, string] = [ada.id, bea.id]
  ): Promise<string[]> {
    const conversation = conversationId()
    const messages = [await seedMessage(authors[0]), await seedMessage(authors[1])]
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id: conversation,
        streamId: channel,
        workspaceId: ws,
      })
      await ConversationRepository.addPrimaryMessage(client, ws, conversation, messages[0]!, authors[0])
      await ConversationRepository.addPrimaryMessage(client, ws, conversation, messages[1]!, authors[1])
      await PendingItemRepository.queue(client, [
        { id: pendingItemId(), workspaceId: ws, streamId: channel, itemType: "conversation", itemId: conversation },
      ])
    })

    const generateObject = async () => ({
      value: {
        memos: answer.map((memo) => ({
          title: memo.title,
          abstract: `${memo.title}, as agreed in the channel.`,
          knowledgeType: memo.knowledgeType,
          keyPoints: [],
          tags: [],
          sourceMessageIds: messages,
          supersedesMemoIds: memo.supersedesMemoIds ?? null,
          ownerUserId: memo.ownerUserId,
          dueAt: memo.dueAt ?? null,
        })),
        retiresMemoIds,
      },
    })
    await new MemoService({
      host: threaHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier,
      memorizer: new Memorizer(
        { generateObject } as unknown as AI,
        { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
        new MessageFormatter(threaActorDirectory)
      ),
      embeddingService: {
        embedBatch: async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0)),
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    }).processBatch(ws, channel)

    const { rows } = await pool.query<{ id: string }>(
      "SELECT id FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2 ORDER BY title",
      [ws, conversation]
    )
    return rows.map((row) => row.id)
  }

  /** The memo each `saved_suggestion:upserted` event sent to `user` carried, oldest first. */
  async function eventsFor(user: string): Promise<(string | null)[]> {
    const { rows } = await pool.query<{ memo_id: string | null }>(
      `SELECT payload->'suggestion'->>'memoId' AS memo_id FROM outbox
       WHERE event_type = 'saved_suggestion:upserted' AND payload->>'workspaceId' = $1 AND payload->>'targetUserId' = $2
       ORDER BY id`,
      [ws, user]
    )
    return rows.map((row) => row.memo_id)
  }

  async function listed(user: string, status: SavedSuggestionStatus = "suggested") {
    const { suggestions: rows } = await suggestions.list({ workspaceId: ws, userId: user, status })
    return rows.map((row) => ({ title: row.title, context: row.context, dueAt: row.dueAt, memoId: row.memoId }))
  }

  async function pendingId(user: string): Promise<string> {
    const { suggestions: rows } = await suggestions.list({ workspaceId: ws, userId: user, status: "suggested" })
    return rows[0]!.id
  }

  test("a captured action item with an owner is suggested to that owner alone, with its outbox event", async () => {
    await seedWorkspace()
    const [memo] = await capture([
      {
        title: "Ada publishes the release notes",
        knowledgeType: "action_item",
        ownerUserId: ada.id,
        dueAt: "2026-03-13T23:59:59+01:00",
      },
    ])

    const { rows: events } = await pool.query<{ payload: { targetUserId: string; suggestion: { memoId: string } } }>(
      "SELECT payload FROM outbox WHERE event_type = 'saved_suggestion:upserted' AND payload->>'workspaceId' = $1",
      [ws]
    )
    expect({
      ada: await listed(ada.id),
      bea: await listed(bea.id),
      events: events.map(({ payload }) => ({ targetUserId: payload.targetUserId, memoId: payload.suggestion.memoId })),
    }).toEqual({
      ada: [
        {
          title: "Ada publishes the release notes",
          context: "Ada publishes the release notes, as agreed in the channel.",
          dueAt: "2026-03-13T22:59:59.000Z",
          memoId: memo,
        },
      ],
      bea: [],
      events: [{ targetUserId: ada.id, memoId: memo }],
    })
  })

  test("an item restated in a private channel its owner has left keeps that owner but suggests nothing to them", async () => {
    await seedWorkspace()
    await pool.query("UPDATE streams SET visibility = 'private' WHERE workspace_id = $1 AND id = $2", [ws, channel])
    await StreamMemberRepository.insertMany(pool, ws, channel, [ada.id, bea.id, cleo.id])
    const [owed] = await capture(
      [{ title: "Cleo sends the DPA", knowledgeType: "action_item", ownerUserId: cleo.id }],
      null,
      undefined,
      [cleo.id, ada.id]
    )
    await StreamMemberRepository.delete(pool, ws, channel, cleo.id)

    const [restated] = await capture([
      {
        title: "Cleo sends the DPA by Monday",
        knowledgeType: "action_item",
        ownerUserId: cleo.id,
        supersedesMemoIds: [owed!],
      },
    ])

    expect({
      owner: (await MemoRepository.findById(pool, ws, restated!))?.ownerUserId,
      cleo: await listed(cleo.id),
      events: await eventsFor(cleo.id),
    }).toEqual({ owner: cleo.id, cleo: [], events: [owed!, owed!] })
  })

  test("a revision after a dismiss keeps the dismissal and points it at the new memo", async () => {
    await seedWorkspace()
    const [first] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    await suggestions.dismiss({ workspaceId: ws, userId: ada.id, suggestionId: await pendingId(ada.id) })

    const [revised] = await capture([
      {
        title: "Ada publishes the release notes and the changelog",
        knowledgeType: "action_item",
        ownerUserId: ada.id,
        supersedesMemoIds: [first!],
      },
    ])

    expect({ pending: await listed(ada.id), dismissed: await listed(ada.id, "dismissed") }).toEqual({
      pending: [],
      dismissed: [
        {
          title: "Ada publishes the release notes and the changelog",
          context: "Ada publishes the release notes and the changelog, as agreed in the channel.",
          dueAt: null,
          memoId: revised,
        },
      ],
    })
  })

  test("a hand-over moves the suggestion from the previous owner to the new one", async () => {
    await seedWorkspace()
    const [first] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])

    const [handedOver] = await capture([
      {
        title: "Bea publishes the release notes",
        knowledgeType: "action_item",
        ownerUserId: bea.id,
        supersedesMemoIds: [first!],
      },
    ])

    expect({ ada: await listed(ada.id), bea: (await listed(bea.id)).map((row) => row.memoId) }).toEqual({
      ada: [],
      bea: [handedOver],
    })
  })

  test("a completion said in a later conversation retires the item and clears the owner's pending suggestion", async () => {
    await seedWorkspace()
    const [todo] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])

    // Not worth a memo of its own: only settling the listed item carries it to the memorizer.
    const shown: string[][] = []
    await capture([], [todo!], {
      classifyConversation: async (_conversation, _messages, _existing, openActionItems) => {
        shown.push(openActionItems.map((memo) => memo.id))
        return {
          ...worthy,
          isKnowledgeWorthy: false,
          confidence: 0.2,
          settlesOpenActionItem: openActionItems.length > 0,
        }
      },
    })

    expect({
      shown,
      memo: (await MemoRepository.findById(pool, ws, todo!))?.status,
      pending: await listed(ada.id),
    }).toEqual({ shown: [[todo!]], memo: "superseded", pending: [] })
  })

  test("recording the same capture twice leaves one suggestion and one event", async () => {
    await seedWorkspace()
    const [memoId] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    const memo = (await MemoRepository.findById(pool, ws, memoId!))!

    await withTransaction(pool, (client) =>
      threaCaptureTimeline.recordCaptured(client, {
        workspaceId: ws,
        streamId: channel,
        memos: [
          {
            memoId: memo.id,
            title: memo.title,
            abstract: memo.abstract,
            knowledgeType: memo.knowledgeType,
            sourceMessageIds: memo.sourceMessageIds,
            conversationId: memo.sourceConversationId,
            ownerUserId: memo.ownerUserId,
            dueAt: memo.dueAt,
            replacesMemoIds: [],
          },
        ],
      })
    )

    const { rows: events } = await pool.query(
      "SELECT id FROM outbox WHERE event_type = 'saved_suggestion:upserted' AND payload->>'workspaceId' = $1",
      [ws]
    )
    expect({ pending: (await listed(ada.id)).map((row) => row.memoId), events: events.length }).toEqual({
      pending: [memoId],
      events: 1,
    })
  })
})
