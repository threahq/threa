import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { ConversationStatuses, type KnowledgeType } from "@threahq/types"
import {
  ConversationRepository,
  MemoExplorerService,
  MessageFormatter,
  Memorizer,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  StubEmbeddingService,
  StubReranker,
  type CapturedMemo,
  type ConversationClassification,
  type MemoryHost,
  unpinnedResidency,
} from "@threahq/memory"
import { createMemoHandlers, createThreaMemoryHost, threaActorDirectory } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { conversationId, memoId, messageId, pendingItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

const threaHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
}

const TOKEN = "quillfern"

describe("action item owner and due date", () => {
  let pool: Pool
  let ws: string
  let ada: { id: string; name: string }
  let bea: { id: string; name: string }
  let open: string
  let closed: string
  let nextSequence = 1n

  async function seedMessage(stream: string, author: string): Promise<string> {
    const id = messageId()
    await MessageRepository.insert(pool, {
      id,
      workspaceId: ws,
      streamId: stream,
      sequence: nextSequence++,
      authorId: author,
      authorType: "user",
      ...testMessageContent("the vendor contract goes out signed"),
    })
    return id
  }

  async function seedMemo(
    stream: string,
    title: string,
    knowledgeType: KnowledgeType,
    ownerUserId: string | null,
    dueAt: Date | null = null
  ): Promise<string> {
    const id = memoId()
    const source = await seedMessage(stream, ada.id)
    await MemoRepository.insert(pool, {
      id,
      workspaceId: ws,
      memoType: "message",
      sourceMessageId: source,
      title: `${TOKEN} ${title}`,
      abstract: title,
      sourceMessageIds: [source],
      participantIds: [ada.id],
      knowledgeType,
      tags: [],
      ownerUserId,
      dueAt,
    })
    return id
  }

  /** Each test reads a whole workspace, so each gets its own. */
  async function seedWorkspace(): Promise<void> {
    ws = workspaceId()
    open = streamId()
    closed = streamId()
    await withTransaction(pool, async (client) => {
      const workosUserId = userId()
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Action Item Owner",
        slug: `memo-action-item-owner-${ws}`,
        createdBy: workosUserId,
      })
      ada = await addTestMember(client, ws, workosUserId)
      bea = await addTestMember(client, ws, userId())
      await StreamRepository.insert(client, {
        id: open,
        workspaceId: ws,
        type: "channel",
        visibility: "public",
        createdBy: ada.id,
      })
      await StreamRepository.insert(client, {
        id: closed,
        workspaceId: ws,
        type: "channel",
        visibility: "private",
        createdBy: bea.id,
      })
      await StreamMemberRepository.insert(client, ws, closed, bea.id)
    })
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  /** A resolved conversation between Ada and Bea in the open channel, queued for the next batch. */
  async function queueConversation(): Promise<{ conversation: string; messages: string[] }> {
    const conversation = conversationId()
    const messages = [await seedMessage(open, ada.id), await seedMessage(open, bea.id)]
    await withTransaction(pool, async (client) => {
      await ConversationRepository.insert(client, {
        id: conversation,
        streamId: open,
        workspaceId: ws,
        status: ConversationStatuses.RESOLVED,
      })
      await ConversationRepository.addPrimaryMessage(client, ws, conversation, messages[0]!, ada.id)
      await ConversationRepository.addPrimaryMessage(client, ws, conversation, messages[1]!, bea.id)
      await PendingItemRepository.queue(client, [
        { id: pendingItemId(), workspaceId: ws, streamId: open, itemType: "conversation", itemId: conversation },
      ])
    })
    return { conversation, messages }
  }

  test("a batch stores the owner a participant was named and the due date, and drops them where they do not belong", async () => {
    await seedWorkspace()
    const { conversation, messages } = await queueConversation()

    const item = (title: string, knowledgeType: KnowledgeType, ownerUserId: string, dueAt: string | null) => ({
      title,
      abstract: title,
      knowledgeType,
      keyPoints: [],
      tags: [],
      sourceMessageIds: messages,
      supersedesMemoIds: null,
      ownerUserId,
      dueAt,
    })
    const prompts: string[] = []
    const generateObject = async (params: { messages: { content: string }[] }) => {
      prompts.push(params.messages[1]?.content ?? "")
      return {
        value: {
          memos: [
            item("Ada sends the signed contract", "action_item", ada.id, "2026-03-13T23:59:59+01:00"),
            item("Someone outside renews the domain", "action_item", "usr_not_a_participant", null),
            item("Contracts are signed by two people", "decision", bea.id, "2026-03-13T23:59:59+01:00"),
          ],
          retiresMemoIds: null,
        },
      }
    }
    const captured: CapturedMemo[] = []
    const host: MemoryHost = {
      ...threaHost,
      captures: {
        ...threaHost.captures,
        recordCaptured: async (tx, params) => {
          captured.push(...params.memos)
          await threaHost.captures.recordCaptured(tx, params)
        },
      },
    }
    const service = new MemoService({
      host,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => worthy },
      memorizer: new Memorizer(
        { generateObject } as unknown as AI,
        { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
        new MessageFormatter(threaActorDirectory)
      ),
      embeddingService: {
        embedBatch: async (texts: string[]) => texts.map(() => Array.from({ length: 1536 }, () => 0)),
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })

    await service.processBatch(ws, open)

    const ids = (
      await pool.query<{ id: string }>(
        "SELECT id FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2 ORDER BY title",
        [ws, conversation]
      )
    ).rows.map((row) => row.id)
    const stored = await Promise.all(ids.map((id) => MemoRepository.findById(pool, ws, id)))
    expect({
      stored: stored.map((memo) => ({
        title: memo?.title,
        ownerUserId: memo?.ownerUserId,
        dueAt: memo?.dueAt?.toISOString() ?? null,
      })),
      captured: captured.map((memo) => ({
        title: memo.title,
        knowledgeType: memo.knowledgeType,
        ownerUserId: memo.ownerUserId,
        dueAt: memo.dueAt?.toISOString() ?? null,
      })),
      listsParticipants: prompts[0]?.includes(`- ${ada.name} (id: ${ada.id})\n- ${bea.name} (id: ${bea.id})`),
    }).toEqual({
      stored: [
        { title: "Ada sends the signed contract", ownerUserId: ada.id, dueAt: "2026-03-13T22:59:59.000Z" },
        { title: "Contracts are signed by two people", ownerUserId: null, dueAt: null },
        { title: "Someone outside renews the domain", ownerUserId: null, dueAt: null },
      ],
      captured: [
        {
          title: "Ada sends the signed contract",
          knowledgeType: "action_item",
          ownerUserId: ada.id,
          dueAt: "2026-03-13T22:59:59.000Z",
        },
        { title: "Someone outside renews the domain", knowledgeType: "action_item", ownerUserId: null, dueAt: null },
        { title: "Contracts are signed by two people", knowledgeType: "decision", ownerUserId: null, dueAt: null },
      ],
      listsParticipants: true,
    })
  })

  test("the owner filter returns only that owner's action items in streams the caller can read", async () => {
    await seedWorkspace()
    const due = new Date("2026-03-13T22:59:59.000Z")
    const mine = await seedMemo(open, "Ada sends the signed contract", "action_item", ada.id, due)
    await seedMemo(open, "Bea books the review room", "action_item", bea.id)
    await seedMemo(closed, "Ada drafts the private budget", "action_item", ada.id)
    await seedMemo(open, "Contracts are signed by two people", "decision", ada.id, due)

    const handlers = createMemoHandlers({
      pool,
      memoExplorerService: new MemoExplorerService({
        host: threaHost,
        pool,
        embeddingService: new StubEmbeddingService(),
        reranker: new StubReranker(),
      }),
    })
    const search = async (body: Record<string, unknown>) => {
      let sent: { results: Array<{ memo: { id: string; ownerUserId: string | null; dueAt: string | null } }> } = {
        results: [],
      }
      const res = {
        locals: {},
        json: (payload: typeof sent) => {
          sent = payload
        },
      } as unknown as Response
      await handlers.search({ user: { id: ada.id }, workspaceId: ws, body } as unknown as Request, res)
      return sent.results.map(({ memo }) => ({ id: memo.id, ownerUserId: memo.ownerUserId, dueAt: memo.dueAt }))
    }

    const expected = [{ id: mine, ownerUserId: ada.id, dueAt: "2026-03-13T22:59:59.000Z" }]
    expect({
      list: await search({ ownerUserId: ada.id }),
      exact: await search({ query: TOKEN, exact: true, ownerUserId: ada.id }),
      hybrid: await search({ query: TOKEN, ownerUserId: ada.id }),
    }).toEqual({ list: expected, exact: expected, hybrid: expected })
  })

  test("a second person's action item from the same conversation leaves the first person's item active", async () => {
    await seedWorkspace()
    const { conversation, messages } = await queueConversation()
    const sameEmbedding = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))
    const owners = [ada.id, bea.id]
    const generateObject = async () => ({
      value: {
        memos: [
          {
            title: "Reviews the migration before Friday",
            abstract: "Reviews the migration before Friday",
            knowledgeType: "action_item",
            keyPoints: [],
            tags: [],
            sourceMessageIds: messages,
            supersedesMemoIds: null,
            ownerUserId: owners.shift() ?? null,
            dueAt: null,
          },
        ],
        retiresMemoIds: null,
      },
    })
    const service = new MemoService({
      host: threaHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => ({ ...worthy, shouldReviseExisting: true }) },
      memorizer: new Memorizer(
        { generateObject } as unknown as AI,
        { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
        new MessageFormatter(threaActorDirectory)
      ),
      embeddingService: { embedBatch: async (texts: string[]) => texts.map(() => sameEmbedding) } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })

    await service.processBatch(ws, open)
    await withTransaction(pool, (client) =>
      PendingItemRepository.queue(client, [
        { id: pendingItemId(), workspaceId: ws, streamId: open, itemType: "conversation", itemId: conversation },
      ])
    )
    await service.processBatch(ws, open)

    const rows = await pool.query<{ owner_user_id: string | null; status: string }>(
      "SELECT owner_user_id, status FROM memos WHERE workspace_id = $1 AND source_conversation_id = $2 ORDER BY created_at, id",
      [ws, conversation]
    )
    expect(rows.rows).toEqual([
      { owner_user_id: ada.id, status: "active" },
      { owner_user_id: bea.id, status: "active" },
    ])
  })

  test("the same action item from two conversations is kept for each of two owners and deduped otherwise", async () => {
    type Owner = "ada" | "bea" | null
    const sameEmbedding = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))

    async function storedOwnersAfter(owners: Owner[]): Promise<Owner[]> {
      await seedWorkspace()
      const ids = { ada: ada.id, bea: bea.id }
      const idOf = (owner: Owner) => (owner ? ids[owner] : null)
      const pending = [...owners]
      let shown: string[] = []
      const generateObject = async () => ({
        value: {
          memos: [
            {
              title: "Reviews the migration before Friday",
              abstract: "Reviews the migration before Friday",
              knowledgeType: "action_item",
              keyPoints: [],
              tags: [],
              sourceMessageIds: shown,
              supersedesMemoIds: null,
              ownerUserId: idOf(pending.shift() ?? null),
              dueAt: null,
            },
          ],
          retiresMemoIds: null,
        },
      })
      const service = new MemoService({
        host: threaHost,
        analyticsReporter: new DisabledAnalyticsReporter(),
        pool,
        classifier: { classifyConversation: async () => worthy },
        memorizer: new Memorizer(
          { generateObject } as unknown as AI,
          { resolve: async () => ({ modelId: "test:model", temperature: 0 }) } as unknown as ConfigResolver,
          new MessageFormatter(threaActorDirectory)
        ),
        embeddingService: { embedBatch: async (texts: string[]) => texts.map(() => sameEmbedding) } as never,
        messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
      })

      for (const _ of owners) {
        shown = (await queueConversation()).messages
        await service.processBatch(ws, open)
      }

      const rows = await pool.query<{ owner_user_id: string | null }>(
        "SELECT owner_user_id FROM memos WHERE workspace_id = $1 AND status = 'active' ORDER BY created_at, id",
        [ws]
      )
      const names = new Map<string | null, Owner>([
        [ada.id, "ada"],
        [bea.id, "bea"],
      ])
      return rows.rows.map(({ owner_user_id }) => names.get(owner_user_id) ?? null)
    }

    expect({
      twoOwners: await storedOwnersAfter(["ada", "bea"]),
      sameOwner: await storedOwnersAfter(["ada", "ada"]),
      ownerThenNone: await storedOwnersAfter(["ada", null]),
      noneThenOwner: await storedOwnersAfter([null, "ada"]),
      neither: await storedOwnersAfter([null, null]),
    }).toEqual({
      twoOwners: ["ada", "bea"],
      sameOwner: ["ada"],
      ownerThenNone: ["ada"],
      noneThenOwner: [null],
      neither: [null],
    })
  })
})
