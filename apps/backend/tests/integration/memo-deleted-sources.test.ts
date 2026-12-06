import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import type { Pool, PoolClient } from "pg"
import {
  ConversationStatuses,
  MemoStatuses,
  MemoryModes,
  StreamTypes,
  Visibilities,
  type MemoryMode,
  type StreamType,
  type Visibility,
} from "@threahq/types"
import {
  ConversationMessagesChangedError,
  ConversationRepository,
  MemoAccumulatorHandler,
  MemoExplorerService,
  MemoRepository,
  MemoService,
  PendingItemRepository,
  StubEmbeddingService,
  StubReranker,
  type ConversationClassification,
  unpinnedResidency,
} from "@threahq/memory"
import { plan, processChunk } from "../../src/features/memos/deleted-sources-backfill"
import { MessageRepository, type Message } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import type { OutboxEvent } from "../../src/lib/outbox"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import {
  conversationId,
  memoId,
  messageId,
  pendingItemId,
  streamId,
  userEncryptionKeyId,
  userId,
  workspaceId,
} from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"
import { createThreaMemoryHost } from "../../src/features/memos"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

const worthy: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.9,
}

class TestableMemoAccumulatorHandler extends MemoAccumulatorHandler {
  run(event: OutboxEvent): Promise<void> {
    return this["processEvent"](event)
  }
}

describe("memo sources: deleted and edited messages", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserId: string
  let handler: TestableMemoAccumulatorHandler

  interface Seeded {
    streamId: string
    conversationId: string
    messageIds: string[]
  }

  /** A resolved two-message conversation in its own public channel, with nothing queued. */
  async function seedConversation(
    memoryMode: MemoryMode = MemoryModes.AUTO,
    stream: { type: StreamType; visibility: Visibility; originWorkspaceId?: string } = {
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PUBLIC,
    }
  ): Promise<Seeded> {
    const seeded: Seeded = { streamId: streamId(), conversationId: conversationId(), messageIds: [] }
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: seeded.streamId,
        workspaceId: testWorkspaceId,
        ...stream,
        slug: `c-${seeded.streamId.slice(-8)}`,
        createdBy: testUserId,
        memoryMode,
      })
      await StreamMemberRepository.insert(client, testWorkspaceId, seeded.streamId, testUserId)
      await ConversationRepository.insert(client, {
        id: seeded.conversationId,
        streamId: seeded.streamId,
        workspaceId: testWorkspaceId,
        status: ConversationStatuses.RESOLVED,
      })
      for (const [index, text] of ["the rollout starts on Monday", "and the flag defaults to off"].entries()) {
        const id = messageId()
        await MessageRepository.insert(client, {
          workspaceId: testWorkspaceId,
          id,
          streamId: seeded.streamId,
          sequence: BigInt(index + 1),
          authorId: testUserId,
          authorType: "user",
          ...testMessageContent(text),
        })
        await ConversationRepository.addPrimaryMessage(client, testWorkspaceId, seeded.conversationId, id, testUserId)
        seeded.messageIds.push(id)
      }
    })
    return seeded
  }

  async function seedMemo(seeded: Seeded, sourceMessageIds: string[]): Promise<string> {
    const id = memoId()
    await MemoRepository.insert(pool, {
      id,
      workspaceId: testWorkspaceId,
      memoType: "conversation",
      sourceConversationId: seeded.conversationId,
      title: "Rollout plan",
      abstract: "The rollout starts on Monday with the flag off.",
      keyPoints: [],
      sourceMessageIds,
      participantIds: [testUserId],
      knowledgeType: "decision",
      tags: [],
      status: MemoStatuses.ACTIVE,
    })
    return id
  }

  async function queue(client: PoolClient, seeded: Seeded) {
    await PendingItemRepository.queue(client, [
      {
        id: pendingItemId(),
        workspaceId: testWorkspaceId,
        streamId: seeded.streamId,
        itemType: "conversation",
        itemId: seeded.conversationId,
      },
    ])
  }

  /** A thread under the conversation's first message, holding one reply. */
  async function seedThreadReply(seeded: Seeded): Promise<{ threadId: string; replyId: string }> {
    const threadId = streamId()
    const replyId = messageId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id: threadId,
        workspaceId: testWorkspaceId,
        type: StreamTypes.THREAD,
        visibility: Visibilities.PUBLIC,
        parentStreamId: seeded.streamId,
        rootStreamId: seeded.streamId,
        parentAnchorId: seeded.messageIds[0],
        createdBy: testUserId,
        memoryMode: MemoryModes.AUTO,
      })
      await MessageRepository.insert(client, {
        workspaceId: testWorkspaceId,
        id: replyId,
        streamId: threadId,
        sequence: 1n,
        authorId: testUserId,
        authorType: "user",
        ...testMessageContent("the flag flips on Wednesday"),
      })
    })
    return { threadId, replyId }
  }

  async function deleteMessage(seeded: { streamId: string }, id: string): Promise<void> {
    const deleted = await MessageRepository.softDelete(pool, testWorkspaceId, id)
    await handler.run({
      id: 1n,
      eventType: "message:deleted",
      createdAt: new Date(),
      payload: {
        workspaceId: testWorkspaceId,
        streamId: seeded.streamId,
        messageId: id,
        deletedAt: deleted!.deletedAt!.toISOString(),
      },
    } as unknown as OutboxEvent)
  }

  /** Resolves once `deletion` has finished, or is waiting on the stream's memo save lock. */
  async function finishedOrBlocked(deletion: Promise<void>, rootStreamId: string): Promise<void> {
    let finished = false
    void deletion.finally(() => {
      finished = true
    })
    while (!finished) {
      const { rows } = await pool.query(
        `SELECT 1 FROM pg_locks
         WHERE locktype = 'advisory' AND NOT granted
           AND objid::bigint = hashtext($1)::bigint & 4294967295`,
        [`memo-batch:${rootStreamId}`]
      )
      if (rows.length > 0) return
      await Bun.sleep(10)
    }
  }

  async function editMessage(seeded: Seeded, id: string): Promise<void> {
    await handler.run({
      id: 1n,
      eventType: "message:edited",
      createdAt: new Date(),
      payload: {
        workspaceId: testWorkspaceId,
        streamId: seeded.streamId,
        event: { eventType: "message_edited", streamId: seeded.streamId, payload: { messageId: id } },
      },
    } as unknown as OutboxEvent)
  }

  /** A batch whose memorizer captures one memo citing every message it was shown. */
  function capturingService(classify: () => Promise<ConversationClassification> = async () => worthy): MemoService {
    return new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: classify },
      memorizer: {
        memorizeConversation: async (_formatted: string, context: { content: { id: string }[] }) => ({
          memos: [
            {
              title: "Rollout plan",
              abstract: "The rollout starts on Monday with the flag off.",
              keyPoints: [],
              sourceMessageIds: context.content.map((m) => m.id),
              knowledgeType: "decision",
              tags: [],
            },
          ],
          retiresMemoIds: [],
        }),
      } as never,
      embeddingService: {
        embedBatch: async () => [Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))],
      } as never,
      messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
    })
  }

  async function activeMemosCiting(id: string): Promise<number> {
    return (await MemoRepository.findActiveCitingMessage(pool, testWorkspaceId, id)).length
  }

  async function memoStatus(id: string): Promise<string | undefined> {
    return (await MemoRepository.findById(pool, testWorkspaceId, id))?.status
  }

  async function isQueued(seeded: Seeded): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT processed_at FROM memo_pending_items WHERE workspace_id = $1 AND item_id = $2 AND stream_id = $3`,
      [testWorkspaceId, seeded.conversationId, seeded.streamId]
    )
    return rows.length === 1 && rows[0].processed_at === null
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    handler = new TestableMemoAccumulatorHandler(pool, memoryHost.streams)
    testWorkspaceId = workspaceId()
    const workosUserId = userId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Memo Deleted Sources",
        slug: `memo-deleted-sources-${testWorkspaceId}`,
        createdBy: workosUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, workosUserId)).id
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("a batch shows the model only the messages that are not deleted", async () => {
    const seeded = await seedConversation()
    const [deletedId, liveId] = seeded.messageIds
    await MessageRepository.softDelete(pool, testWorkspaceId, deletedId)
    await withTransaction(pool, (client) => queue(client, seeded))
    const formatted: string[][] = []
    const memorized: string[][] = []

    await new MemoService({
      host: memoryHost,
      analyticsReporter: new DisabledAnalyticsReporter(),
      pool,
      classifier: { classifyConversation: async () => worthy },
      memorizer: {
        memorizeConversation: async (_formatted: string, context: { content: { id: string }[] }) => {
          memorized.push(context.content.map((m) => m.id))
          return { memos: [], retiresMemoIds: [] }
        },
      } as never,
      embeddingService: {
        embedBatch: async (texts: string[]) =>
          texts.map(() => Array.from({ length: 1536 }, (_, i) => (i === 2 ? 1 : 0))),
      } as never,
      messageFormatter: {
        formatMessages: async (_db: unknown, _ws: string, messages: Message[]) => {
          formatted.push(messages.map((m) => m.id))
          return "formatted transcript"
        },
      } as never,
    }).processBatch(testWorkspaceId, seeded.streamId)

    expect({ formatted, memorized }).toEqual({ formatted: [[liveId]], memorized: [[liveId]] })
  })

  test("memo detail leaves out deleted source messages", async () => {
    const seeded = await seedConversation()
    const [deletedId, liveId] = seeded.messageIds
    const memo = await seedMemo(seeded, seeded.messageIds)
    await MessageRepository.softDelete(pool, testWorkspaceId, deletedId)

    const detail = await new MemoExplorerService({
      host: memoryHost,
      pool,
      embeddingService: new StubEmbeddingService(),
      reranker: new StubReranker(),
    }).getById(testWorkspaceId, memo, {
      accessibleStreamIds: [seeded.streamId],
      userId: testUserId,
      audiences: [{ kind: "users", userIds: [testUserId] }],
    })

    expect(detail?.sourceMessages.map((m) => m.id)).toEqual([liveId])
  })

  test("deleting every source of a memo archives it", async () => {
    const seeded = await seedConversation()
    const [onlySourceId] = seeded.messageIds
    const memo = await seedMemo(seeded, [onlySourceId])

    await deleteMessage(seeded, onlySourceId)

    expect(await memoStatus(memo)).toBe(MemoStatuses.ARCHIVED)
  })

  test("deleting a source in a shared copy or a sealed stream leaves its memo and queues nothing", async () => {
    const copy = await seedConversation(MemoryModes.AUTO, {
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PUBLIC,
      originWorkspaceId: workspaceId(),
    })
    const sealed = await seedConversation()
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: sealed.streamId,
      workspaceId: testWorkspaceId,
      ownerUserId: testUserId,
      ownerUserKeyId: userEncryptionKeyId(),
    })
    const copyMemo = await seedMemo(copy, [copy.messageIds[0]])
    const sealedMemo = await seedMemo(sealed, [sealed.messageIds[0]])

    await deleteMessage(copy, copy.messageIds[0])
    await deleteMessage(sealed, sealed.messageIds[0])

    expect({
      copy: [await memoStatus(copyMemo), await isQueued(copy)],
      sealed: [await memoStatus(sealedMemo), await isQueued(sealed)],
    }).toEqual({ copy: [MemoStatuses.ACTIVE, false], sealed: [MemoStatuses.ACTIVE, false] })
  })

  test("deleting one of several sources supersedes the memo and requeues its conversation", async () => {
    const seeded = await seedConversation()
    const memo = await seedMemo(seeded, seeded.messageIds)

    await deleteMessage(seeded, seeded.messageIds[0])

    expect({ status: await memoStatus(memo), queued: await isQueued(seeded) }).toEqual({
      status: MemoStatuses.SUPERSEDED,
      queued: true,
    })
  })

  test("deleting a source a memo inherited from an older conversation requeues the memo's own conversation", async () => {
    const older = await seedConversation()
    const later = await seedConversation()
    const memo = await seedMemo(later, [...older.messageIds, ...later.messageIds])

    await deleteMessage(older, older.messageIds[0])

    expect({ status: await memoStatus(memo), queued: await isQueued(later) }).toEqual({
      status: MemoStatuses.SUPERSEDED,
      queued: true,
    })
  })

  test("superseding memos reports only the ones that were still active", async () => {
    const seeded = await seedConversation()
    const active = await seedMemo(seeded, seeded.messageIds)
    const archived = await seedMemo(seeded, seeded.messageIds)
    await MemoRepository.archiveMany(pool, testWorkspaceId, [archived])

    const retired = await MemoRepository.markSuperseded(pool, testWorkspaceId, [active, archived], "revised", null)

    expect({ retired, archived: await memoStatus(archived) }).toEqual({
      retired: [active],
      archived: MemoStatuses.ARCHIVED,
    })
  })

  test("deleting one of several sources of a saved memo supersedes it", async () => {
    const seeded = await seedConversation()
    const memo = memoId()
    await MemoRepository.insert(pool, {
      id: memo,
      workspaceId: testWorkspaceId,
      memoType: "message",
      sourceMessageId: seeded.messageIds[0],
      title: "Rollout plan",
      abstract: "The rollout starts on Monday with the flag off.",
      keyPoints: [],
      sourceMessageIds: seeded.messageIds,
      participantIds: [testUserId],
      knowledgeType: "decision",
      tags: [],
      status: MemoStatuses.ACTIVE,
    })

    await deleteMessage(seeded, seeded.messageIds[1])

    expect(await memoStatus(memo)).toBe(MemoStatuses.SUPERSEDED)
  })

  test("deleting a message no memo cites leaves memos alone and requeues its conversation", async () => {
    const seeded = await seedConversation()
    const memo = await seedMemo(seeded, [seeded.messageIds[1]])

    await deleteMessage(seeded, seeded.messageIds[0])

    expect({ status: await memoStatus(memo), queued: await isQueued(seeded) }).toEqual({
      status: MemoStatuses.ACTIVE,
      queued: true,
    })
  })

  test("with memory off, deleting a source still retires the memo but queues nothing", async () => {
    const seeded = await seedConversation(MemoryModes.OFF)
    const memo = await seedMemo(seeded, seeded.messageIds)

    await deleteMessage(seeded, seeded.messageIds[0])

    expect({ status: await memoStatus(memo), queued: await isQueued(seeded) }).toEqual({
      status: MemoStatuses.SUPERSEDED,
      queued: false,
    })
  })

  test("a message deleted while the model calls run is not cited by the saved memos", async () => {
    const seeded = await seedConversation()
    await withTransaction(pool, (client) => queue(client, seeded))
    const [deletedId] = seeded.messageIds

    await capturingService(async () => {
      await deleteMessage(seeded, deletedId)
      return worthy
    }).processBatch(testWorkspaceId, seeded.streamId)

    expect({ citing: await activeMemosCiting(deletedId), queued: await isQueued(seeded) }).toEqual({
      citing: 0,
      queued: true,
    })
  })

  test("a message deleted while a batch saves aborts the save, and the conversation stays queued", async () => {
    const seeded = await seedConversation()
    await withTransaction(pool, (client) => queue(client, seeded))
    const [deletedId] = seeded.messageIds
    const findNearDuplicate = MemoRepository.findNearDuplicate
    let deletion: Promise<void> | undefined
    const spy = spyOn(MemoRepository, "findNearDuplicate").mockImplementation(async (...args) => {
      deletion ??= deleteMessage(seeded, deletedId)
      await finishedOrBlocked(deletion, seeded.streamId)
      return findNearDuplicate(...args)
    })

    let aborted: unknown
    try {
      aborted = await capturingService()
        .processBatch(testWorkspaceId, seeded.streamId)
        .then(
          () => null,
          (error: unknown) => error
        )
      await deletion
    } finally {
      spy.mockRestore()
    }

    expect({
      aborted: aborted instanceof ConversationMessagesChangedError ? aborted.conversationIds : aborted,
      citing: await activeMemosCiting(deletedId),
      queued: await isQueued(seeded),
    }).toEqual({
      aborted: [seeded.conversationId],
      citing: 0,
      queued: true,
    })
  })

  test("a thread message deleted while save_memo saves in that thread retires the memo", async () => {
    const seeded = await seedConversation()
    const { threadId, replyId } = await seedThreadReply(seeded)
    const findNearDuplicate = MemoRepository.findNearDuplicate
    let deletion: Promise<void> | undefined
    const spy = spyOn(MemoRepository, "findNearDuplicate").mockImplementation(async (...args) => {
      deletion ??= deleteMessage({ streamId: threadId }, replyId)
      await finishedOrBlocked(deletion, seeded.streamId)
      return findNearDuplicate(...args)
    })

    try {
      await capturingService().saveMemo({
        workspaceId: testWorkspaceId,
        streamId: threadId,
        sessionId: null,
        sourceStreamIds: [threadId, seeded.streamId],
        provenanceStreamIds: [],
        audience: null,
        requiresBrowse: true,
        title: "Flag flip",
        abstract: "The flag flips on Wednesday.",
        keyPoints: [],
        tags: [],
        knowledgeType: "decision",
        sourceMessageIds: [replyId],
      })
      await deletion
    } finally {
      spy.mockRestore()
    }

    expect(await activeMemosCiting(replyId)).toBe(0)
  })

  describe("reflective capture", () => {
    async function capture(
      seeded: Seeded,
      cited: { streamId: string; messageId: string },
      onClassify: () => Promise<void>
    ): Promise<string[][]> {
      const session = `session_${seeded.conversationId}`
      await capturingService(async () => {
        await onClassify()
        return worthy
      }).captureSessionReflection({
        workspaceId: testWorkspaceId,
        streamId: seeded.streamId,
        sessionId: session,
        digest: "Trigger: when does the flag flip?",
        anchorMessageId: seeded.messageIds[0],
        participantIds: [testUserId],
        citedStreamIds: [cited.streamId],
        citedMessageIds: [cited.messageId],
        requiresBrowse: false,
      })
      const { rows } = await pool.query(`SELECT source_message_ids FROM memos WHERE source_session_id = $1`, [session])
      return rows.map((row) => row.source_message_ids)
    }

    test("research deleted while the model calls run captures nothing", async () => {
      const seeded = await seedConversation()
      const { threadId, replyId } = await seedThreadReply(seeded)

      const sources = await capture(seeded, { streamId: threadId, messageId: replyId }, () =>
        deleteMessage({ streamId: threadId }, replyId)
      )

      expect(sources).toEqual([])
    })

    test("an anchor deleted while the model calls run captures nothing", async () => {
      const seeded = await seedConversation()
      const { threadId, replyId } = await seedThreadReply(seeded)

      const sources = await capture(seeded, { streamId: threadId, messageId: replyId }, () =>
        deleteMessage(seeded, seeded.messageIds[0])
      )

      expect(sources).toEqual([])
    })
  })

  test("editing a message requeues its conversation", async () => {
    const seeded = await seedConversation()

    await editMessage(seeded, seeded.messageIds[0])

    expect(await isQueued(seeded)).toBe(true)
  })

  describe("editing a source of a saved memo", () => {
    async function seedSavedMemo(
      seeded: Seeded,
      tier: { scope: "workspace" | "user"; scopeUserId: string | null } = { scope: "workspace", scopeUserId: null }
    ): Promise<string> {
      const id = memoId()
      await MemoRepository.insert(pool, {
        id,
        workspaceId: testWorkspaceId,
        memoType: "message",
        sourceMessageId: seeded.messageIds[0],
        title: "Rollout plan",
        abstract: "The rollout starts on Monday with the flag off.",
        keyPoints: [],
        sourceMessageIds: seeded.messageIds,
        participantIds: [testUserId],
        knowledgeType: "decision",
        tags: [],
        status: MemoStatuses.ACTIVE,
        ...tier,
      })
      return id
    }

    async function edit(seeded: Seeded, text: string): Promise<void> {
      const { contentJson, contentMarkdown } = testMessageContent(text)
      await MessageRepository.updateContent(pool, testWorkspaceId, seeded.messageIds[0], contentJson, contentMarkdown)
      await editMessage(seeded, seeded.messageIds[0])
    }

    /** Runs a batch whose classifier answers `revise`, returning the memo ids it was shown. */
    async function reconsider(seeded: Seeded, revise: boolean, supersedes: string[] = []): Promise<string[]> {
      const shown: string[] = []
      await new MemoService({
        host: memoryHost,
        analyticsReporter: new DisabledAnalyticsReporter(),
        pool,
        classifier: {
          classifyConversation: async (_conversation: unknown, _formatted: string, existing: { id: string }[]) => {
            shown.push(...existing.map((memo) => memo.id))
            return { ...worthy, shouldReviseExisting: revise }
          },
        },
        memorizer: {
          memorizeConversation: async () => ({ memos: [], retiresMemoIds: [] }),
          reviseMemo: async (_formatted: string, context: { content: { id: string }[] }) => ({
            memos: [
              {
                title: "Rollout plan",
                abstract: "The rollout starts on Tuesday with the flag off.",
                keyPoints: [],
                sourceMessageIds: context.content.map((m) => m.id),
                knowledgeType: "decision",
                tags: [],
                supersedesMemoIds: supersedes,
              },
            ],
            retiresMemoIds: [],
          }),
        } as never,
        embeddingService: {
          embedBatch: async () => [Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0))],
        } as never,
        messageFormatter: { formatMessages: async () => "formatted transcript" } as never,
      }).processBatch(testWorkspaceId, seeded.streamId)
      return shown
    }

    test("a typo fix keeps the memo", async () => {
      const seeded = await seedConversation()
      const memo = await seedSavedMemo(seeded)

      await edit(seeded, "the rollout starts on Monday!")
      const shown = await reconsider(seeded, false)

      expect({ shown, status: await memoStatus(memo) }).toEqual({ shown: [memo], status: MemoStatuses.ACTIVE })
    })

    test("an edit that changes the knowledge lets the revision supersede the memo", async () => {
      const seeded = await seedConversation()
      const memo = await seedSavedMemo(seeded)

      await edit(seeded, "the rollout starts on Tuesday")
      await reconsider(seeded, true, [memo])
      const revised = (await MemoRepository.findActiveCitingMessage(pool, testWorkspaceId, seeded.messageIds[0])).map(
        ({ memo: active }) => ({ parentMemoId: active.parentMemoId, abstract: active.abstract })
      )

      expect({ status: await memoStatus(memo), revised }).toEqual({
        status: MemoStatuses.SUPERSEDED,
        revised: [{ parentMemoId: memo, abstract: "The rollout starts on Tuesday with the flag off." }],
      })
    })

    test("a private memo, or one made after the edit, is not shown to the channel's batch", async () => {
      const seeded = await seedConversation()
      const privateMemo = await seedSavedMemo(seeded, { scope: "user", scopeUserId: testUserId })

      await edit(seeded, "the rollout starts on Tuesday")
      const afterEdit = await seedSavedMemo(seeded)
      const shown = await reconsider(seeded, false)

      expect({
        shown,
        privateMemo: await memoStatus(privateMemo),
        afterEdit: await memoStatus(afterEdit),
      }).toEqual({ shown: [], privateMemo: MemoStatuses.ACTIVE, afterEdit: MemoStatuses.ACTIVE })
    })

    test("in a private scratchpad, its owner's memos are shown whatever their tier", async () => {
      const seeded = await seedConversation(MemoryModes.AUTO, {
        type: StreamTypes.SCRATCHPAD,
        visibility: Visibilities.PRIVATE,
      })
      const workspaceMemo = await seedSavedMemo(seeded)
      const ownerMemo = await seedSavedMemo(seeded, { scope: "user", scopeUserId: testUserId })

      await edit(seeded, "the rollout starts on Tuesday")
      const shown = await reconsider(seeded, false)

      expect(shown.sort()).toEqual([workspaceMemo, ownerMemo].sort())
    })
  })

  test("the backfill retires memos whose sources were deleted before deletes retired them", async () => {
    const seeded = await seedConversation()
    const [deletedId, liveId] = seeded.messageIds
    const onlyDeleted = await seedMemo(seeded, [deletedId])
    const partlyDeleted = await seedMemo(seeded, [deletedId, liveId])
    await MessageRepository.softDelete(pool, testWorkspaceId, deletedId)

    const planned = (await plan({ pool }, testWorkspaceId)).flatMap((chunk) => chunk.ids)
    const firstRun = await processChunk({ pool }, testWorkspaceId, { ids: [deletedId] })
    const queued = await isQueued(seeded)
    const secondRun = await processChunk({ pool }, testWorkspaceId, { ids: [deletedId] })

    expect({
      planned: planned.includes(deletedId),
      firstRun,
      secondRun,
      queued,
      onlyDeleted: await memoStatus(onlyDeleted),
      partlyDeleted: await memoStatus(partlyDeleted),
    }).toEqual({
      planned: true,
      firstRun: { processed: 2 },
      secondRun: { processed: 0 },
      queued: true,
      onlyDeleted: MemoStatuses.ARCHIVED,
      partlyDeleted: MemoStatuses.SUPERSEDED,
    })
  })

  test("should leave a shared copy's deleted sources to its host when the backfill plans", async () => {
    const seeded = await seedConversation(MemoryModes.AUTO, {
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PUBLIC,
      originWorkspaceId: workspaceId(),
    })
    const [deletedId] = seeded.messageIds
    await seedMemo(seeded, [deletedId])
    await MessageRepository.softDelete(pool, testWorkspaceId, deletedId)

    const planned = (await plan({ pool }, testWorkspaceId)).flatMap((chunk) => chunk.ids)

    expect(planned).not.toContain(deletedId)
  })
})
