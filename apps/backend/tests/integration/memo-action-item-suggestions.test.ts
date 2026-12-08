import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { KnowledgeType, SavedSuggestionStatus } from "@threahq/types"
import {
  ConversationRepository,
  MessageFormatter,
  Memorizer,
  MemoExplorerService,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  type ConversationClassification,
  type ConversationClassifier,
  StubReranker,
  unpinnedResidency,
} from "@threahq/memory"
import { createThreaMemoryHost, threaActorDirectory, threaCaptureTimeline } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { SavedMessagesService } from "../../src/features/saved-messages"
import { SavedSuggestionsService, suggestCapturedActionItems } from "../../src/features/saved-suggestions"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import {
  conversationId,
  memoId,
  messageId,
  pendingItemId,
  savedSuggestionId,
  streamId,
  userId,
  workspaceId,
} from "../../src/lib/id"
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

  async function listed(user: string, status: SavedSuggestionStatus = "suggested") {
    const { suggestions: rows } = await suggestions.list({ workspaceId: ws, userId: user, status })
    return rows.map((row) => ({ title: row.title, context: row.context, dueAt: row.dueAt, memoId: row.memoId }))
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

  test("an action item with no owner and a memo of another type suggest nothing", async () => {
    await seedWorkspace()
    await capture([
      { title: "Someone books the launch room", knowledgeType: "action_item", ownerUserId: null },
      { title: "Release notes ship on Fridays", knowledgeType: "decision", ownerUserId: ada.id },
    ])

    const { rows } = await pool.query("SELECT id FROM saved_suggestions WHERE workspace_id = $1", [ws])
    expect({ ada: await listed(ada.id), bea: await listed(bea.id), rows: rows.length }).toEqual({
      ada: [],
      bea: [],
      rows: 0,
    })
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

  test("a revision while pending updates the one pending suggestion in place", async () => {
    await seedWorkspace()
    const [first] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    const before = await pendingId(ada.id)

    const [revised] = await capture([
      {
        title: "Ada publishes the release notes by Thursday",
        knowledgeType: "action_item",
        ownerUserId: ada.id,
        dueAt: "2026-03-12T23:59:59+01:00",
        supersedesMemoIds: [first!],
      },
    ])

    expect({ pending: await listed(ada.id), sameRow: (await pendingId(ada.id)) === before }).toEqual({
      pending: [
        {
          title: "Ada publishes the release notes by Thursday",
          context: "Ada publishes the release notes by Thursday, as agreed in the channel.",
          dueAt: "2026-03-12T22:59:59.000Z",
          memoId: revised,
        },
      ],
      sameRow: true,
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

  test("an item restated in a conversation its owner is not in keeps that owner and their suggestion", async () => {
    await seedWorkspace()
    const [owed] = await capture(
      [{ title: "Cleo sends the DPA", knowledgeType: "action_item", ownerUserId: cleo.id }],
      null,
      undefined,
      [cleo.id, ada.id]
    )

    const [restated] = await capture([
      {
        title: "Cleo sends the DPA by Monday",
        knowledgeType: "action_item",
        ownerUserId: cleo.id,
        dueAt: "2026-03-16T23:59:59+01:00",
        supersedesMemoIds: [owed!],
      },
    ])

    expect({
      owner: (await MemoRepository.findById(pool, ws, restated!))?.ownerUserId,
      cleo: (await listed(cleo.id)).map((row) => ({ title: row.title, memoId: row.memoId })),
    }).toEqual({ owner: cleo.id, cleo: [{ title: "Cleo sends the DPA by Monday", memoId: restated }] })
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

  test("an owner hears when their pending item is retired or handed to someone else", async () => {
    await seedWorkspace()
    const [done, handed] = await capture([
      { title: "Ada books the venue", knowledgeType: "action_item", ownerUserId: ada.id },
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    const heardAtCapture = (await eventsFor(ada.id)).length
    await capture([], [done!])
    const [taken] = await capture([
      {
        title: "Bea publishes the release notes",
        knowledgeType: "action_item",
        ownerUserId: bea.id,
        supersedesMemoIds: [handed!],
      },
    ])

    expect({ ada: (await eventsFor(ada.id)).slice(heardAtCapture), bea: await eventsFor(bea.id) }).toEqual({
      ada: [done, handed],
      bea: [taken],
    })
  })

  test("editing an item's text refreshes its owner's pending suggestion and tells them", async () => {
    await seedWorkspace()
    const [todo] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    const heardAtCapture = (await eventsFor(ada.id)).length

    await new MemoExplorerService({
      host: threaHost,
      pool,
      embeddingService: { embed: async () => Array.from({ length: 1536 }, () => 0) } as never,
      reranker: new StubReranker(),
    }).update(
      ws,
      todo!,
      { accessibleStreamIds: [channel], userId: ada.id, audiences: [{ kind: "users", userIds: [ada.id] }] },
      { title: "Ada publishes the release notes and the changelog", abstract: "Notes and changelog go out Friday." }
    )

    expect({ pending: await listed(ada.id), heard: (await eventsFor(ada.id)).slice(heardAtCapture) }).toEqual({
      pending: [
        {
          title: "Ada publishes the release notes and the changelog",
          context: "Notes and changelog go out Friday.",
          dueAt: null,
          memoId: todo,
        },
      ],
      heard: [todo],
    })
  })

  test("an action item shown done hides its pending suggestion, and accepting that suggestion still works", async () => {
    await seedWorkspace()
    const [todo] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    const hidden = await pendingId(ada.id)

    await capture([], [todo!])
    const accepted = await suggestions.accept({ workspaceId: ws, userId: ada.id, suggestionId: hidden })

    expect({
      memo: (await MemoRepository.findById(pool, ws, todo!))?.status,
      pendingAfterRetire: await listed(ada.id),
      accepted: { status: accepted.suggestion.status, savedTitle: accepted.saved.title },
    }).toEqual({
      memo: "superseded",
      pendingAfterRetire: [],
      accepted: { status: "accepted", savedTitle: "Ada publishes the release notes" },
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

  test("an open item older than the stream's newest twenty memos is still listed and retired", async () => {
    await seedWorkspace()
    const [todo] = await capture([
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    for (let batch = 0; batch < 4; batch++) {
      await capture(
        Array.from({ length: 5 }, (_, i) => ({
          title: `Decision ${batch}-${i} on the release train`,
          knowledgeType: "decision" as const,
          ownerUserId: null,
        }))
      )
    }

    await capture([], [todo!], {
      classifyConversation: async (_conversation, _messages, _existing, openActionItems) => ({
        ...worthy,
        isKnowledgeWorthy: false,
        confidence: 0.2,
        settlesOpenActionItem: openActionItems.some((memo) => memo.id === todo),
      }),
    })

    const { rows } = await pool.query<{ active: number }>(
      "SELECT count(*)::int AS active FROM memos WHERE workspace_id = $1 AND status = 'active'",
      [ws]
    )
    expect({
      newerActive: rows[0]!.active,
      memo: (await MemoRepository.findById(pool, ws, todo!))?.status,
      pending: await listed(ada.id),
    }).toEqual({ newerActive: 20, memo: "superseded", pending: [] })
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

  /** Suggestions in one transaction for memos that do not exist, so the pending list hides every one. */
  async function recordHidden(owner: string, count: number): Promise<void> {
    const conversation = conversationId()
    await withTransaction(pool, (client) =>
      suggestCapturedActionItems(client, {
        workspaceId: ws,
        streamId: channel,
        memos: Array.from({ length: count }, (_, i) => ({
          memoId: memoId(),
          title: `Retired item ${i}`,
          abstract: `Retired item ${i}.`,
          knowledgeType: "action_item" as const,
          sourceMessageIds: [messageId()],
          conversationId: conversation,
          ownerUserId: owner,
          dueAt: null,
          replacesMemoIds: [],
        })),
      })
    )
  }

  async function page(user: string, limit: number, cursor?: string) {
    const result = await suggestions.list({ workspaceId: ws, userId: user, status: "suggested", limit, cursor })
    return { titles: result.suggestions.map((row) => row.title), nextCursor: result.nextCursor }
  }

  test("an open item behind more than a page of hidden ones is listed", async () => {
    await seedWorkspace()
    await capture([{ title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id }])
    await recordHidden(ada.id, 5)

    expect(await page(ada.id, 2)).toEqual({ titles: ["Ada publishes the release notes"], nextCursor: null })
  })

  test("an open item behind more hidden ones than a list request ever read is on the first page", async () => {
    await seedWorkspace()
    await capture([{ title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id }])
    await recordHidden(ada.id, 260)

    expect(await page(ada.id, 50)).toEqual({ titles: ["Ada publishes the release notes"], nextCursor: null })
  })

  test("a pending list of only hidden items comes back empty with no cursor once read to the end", async () => {
    await seedWorkspace()
    await recordHidden(ada.id, 3)

    expect(await page(ada.id, 2)).toEqual({ titles: [], nextCursor: null })
  })

  test("following the cursor returns every open item once", async () => {
    await seedWorkspace()
    await capture([
      { title: "Ada books the venue", knowledgeType: "action_item", ownerUserId: ada.id },
      { title: "Ada publishes the release notes", knowledgeType: "action_item", ownerUserId: ada.id },
      { title: "Ada renews the domain", knowledgeType: "action_item", ownerUserId: ada.id },
    ])
    await recordHidden(ada.id, 2)

    const first = await page(ada.id, 1)
    const second = await page(ada.id, 1, first.nextCursor!)
    const third = await page(ada.id, 1, second.nextCursor!)

    expect({
      titles: [...first.titles, ...second.titles, ...third.titles].sort(),
      lastCursor: third.nextCursor,
    }).toEqual({
      titles: ["Ada books the venue", "Ada publishes the release notes", "Ada renews the domain"],
      lastCursor: null,
    })
  })

  test("a suggestion made before memos fed them still lists", async () => {
    await seedWorkspace()
    await pool.query(
      `INSERT INTO saved_suggestions (id, workspace_id, user_id, stream_id, conversation_id, title, context, confidence)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [savedSuggestionId(), ws, ada.id, channel, conversationId(), "Ada renews the domain", null, 0.9]
    )

    expect(await listed(ada.id)).toEqual([{ title: "Ada renews the domain", context: null, dueAt: null, memoId: null }])
  })
})
