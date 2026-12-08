import { DisabledAnalyticsReporter, type AnalyticsEvent } from "@threahq/backend-common"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import {
  classificationFingerprint,
  ConversationRepository,
  MEMO_CAPTURE_OUTCOME_EVENT,
  MEMO_REFLECTIVE_MAX_MEMOS,
  MemoRepository,
  MemoService,
  MemoStreamStateRepository as StreamStateRepository,
  MemoryOutboxRepository,
  PendingItemRepository,
  unpinnedResidency,
  type Conversation,
  type ConversationClassification,
  type Memo,
  type MemoContent,
  type PendingMemoItem,
} from "@threahq/memory"
import type { Message } from "../messaging"
import { OutboxRepository } from "../../lib/outbox"
import {
  RecordMessageRepository,
  RecordStreamRepository,
  RecordUserRepository,
  type RecordStream,
} from "@threahq/record"
import { StreamEventRepository, StreamRepository, type Stream } from "../streams"
import type { StreamEvent } from "../streams"
import * as streamsModule from "../streams"
import { MessageRepository } from "../messaging"
import { LinkPreviewRepository } from "../link-previews"
import { StreamContextRepository } from "../stream-context"
import { WorkspaceSettingsRepository } from "../workspace-settings"
import * as dbModule from "@threahq/backend-common"
import { createThreaMemoryHost } from "./threa-host"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

/** The engine reads streams through record and the Threa capture hook through Threa's repository: both see the same rows. */
function stubStreamLookup(lookup: (id: string) => Stream) {
  const findById = async (_db: unknown, _workspaceId: string, id: string) => lookup(id)
  spyOn(RecordStreamRepository, "findById").mockImplementation(findById as never)
  spyOn(StreamRepository, "findById").mockImplementation(findById as never)
}

function stubMessageLookup(messages: Map<string, Message>) {
  spyOn(RecordMessageRepository, "findByIds").mockResolvedValue(messages as never)
  return spyOn(MessageRepository, "findByIds").mockResolvedValue(messages)
}

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_1"
const CONVERSATION_ID = "conv_1"

function fakePendingItem(overrides: Partial<PendingMemoItem> = {}): PendingMemoItem {
  return {
    id: "pend_1",
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    itemType: "conversation",
    itemId: CONVERSATION_ID,
    queuedAt: new Date(),
    processedAt: null,
    classifiedFingerprint: null,
    readThrough: null,
    failedAttempts: 0,
    version: 0,
    ...overrides,
  }
}

function fakeConversation(): Conversation {
  return {
    id: CONVERSATION_ID,
    streamId: STREAM_ID,
    workspaceId: WORKSPACE_ID,
    topicSummary: "Deciding on ID format",
    completenessScore: 1,
    confidence: 1,
    status: "complete",
    parentConversationId: null,
    lastActivityAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    messageIds: ["msg_1", "msg_2"],
    participantIds: ["usr_1"],
    secondaryMessageIds: [],
  } as unknown as Conversation
}

function fakeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: STREAM_ID,
    workspaceId: WORKSPACE_ID,
    type: "channel",
    slug: "general",
    displayName: "general",
    visibility: "public",
    createdBy: "usr_owner",
    rootStreamId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt: null,
    ...overrides,
  } as unknown as Stream
}

function fakeMessages(): Map<string, Message> {
  const base = {
    workspaceId: WORKSPACE_ID,
    streamId: STREAM_ID,
    authorId: "usr_1",
    authorType: "user",
    contentMarkdown: "Every entity id is a prefixed ULID.",
    editedAt: null,
  }
  return new Map<string, Message>([
    [
      "msg_1",
      { ...base, id: "msg_1", sequence: 1n, createdAt: new Date("2026-07-01T10:00:00.000Z") } as unknown as Message,
    ],
    [
      "msg_2",
      { ...base, id: "msg_2", sequence: 2n, createdAt: new Date("2026-07-01T10:05:00.000Z") } as unknown as Message,
    ],
  ])
}

const memoContent: MemoContent = {
  title: "Use prefixed ULIDs for all entities",
  abstract: "The team decided every entity id is a prefixed ULID.",
  knowledgeType: "decision",
  keyPoints: ["Prefixed ULIDs everywhere"],
  tags: ["ids"],
  sourceMessageIds: ["msg_1", "msg_2"],
  supersedesMemoIds: [],
  ownerUserId: null,
  dueAt: null,
}

const classification: ConversationClassification = {
  isKnowledgeWorthy: true,
  shouldReviseExisting: false,
  revisionReason: null,
  confidence: 0.95,
  settlesOpenActionItem: false,
}

function setupService(options: {
  memoContents: MemoContent[]
  retiresMemoIds?: string[]
  pendingItem?: Partial<PendingMemoItem>
  now?: Date
}) {
  const clientQuery = mock(async () => ({ rows: [] }))
  const fakeClient = { query: clientQuery } as unknown as PoolClient
  spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
    fn(fakeClient)) as typeof dbModule.withClient)
  spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
    fn(fakeClient)) as typeof dbModule.withTransaction)

  spyOn(PendingItemRepository, "findUnprocessed").mockResolvedValue([fakePendingItem(options.pendingItem)])
  const markProcessed = spyOn(PendingItemRepository, "markProcessed").mockResolvedValue(undefined as never)
  const recordReads = spyOn(PendingItemRepository, "recordClassifiedReads").mockResolvedValue(undefined as never)
  const findByStream = spyOn(MemoRepository, "findByStream").mockResolvedValue([])
  stubStreamLookup(() => fakeStream())
  spyOn(RecordStreamRepository, "findByIdForShare").mockResolvedValue(fakeStream() as unknown as RecordStream)
  spyOn(MemoRepository, "getAllTags").mockResolvedValue([])
  const findActiveBySourceConversation = spyOn(MemoRepository, "findActiveBySourceConversation").mockResolvedValue([])
  spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue(null)
  spyOn(MemoRepository, "findNearestInStream").mockResolvedValue([])
  spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([])
  spyOn(MemoRepository, "markSuperseded").mockImplementation(async (_db, _workspaceId, ids) => ids)
  spyOn(MemoRepository, "filterSupersedable").mockImplementation(async (_db, _workspaceId, ids) => ids)
  spyOn(WorkspaceSettingsRepository, "findOverrides").mockResolvedValue([])
  spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)
  const updateEmbedding = spyOn(MemoRepository, "updateEmbedding").mockResolvedValue(undefined as never)
  spyOn(ConversationRepository, "findById").mockResolvedValue(fakeConversation())
  const findSourceMessages = stubMessageLookup(fakeMessages())
  spyOn(LinkPreviewRepository, "findByMessageIds").mockResolvedValue(new Map())
  spyOn(RecordUserRepository, "findByIds").mockResolvedValue([{ id: "usr_1", timezone: "UTC" }] as never)
  spyOn(StreamStateRepository, "markProcessed").mockResolvedValue(undefined as never)
  spyOn(StreamStateRepository, "claimBatch").mockResolvedValue(true)
  spyOn(StreamStateRepository, "holdsBatchClaim").mockResolvedValue(true)
  spyOn(StreamStateRepository, "renewBatchClaim").mockResolvedValue(true)
  spyOn(StreamStateRepository, "releaseBatchClaim").mockResolvedValue(undefined)
  const outboxInsert = spyOn(MemoryOutboxRepository, "insert").mockResolvedValue(undefined as never)
  const sharedChangesInsertMany = spyOn(MemoryOutboxRepository, "insertMany").mockResolvedValue([] as never)
  const outboxInsertMany = spyOn(OutboxRepository, "insertMany").mockResolvedValue([] as never)

  const insertedStreamEvent: StreamEvent = {
    id: "evt_capture",
    streamId: STREAM_ID,
    sequence: 10n,
    broadcastSequence: 7n,
    eventType: "memos:captured",
    payload: {},
    actorId: null,
    actorType: "system",
    createdAt: new Date(),
  }
  const streamEventInsertMany = spyOn(StreamEventRepository, "insertMany").mockResolvedValue([insertedStreamEvent])
  const contextInsertMany = spyOn(StreamContextRepository, "insertMany").mockResolvedValue(0)

  const classifyConversation = mock(async () => classification)
  const captureEvent = mock((_event: AnalyticsEvent) => {})

  const memoSet = { memos: options.memoContents, retiresMemoIds: options.retiresMemoIds ?? [] }
  const memorizeConversation = mock(async (_text: string, _context: { now: Date }) => memoSet)
  const reviseMemo = mock(async () => memoSet)
  const formatMessages = mock(
    async (..._args: [unknown, unknown, unknown, { relativeTo?: Date }]) => "formatted conversation"
  )

  const service = new MemoService({
    analyticsReporter: Object.assign(new DisabledAnalyticsReporter(), { captureEvent }),
    pool: {} as never,
    classifier: { classifyConversation } as never,
    memorizer: { memorizeConversation, reviseMemo } as never,
    embeddingService: {
      embedBatch: async (texts: string[]) => texts.map(() => [0.1, 0.2]),
    } as never,
    messageFormatter: { formatMessages } as never,
    host: memoryHost,
    now: options.now ? () => options.now! : undefined,
  })

  return {
    service,
    streamEventInsertMany,
    outboxInsert,
    outboxInsertMany,
    sharedChangesInsertMany,
    insertedStreamEvent,
    clientQuery,
    contextInsertMany,
    findSourceMessages,
    classifyConversation,
    recordReads,
    captureEvent,
    memorizeConversation,
    reviseMemo,
    formatMessages,
    markProcessed,
    findByStream,
    findActiveBySourceConversation,
    updateEmbedding,
  }
}

describe("MemoService.processBatch — memos:captured timeline event (INV-69)", () => {
  afterEach(() => mock.restore())

  it("appends a memos:captured stream event with memo provenance in the save transaction", async () => {
    const { service, streamEventInsertMany, outboxInsertMany, insertedStreamEvent, clientQuery } = setupService({
      memoContents: [memoContent],
    })

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
    // Insert transaction serializes same-stream batches via a per-stream advisory lock (INV-20).
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext($1))", [`memo-batch:${STREAM_ID}`])
    expect(streamEventInsertMany).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        streamId: STREAM_ID,
        eventType: "memos:captured",
        actorType: "system",
        payload: {
          conversationId: CONVERSATION_ID,
          memos: [
            {
              memoId: expect.stringMatching(/^memo_/),
              title: memoContent.title,
              knowledgeType: memoContent.knowledgeType,
              sourceMessageIds: memoContent.sourceMessageIds,
            },
          ],
        },
      }),
    ])

    // The full stream event rides the outbox row so clients append it without a fetch
    expect(outboxInsertMany).toHaveBeenCalledWith(expect.anything(), [
      {
        eventType: "stream:memos_captured",
        payload: { workspaceId: WORKSPACE_ID, streamId: STREAM_ID, event: insertedStreamEvent },
      },
    ])
  })

  it("does not append a capture event when the memorizer yields no memos", async () => {
    const { service, streamEventInsertMany, outboxInsertMany } = setupService({ memoContents: [] })

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(0)
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(outboxInsertMany).not.toHaveBeenCalled()
  })

  it("drops a memo whose knowledge already exists in the stream from another conversation", async () => {
    const { service, streamEventInsertMany, outboxInsertMany } = setupService({ memoContents: [memoContent] })

    // The same knowledge was already captured by a different conversation.
    const existing = { ...memoContent, id: "memo_existing", sourceConversationId: "conv_other" } as never
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({ memo: existing, distance: 0.02 })
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(0)
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(outboxInsertMany).not.toHaveBeenCalled()
  })

  it("drops a re-emitted memo from the SAME conversation (revision prompt is not the dedup guard)", async () => {
    const { service, streamEventInsertMany } = setupService({ memoContents: [memoContent] })

    // Re-processing a conversation re-emits a near-identical memo; the
    // embedding gate must catch it even though the source conversation matches.
    const existing = { ...memoContent, id: "memo_prior_emission", sourceConversationId: CONVERSATION_ID } as never
    const findNearDuplicate = spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: existing,
      distance: 0.05,
    })
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(0)
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    // The gate is stream-wide: no conversation is excluded from the search.
    expect(findNearDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      memoryHost,
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        embedding: expect.any(Array),
        maxDistance: expect.any(Number),
      })
    )
  })

  it("supersedes the conversation's prior memo when a revised capture lands near it", async () => {
    const { service } = setupService({ memoContents: [memoContent] })

    // A paraphrased re-capture: outside the dedup gate (0.15) but inside the
    // supersede band — the prod failure where rewordings stacked forever.
    const prior = fakeMemoRow("memo_prior", { sourceConversationId: CONVERSATION_ID, sourceMessageIds: ["msg_0"] })
    const findNear = spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([
      { memo: prior, distance: 0.22 },
    ])
    spyOn(MemoRepository, "lockCardVersions").mockResolvedValue(new Map([["memo_prior", 1]]))
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
    expect(findNear).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: WORKSPACE_ID,
      conversationId: CONVERSATION_ID,
      embedding: expect.any(Array),
      maxDistance: expect.any(Number),
      excludeIds: [],
      ownerUserId: null,
    })
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_prior"],
      expect.stringContaining("Superseded by revised capture"),
      (insert.mock.calls[0][1] as { id: string }).id
    )
    // The new memo links back to the memo it replaced and keeps its sources.
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ parentMemoId: "memo_prior", sourceMessageIds: ["msg_1", "msg_2", "msg_0"] })
    )
  })

  it("supersedes every near match but links parentMemoId to the nearest", async () => {
    const { service } = setupService({ memoContents: [memoContent] })

    // Two prior captures of the same drifting topic; both retire, the new
    // memo's lineage points at the closest one.
    const nearest = { ...memoContent, id: "memo_nearest", sourceConversationId: CONVERSATION_ID } as never
    const farther = { ...memoContent, id: "memo_farther", sourceConversationId: CONVERSATION_ID } as never
    spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([
      { memo: nearest, distance: 0.18 },
      { memo: farther, distance: 0.31 },
    ])
    spyOn(MemoRepository, "lockCardVersions").mockResolvedValue(
      new Map([
        ["memo_nearest", 1],
        ["memo_farther", 1],
      ])
    )
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_nearest", "memo_farther"],
      expect.stringContaining("Superseded by revised capture"),
      (insert.mock.calls[0][1] as { id: string }).id
    )
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentMemoId: "memo_nearest" }))
  })
})

describe("MemoService.processBatch — capture outcome counter", () => {
  afterEach(() => mock.restore())

  it("counts a memorized conversation as a workspace event with no person profile", async () => {
    const { service, captureEvent } = setupService({ memoContents: [memoContent] })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(captureEvent.mock.calls).toEqual([
      [
        {
          distinctId: `workspace:${WORKSPACE_ID}`,
          event: MEMO_CAPTURE_OUTCOME_EVENT,
          properties: {
            outcome: "memorized",
            isRevision: false,
            memoCount: 1,
            retiredCount: 0,
            $process_person_profile: false,
          },
          groups: { workspace: WORKSPACE_ID },
        },
      ],
    ])
  })

  it("counts a conversation the classifier judged not worth memorizing", async () => {
    const { service, captureEvent, classifyConversation } = setupService({ memoContents: [memoContent] })
    classifyConversation.mockResolvedValue({ ...classification, isKnowledgeWorthy: false })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(captureEvent.mock.calls.map(([event]) => event.properties?.outcome)).toEqual(["not_worthy"])
  })
})

describe("MemoService.processBatch — settle gate (active conversations defer until they settle)", () => {
  afterEach(() => mock.restore())

  it("defers an active conversation touched moments ago instead of memorizing mid-debate", async () => {
    const { service } = setupService({ memoContents: [memoContent] })
    const findConversation = spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      status: "active",
      lastActivityAt: new Date(),
    } as never)
    const markProcessed = spyOn(PendingItemRepository, "markProcessed").mockResolvedValue(undefined as never)
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result).toEqual({ processed: 0, memosCreated: 0 })
    expect(findConversation).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, CONVERSATION_ID)
    expect(insert).not.toHaveBeenCalled()
    // The deferred item stays unprocessed so the next batch cycle retries it.
    expect(markProcessed).not.toHaveBeenCalled()
  })

  it("memorizes an active conversation once it has been quiet past the settle window", async () => {
    const { service } = setupService({ memoContents: [memoContent] })
    spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      status: "active",
      lastActivityAt: new Date(Date.now() - 31 * 60 * 1000),
    } as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
  })

  it("defers an active conversation that is quiet by wall time but not by the injected clock", async () => {
    const clock = new Date("2025-03-01T12:00:00Z")
    const { service } = setupService({ memoContents: [memoContent], now: clock })
    spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      status: "active",
      lastActivityAt: new Date(clock.getTime() - 10 * 60 * 1000),
    } as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result).toEqual({ processed: 0, memosCreated: 0 })
  })

  it("defers a single-message conversation that is old by wall time but young by the injected clock", async () => {
    const clock = new Date("2025-03-01T12:00:00Z")
    const { service } = setupService({ memoContents: [memoContent], now: clock })
    spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      messageIds: ["msg_1"],
      lastActivityAt: new Date(clock.getTime() - 60 * 1000),
    } as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result).toEqual({ processed: 0, memosCreated: 0 })
  })

  it("memorizes an active conversation that is quiet only by the injected clock, dating the transcript and prompt by it", async () => {
    const clock = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
    const { service, memorizeConversation, formatMessages } = setupService({ memoContents: [memoContent], now: clock })
    spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      status: "active",
      lastActivityAt: new Date(clock.getTime() - 31 * 60 * 1000),
    } as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect({
      memosCreated: result.memosCreated,
      relativeTo: formatMessages.mock.calls[0]?.[3]?.relativeTo,
      memorizerNow: memorizeConversation.mock.calls[0]?.[1].now,
    }).toEqual({ memosCreated: 1, relativeTo: clock, memorizerNow: clock })
  })

  it("memorizes a resolved conversation immediately regardless of recency", async () => {
    const { service } = setupService({ memoContents: [memoContent] })
    spyOn(ConversationRepository, "findById").mockResolvedValue({
      ...fakeConversation(),
      status: "resolved",
      lastActivityAt: new Date(),
    } as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
  })
})

describe("MemoService.processBatch — memo scope write policy (roadmap 6.4)", () => {
  afterEach(() => mock.restore())

  it("extracts private-scratchpad memos into the owner's user tier", async () => {
    const { service } = setupService({ memoContents: [memoContent] })
    stubStreamLookup(() => fakeStream({ type: "scratchpad", visibility: "private", createdBy: "usr_owner" }))
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)
    const findNearDuplicate = spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue(null)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "user", scopeUserId: "usr_owner" })
    )
    // Dedup is scoped to the same tier so a private memo can't dedup against a shared one.
    expect(findNearDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      memoryHost,
      expect.objectContaining({ scope: "user", scopeUserId: "usr_owner" })
    )
  })

  it("keeps channel and public-scratchpad memos workspace-scoped", async () => {
    const { service, outboxInsert } = setupService({ memoContents: [memoContent] })
    stubStreamLookup(() => fakeStream({ type: "channel", visibility: "public" }))
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "workspace", scopeUserId: null })
    )
    // The whole payload: the source stream to route by, the id to invalidate on,
    // and nothing of the memo's content — it is replayed from `sync_log` for
    // weeks, so anything here outlives the emit. No scopeUserId ⇒ the room.
    expect(outboxInsert).toHaveBeenCalledWith(expect.anything(), "memo:created", {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      memoId: expect.stringMatching(/^memo_/),
    })
  })

  it("routes a user-scoped memo's memo:created to its owner, not the stream", async () => {
    const { service, outboxInsert } = setupService({ memoContents: [memoContent] })
    stubStreamLookup(() => fakeStream({ type: "scratchpad", visibility: "private", createdBy: "usr_owner" }))

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(outboxInsert).toHaveBeenCalledWith(expect.anything(), "memo:created", {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      memoId: expect.stringMatching(/^memo_/),
      scopeUserId: "usr_owner",
    })
  })

  it("resolves the root stream so a thread inside a private scratchpad inherits user scope", async () => {
    const { service, outboxInsert } = setupService({ memoContents: [memoContent] })
    // The batch's stream is a thread; its root is the owner's private scratchpad.
    // Without root resolution the thread's own type (not SCRATCHPAD) would fall
    // through to workspace scope, leaking the private memo.
    stubStreamLookup((id) =>
      id === STREAM_ID
        ? fakeStream({ type: "thread", rootStreamId: "stream_root" })
        : fakeStream({
            id: "stream_root",
            type: "scratchpad",
            visibility: "private",
            createdBy: "usr_owner",
          })
    )
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "user", scopeUserId: "usr_owner" })
    )
    // The same resolved root carries the routing: memo:created names the root,
    // never the thread, so it reaches the root's audience rather than whoever
    // has the thread open.
    expect(outboxInsert).toHaveBeenCalledWith(
      expect.anything(),
      "memo:created",
      expect.objectContaining({ streamId: "stream_root" })
    )
  })
})

describe("MemoService.processBatch — explicit supersession (reversed conclusions retire their memo)", () => {
  afterEach(() => mock.restore())

  it("marks the memos named in supersedesMemoIds superseded and links the new memo to the first", async () => {
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_old_a", "memo_old_b"] }
    const { service, streamEventInsertMany } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([
        ["memo_old_a", fakeMemoRow("memo_old_a", { sourceMessageIds: ["msg_old_a"] })],
        ["memo_old_b", fakeMemoRow("memo_old_b", { sourceMessageIds: ["msg_old_b", "msg_1"] })],
      ])
    )
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const findNear = spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([])
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
    // The row inherits the retired memos' sources after its own; the capture event cites only this conversation's.
    expect({
      inserted: (insert.mock.calls[0][1] as { sourceMessageIds: string[] }).sourceMessageIds,
      captured: (
        streamEventInsertMany.mock.calls[0][1] as { payload: { memos: { sourceMessageIds: string[] }[] } }[]
      )[0].payload.memos[0].sourceMessageIds,
    }).toEqual({ inserted: ["msg_1", "msg_2", "msg_old_a", "msg_old_b"], captured: ["msg_1", "msg_2"] })
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_old_a", "memo_old_b"],
      expect.stringContaining("Conclusion reversed or replaced"),
      (insert.mock.calls[0][1] as { id: string }).id
    )
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentMemoId: "memo_old_a" }))
    // The embedding fallback excludes the explicitly retired memos.
    expect(findNear).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ excludeIds: ["memo_old_a", "memo_old_b"] })
    )
  })

  it("inherits no sources from a cited memo that something else retired first", async () => {
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_old_a", "memo_deleted_source"] }
    const { service } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([
        ["memo_old_a", fakeMemoRow("memo_old_a", { sourceMessageIds: ["msg_old_a"] })],
        ["memo_deleted_source", fakeMemoRow("memo_deleted_source", { sourceMessageIds: ["msg_deleted"] })],
      ])
    )
    spyOn(MemoRepository, "markSuperseded").mockImplementation(async (_db, _workspaceId, ids) =>
      ids.filter((id) => id !== "memo_deleted_source")
    )
    spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([])
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect((insert.mock.calls[0][1] as { sourceMessageIds: string[] }).sourceMessageIds).toEqual([
      "msg_1",
      "msg_2",
      "msg_old_a",
    ])
  })

  it("gives every memo of a conversation the sources of a memo they all replace", async () => {
    const first: MemoContent = { ...memoContent, title: "First", supersedesMemoIds: ["memo_old_a"] }
    const second: MemoContent = { ...memoContent, title: "Second", supersedesMemoIds: ["memo_old_a"] }
    const { service } = setupService({ memoContents: [first, second] })
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([["memo_old_a", fakeMemoRow("memo_old_a", { sourceMessageIds: ["msg_old_a"] })]])
    )
    const stillActive = new Set(["memo_old_a"])
    spyOn(MemoRepository, "markSuperseded").mockImplementation(async (_db, _workspaceId, ids) =>
      ids.filter((id) => stillActive.delete(id))
    )
    spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([])
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(insert.mock.calls.map(([, memo]) => (memo as { sourceMessageIds: string[] }).sourceMessageIds)).toEqual([
      ["msg_1", "msg_2", "msg_old_a"],
      ["msg_1", "msg_2", "msg_old_a"],
    ])
  })

  it("inserts a correction even when it embeds as a near-duplicate of the memo it supersedes", async () => {
    // The incident shape: a correction of an inverted conclusion shares nearly
    // all its text with the wrong memo, so dedup sees it as a duplicate. The
    // explicitly-superseded memo must never block its own correction.
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_wrong"] }
    const { service } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: fakeMemoRow("memo_wrong"),
      distance: 0.08,
    })
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([])
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result.memosCreated).toBe(1)
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_wrong"],
      expect.stringContaining("Conclusion reversed or replaced"),
      (insert.mock.calls[0][1] as { id: string }).id
    )
    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentMemoId: "memo_wrong" }))
  })

  it("retires the cited memos but drops the insert when an unrelated memo already covers the correction", async () => {
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_wrong"] }
    const { service, streamEventInsertMany } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: fakeMemoRow("memo_unrelated_dupe"),
      distance: 0.1,
    })
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    // The duplicate already carries the corrected knowledge: no new memo row,
    // but the reversed memo must not stay active next to it.
    expect(result.memosCreated).toBe(0)
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_wrong"],
      expect.stringContaining("memo_unrelated_dupe"),
      "memo_unrelated_dupe"
    )
  })

  it("should poke the partner when a memo captured while sharing retires behind a duplicate", async () => {
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_wrong", "memo_before_share"] }
    const { service, sharedChangesInsertMany } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: fakeMemoRow("memo_unrelated_dupe"),
      distance: 0.1,
    })
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([
        ["memo_wrong", fakeMemoRow("memo_wrong", { sharedRootStreamId: "stream_shared" })],
        ["memo_before_share", fakeMemoRow("memo_before_share")],
      ])
    )

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(sharedChangesInsertMany).toHaveBeenCalledWith(expect.anything(), [
      {
        eventType: "memo:shared_changed",
        payload: { workspaceId: WORKSPACE_ID, streamId: "stream_shared", memoId: "memo_wrong" },
      },
    ])
  })

  it("should retire a finished action item with no successor when the revision writes no memo", async () => {
    const todo = fakeMemoRow("memo_todo", { knowledgeType: "action_item", sourceConversationId: CONVERSATION_ID })
    const { service, classifyConversation, sharedChangesInsertMany } = setupService({
      memoContents: [],
      retiresMemoIds: ["memo_todo"],
    })
    classifyConversation.mockImplementation(async () => ({ ...classification, shouldReviseExisting: true }))
    spyOn(MemoRepository, "findActiveBySourceConversation").mockResolvedValue([todo])
    spyOn(MemoRepository, "lockCardVersions").mockResolvedValue(new Map([["memo_todo", todo.cardVersion]]))
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([["memo_todo", { ...todo, status: "superseded", sharedRootStreamId: "stream_shared" }]])
    )
    const filterSupersedable = spyOn(MemoRepository, "filterSupersedable").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result).toEqual({ processed: 1, memosCreated: 0 })
    expect(insert).not.toHaveBeenCalled()
    expect(filterSupersedable).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, ["memo_todo"], {
      conversationId: CONVERSATION_ID,
      sourceMessageIds: ["msg_1", "msg_2"],
    })
    expect(markSuperseded).toHaveBeenCalledWith(
      expect.anything(),
      WORKSPACE_ID,
      ["memo_todo"],
      expect.stringContaining("Action item done or dropped"),
      null
    )
    expect(sharedChangesInsertMany).toHaveBeenCalledWith(expect.anything(), [
      {
        eventType: "memo:shared_changed",
        payload: { workspaceId: WORKSPACE_ID, streamId: "stream_shared", memoId: "memo_todo" },
      },
    ])
  })

  it("should keep a finished action item that was edited while the model ran", async () => {
    const todo = fakeMemoRow("memo_todo", { knowledgeType: "action_item", sourceConversationId: CONVERSATION_ID })
    const { service, classifyConversation } = setupService({ memoContents: [], retiresMemoIds: ["memo_todo"] })
    classifyConversation.mockImplementation(async () => ({ ...classification, shouldReviseExisting: true }))
    spyOn(MemoRepository, "findActiveBySourceConversation").mockResolvedValue([todo])
    spyOn(MemoRepository, "lockCardVersions").mockResolvedValue(new Map([["memo_todo", todo.cardVersion + 1]]))
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(result).toEqual({ processed: 0, memosCreated: 0 })
    expect(markSuperseded).not.toHaveBeenCalled()
  })

  it("keeps the explicit parent when the embedding fallback also finds near memos", async () => {
    const reversal: MemoContent = { ...memoContent, supersedesMemoIds: ["memo_old_a"] }
    const { service } = setupService({ memoContents: [reversal] })
    spyOn(MemoRepository, "markSuperseded").mockImplementation(async (_db, _workspaceId, ids) => ids)
    spyOn(MemoRepository, "findSameConversationNear").mockResolvedValue([
      { memo: fakeMemoRow("memo_paraphrase"), distance: 0.2 },
    ])
    const insert = spyOn(MemoRepository, "insert").mockResolvedValue(undefined as never)

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(insert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ parentMemoId: "memo_old_a" }))
  })
})

function fakeMemoRow(id: string, overrides: Partial<Memo> = {}): Memo {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    memoType: "message",
    sourceMessageId: "msg_1",
    sourceConversationId: null,
    title: "Deploys only on Fridays after the smoke suite",
    abstract: "The team deploys only on Fridays, and only after the smoke suite passes.",
    keyPoints: [],
    sourceMessageIds: ["msg_1", "msg_2"],
    participantIds: ["usr_1"],
    knowledgeType: "decision",
    tags: ["deploys"],
    parentMemoId: null,
    status: "active",
    version: 1,
    cardVersion: 1,
    revisionReason: null,
    authoredByKind: "pipeline",
    sourceSessionId: null,
    scope: "workspace",
    scopeUserId: null,
    originWorkspaceId: null,
    sharedRootStreamId: null,
    ownerUserId: null,
    dueAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    sourceStreamIds: null,
    requiresBrowse: false,
    archivedAt: null,
    earliestSourceAt: null,
    latestSourceAt: null,
    ...overrides,
  }
}

function setupSaveMemo() {
  const clientQuery = mock(async () => ({ rows: [] }))
  const fakeClient = { query: clientQuery } as unknown as PoolClient
  spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
    fn(fakeClient)) as typeof dbModule.withTransaction)

  spyOn(RecordMessageRepository, "findByIdsInStreams").mockResolvedValue(fakeMessages() as never)
  stubStreamLookup(() => fakeStream())
  const findNearDuplicate = spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue(null)
  const insert = spyOn(MemoRepository, "insert").mockImplementation(
    async (_db, params) => fakeMemoRow(params.id, { title: params.title }) as never
  )
  const updateEmbedding = spyOn(MemoRepository, "updateEmbedding").mockResolvedValue(undefined as never)
  const outboxInsert = spyOn(MemoryOutboxRepository, "insert").mockResolvedValue(undefined as never)
  const outboxInsertMany = spyOn(OutboxRepository, "insertMany").mockResolvedValue([] as never)
  const captureEvent: StreamEvent = {
    id: "evt_capture",
    streamId: STREAM_ID,
    sequence: 12n,
    broadcastSequence: 8n,
    eventType: "memos:captured",
    payload: {},
    actorId: null,
    actorType: "system",
    createdAt: new Date(),
  }
  const streamEventInsertMany = spyOn(StreamEventRepository, "insertMany").mockResolvedValue([captureEvent])
  stubMessageLookup(fakeMessages())
  const contextInsertMany = spyOn(StreamContextRepository, "insertMany").mockResolvedValue(0)

  const service = new MemoService({
    analyticsReporter: new DisabledAnalyticsReporter(),
    pool: {} as never,
    classifier: {} as never,
    memorizer: {} as never,
    embeddingService: { embedBatch: async (texts: string[]) => texts.map(() => [0.4, 0.5]) } as never,
    messageFormatter: {} as never,
    host: memoryHost,
  })

  return {
    service,
    clientQuery,
    findNearDuplicate,
    insert,
    updateEmbedding,
    streamEventInsertMany,
    outboxInsert,
    outboxInsertMany,
    contextInsertMany,
  }
}

const saveMemoInput = {
  workspaceId: WORKSPACE_ID,
  streamId: STREAM_ID,
  sessionId: "agsess_1",
  sourceStreamIds: [STREAM_ID],
  provenanceStreamIds: [] as string[],
  audience: null,
  requiresBrowse: true,
  title: "Deploys only on Fridays after the smoke suite",
  abstract: "The team deploys only on Fridays, and only after the smoke suite passes.",
  keyPoints: ["Smoke suite gates the deploy"],
  tags: ["deploys"],
  knowledgeType: "decision" as const,
  sourceMessageIds: ["msg_1", "msg_2"],
}

describe("MemoService.saveMemo — agent-authored memo (roadmap 6.2)", () => {
  afterEach(() => mock.restore())

  it("inserts an agent memo with session provenance and appends a capture event", async () => {
    const { service, clientQuery, insert, streamEventInsertMany, outboxInsert, outboxInsertMany } = setupSaveMemo()

    const result = await service.saveMemo(saveMemoInput)

    expect(result).toMatchObject({ ok: true, deduped: false })
    // Serialized on the same per-stream lock the batch takes (INV-20).
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext($1))", [`memo-batch:${STREAM_ID}`])
    // Message-sourced, agent-authored, session provenance, participants from sources.
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        memoType: "message",
        sourceMessageId: "msg_1",
        sourceMessageIds: ["msg_1", "msg_2"],
        authoredByKind: "agent",
        sourceSessionId: "agsess_1",
        participantIds: ["usr_1"],
        status: "active",
      })
    )
    // memo:created rides the outbox, carrying the source room and the id alone.
    expect(outboxInsert).toHaveBeenCalledWith(expect.anything(), "memo:created", {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      memoId: expect.stringMatching(/^memo_/),
    })
    // Visible in situ (INV-69): capture event on the stream, no conversationId.
    expect(streamEventInsertMany).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        streamId: STREAM_ID,
        eventType: "memos:captured",
        actorType: "system",
        payload: {
          memos: [
            expect.objectContaining({
              memoId: expect.stringMatching(/^memo_/),
              title: saveMemoInput.title,
              knowledgeType: "decision",
              sourceMessageIds: ["msg_1", "msg_2"],
            }),
          ],
        },
      }),
    ])
    expect(streamEventInsertMany.mock.calls[0][1][0].payload).not.toHaveProperty("conversationId")
    expect(outboxInsertMany).toHaveBeenCalledWith(expect.anything(), [
      { eventType: "stream:memos_captured", payload: expect.objectContaining({ streamId: STREAM_ID }) },
    ])
  })

  it("authorizes a generated save in the memo write transaction before any shared effect", async () => {
    const { service, insert, streamEventInsertMany, outboxInsert } = setupSaveMemo()
    const authority = spyOn(streamsModule, "assertStreamWritable").mockRejectedValue(
      streamsModule.createStreamReadOnlyError("archived")
    )

    await expect(
      service.saveMemoGenerated({ kind: "user", userId: "usr_initiator" }, saveMemoInput)
    ).rejects.toMatchObject({ code: "STREAM_READ_ONLY", details: { reason: "archived" } })

    expect(authority).toHaveBeenCalledWith(expect.anything(), {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      principal: { kind: "user", userId: "usr_initiator" },
    })
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(outboxInsert).not.toHaveBeenCalled()
  })

  it("defaults a save in a shared stream to workspace scope (roadmap 6.4)", async () => {
    const { service, insert } = setupSaveMemo()

    await service.saveMemo(saveMemoInput)

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "workspace", scopeUserId: null })
    )
  })

  it("files an explicit user-scope save under the invoking user (roadmap 6.4)", async () => {
    const { service, insert, findNearDuplicate } = setupSaveMemo()

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_human" })

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "user", scopeUserId: "usr_human" })
    )
    // Dedup runs in the same tier so a private save can't dedup against a shared memo.
    expect(findNearDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      memoryHost,
      expect.objectContaining({ scope: "user", scopeUserId: "usr_human" })
    )
  })

  it("falls back to workspace scope when a user-scope save has no invoking user", async () => {
    const { service, insert } = setupSaveMemo()

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: null })

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "workspace", scopeUserId: null })
    )
  })

  it("suppresses the capture broadcast for a private save into a shared stream (no title leak)", async () => {
    // Default fakeStream() is a public channel (natural tier workspace); an
    // explicit user-scope override there must NOT broadcast the memo title to the
    // channel via the per-stream memos:captured event (roadmap 6.4 privacy).
    const { service, streamEventInsertMany, outboxInsertMany, insert } = setupSaveMemo()

    const result = await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_human" })

    expect(result).toMatchObject({ ok: true })
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "user", scopeUserId: "usr_human" })
    )
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(outboxInsertMany).not.toHaveBeenCalled()
  })

  it("still broadcasts the capture for a user-scope save in the owner's own private scratchpad", async () => {
    const { service, streamEventInsertMany } = setupSaveMemo()
    // Audience == owner, so the capture is visible in situ (INV-69) as normal.
    stubStreamLookup(() => fakeStream({ type: "scratchpad", visibility: "private", createdBy: "usr_owner" }))

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_owner" })

    expect(streamEventInsertMany).toHaveBeenCalled()
  })

  it("inherits the private-scratchpad owner tier when no scope is passed", async () => {
    const { service, insert } = setupSaveMemo()
    stubStreamLookup(() => fakeStream({ type: "scratchpad", visibility: "private", createdBy: "usr_owner" }))

    await service.saveMemo(saveMemoInput)

    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scope: "user", scopeUserId: "usr_owner" })
    )
  })

  it("returns the existing memo without inserting when the knowledge is already captured", async () => {
    const { service, insert, streamEventInsertMany, outboxInsert } = setupSaveMemo()
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: fakeMemoRow("memo_existing", { title: "Existing" }),
      distance: 0.02,
    })

    const result = await service.saveMemo(saveMemoInput)

    expect(result).toEqual({ ok: true, memoId: "memo_existing", title: "Existing", deduped: true, scope: "workspace" })
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(outboxInsert).not.toHaveBeenCalled()
  })

  it("rejects a save with no source messages before touching the database", async () => {
    const { service, insert } = setupSaveMemo()
    const withTx = spyOn(dbModule, "withTransaction")

    const result = await service.saveMemo({ ...saveMemoInput, sourceMessageIds: [] })

    expect(result).toEqual({ ok: false, reason: "no_source_messages" })
    expect(insert).not.toHaveBeenCalled()
    expect(withTx).not.toHaveBeenCalled()
  })

  it("scopes the source-message fetch to the turn's stream family (INV-8/INV-62)", async () => {
    const { service } = setupSaveMemo()
    const findByIdsInStreams = spyOn(RecordMessageRepository, "findByIdsInStreams").mockResolvedValue(
      fakeMessages() as never
    )

    await service.saveMemo({ ...saveMemoInput, sourceStreamIds: [STREAM_ID], sourceMessageIds: ["msg_1", "msg_2"] })

    // The fetch is bounded to the passed stream family, never the whole workspace.
    expect(findByIdsInStreams).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, ["msg_1", "msg_2"], [STREAM_ID])
  })

  it("drops a cited source id outside the turn's stream family (INV-62 — no access widening)", async () => {
    const { service, insert } = setupSaveMemo()
    // Only msg_1 belongs to the turn's stream; msg_wide (a broader stream the user
    // can also see) is not returned by the stream-family-scoped fetch, so it can't
    // widen the memo's inherited retrieval access.
    spyOn(RecordMessageRepository, "findByIdsInStreams").mockResolvedValue(
      new Map([["msg_1", { id: "msg_1", authorId: "usr_1", authorType: "user" } as never]])
    )

    const result = await service.saveMemo({ ...saveMemoInput, sourceMessageIds: ["msg_1", "msg_wide"] })

    expect(result).toMatchObject({ ok: true, deduped: false })
    // The out-of-family id is never persisted; only the in-stream id anchors the memo.
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sourceMessageId: "msg_1", sourceMessageIds: ["msg_1"], participantIds: ["usr_1"] })
    )
  })

  it("rejects when no cited source message belongs to the turn's stream (INV-62)", async () => {
    const { service, insert } = setupSaveMemo()
    spyOn(RecordMessageRepository, "findByIdsInStreams").mockResolvedValue(new Map())

    const result = await service.saveMemo({ ...saveMemoInput, sourceMessageIds: ["msg_elsewhere"] })

    expect(result).toEqual({ ok: false, reason: "no_source_messages" })
    expect(insert).not.toHaveBeenCalled()
  })
})

function setupReflection(opts: { classification?: Partial<ConversationClassification>; memoContents?: MemoContent[] }) {
  const clientQuery = mock(async () => ({ rows: [] }))
  const fakeClient = { query: clientQuery } as unknown as PoolClient
  spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
    fn(fakeClient)) as typeof dbModule.withClient)
  spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
    fn(fakeClient)) as typeof dbModule.withTransaction)

  const findByStream = spyOn(MemoRepository, "findByStream").mockResolvedValue([])
  spyOn(MemoRepository, "getAllTags").mockResolvedValue([])
  spyOn(WorkspaceSettingsRepository, "findOverrides").mockResolvedValue([])
  const findNearDuplicate = spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue(null)
  const insert = spyOn(MemoRepository, "insert").mockImplementation(
    async (_db, params) => fakeMemoRow(params.id, { title: params.title }) as never
  )
  const updateEmbedding = spyOn(MemoRepository, "updateEmbedding").mockResolvedValue(undefined as never)
  const outboxInsert = spyOn(MemoryOutboxRepository, "insert").mockResolvedValue(undefined as never)
  const outboxInsertMany = spyOn(OutboxRepository, "insertMany").mockResolvedValue([] as never)
  const captureEvent: StreamEvent = {
    id: "evt_reflect",
    streamId: STREAM_ID,
    sequence: 20n,
    broadcastSequence: 11n,
    eventType: "memos:captured",
    payload: {},
    actorId: null,
    actorType: "system",
    createdAt: new Date(),
  }
  const streamEventInsertMany = spyOn(StreamEventRepository, "insertMany").mockResolvedValue([captureEvent])
  stubStreamLookup(() => fakeStream())
  spyOn(RecordStreamRepository, "findByIdForShare").mockResolvedValue(fakeStream() as unknown as RecordStream)
  const trigger = new Map([
    [
      "msg_trigger",
      {
        id: "msg_trigger",
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        authorId: "usr_1",
        authorType: "user",
        sequence: 5n,
        createdAt: new Date("2026-07-01T11:00:00.000Z"),
        deletedAt: null,
      } as unknown as Message,
    ],
  ])
  stubMessageLookup(trigger)
  const contextInsertMany = spyOn(StreamContextRepository, "insertMany").mockResolvedValue(0)

  const classifyConversation = mock(async () => ({
    isKnowledgeWorthy: true,
    shouldReviseExisting: false,
    revisionReason: null,
    confidence: 0.9,
    ...opts.classification,
  }))
  const memorizeConversation = mock(async () => ({ memos: opts.memoContents ?? [memoContent], retiresMemoIds: [] }))

  const service = new MemoService({
    analyticsReporter: new DisabledAnalyticsReporter(),
    pool: {} as never,
    classifier: { classifyConversation } as never,
    memorizer: { memorizeConversation } as never,
    embeddingService: { embedBatch: async (texts: string[]) => texts.map(() => [0.3, 0.6]) } as never,
    messageFormatter: {} as never,
    host: memoryHost,
  })

  return {
    service,
    clientQuery,
    insert,
    findNearDuplicate,
    findByStream,
    updateEmbedding,
    streamEventInsertMany,
    outboxInsert,
    outboxInsertMany,
    contextInsertMany,
    classifyConversation,
    memorizeConversation,
  }
}

const reflectionInput = {
  workspaceId: WORKSPACE_ID,
  streamId: STREAM_ID,
  sessionId: "agsess_reflect",
  digest: "Trigger message:\nhow do we deploy?\n\nWhat the assistant researched:\nDeploys run Fridays after smoke.",
  anchorMessageId: "msg_trigger",
  participantIds: ["usr_1"],
  citedStreamIds: [],
  citedMessageIds: [],
  requiresBrowse: false,
}

describe("MemoService.captureSessionReflection — reflective capture (roadmap 6.3)", () => {
  afterEach(() => mock.restore())

  it("captures agent memos anchored to the session's message with session provenance + capture event", async () => {
    const { service, clientQuery, insert, streamEventInsertMany, outboxInsert, outboxInsertMany } = setupReflection({})

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result).toEqual({ classified: true, captured: 1, deduped: 0 })
    // Serialized on the same per-stream lock the batch/save_memo take (INV-20).
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext($1))", [`memo-batch:${STREAM_ID}`])
    // Message-sourced (anchored to the session's own message), agent-authored, session provenance.
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        memoType: "message",
        sourceMessageId: "msg_trigger",
        sourceMessageIds: ["msg_trigger"],
        authoredByKind: "agent",
        sourceSessionId: "agsess_reflect",
        participantIds: ["usr_1"],
        status: "active",
      })
    )
    expect(outboxInsert).toHaveBeenCalledWith(expect.anything(), "memo:created", {
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      memoId: expect.stringMatching(/^memo_/),
    })
    // Visible in situ (INV-69): capture event on the session's stream, no conversationId.
    expect(streamEventInsertMany).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        streamId: STREAM_ID,
        eventType: "memos:captured",
        actorType: "system",
        payload: {
          memos: [
            expect.objectContaining({ memoId: expect.stringMatching(/^memo_/), sourceMessageIds: ["msg_trigger"] }),
          ],
        },
      }),
    ])
    expect(streamEventInsertMany.mock.calls[0][1][0].payload).not.toHaveProperty("conversationId")
    expect(outboxInsertMany).toHaveBeenCalledWith(expect.anything(), [
      { eventType: "stream:memos_captured", payload: expect.objectContaining({ streamId: STREAM_ID }) },
    ])
  })

  it("does not memorize or write when the classifier judges the digest not worthy", async () => {
    const { service, insert, memorizeConversation, streamEventInsertMany } = setupReflection({
      classification: { isKnowledgeWorthy: false },
    })

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result).toEqual({ classified: false, captured: 0, deduped: 0 })
    expect(memorizeConversation).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
  })

  it("skips when classifier confidence is below the floor", async () => {
    const { service, insert, memorizeConversation } = setupReflection({
      classification: { confidence: 0.4 },
    })

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result).toEqual({ classified: false, captured: 0, deduped: 0 })
    expect(memorizeConversation).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })

  it("caps captured memos at MEMO_REFLECTIVE_MAX_MEMOS", async () => {
    const many: MemoContent[] = [1, 2, 3].map((n) => ({
      ...memoContent,
      title: `Reflective memo ${n}`,
      abstract: `Distinct durable finding number ${n}.`,
    }))
    const { service, insert } = setupReflection({ memoContents: many })

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result.captured).toBe(MEMO_REFLECTIVE_MAX_MEMOS)
    expect(insert).toHaveBeenCalledTimes(MEMO_REFLECTIVE_MAX_MEMOS)
  })

  it("coerces a disallowed knowledge type to the fallback — agents don't mint decisions (roadmap 6.6)", async () => {
    const { service, insert } = setupReflection({
      memoContents: [
        { ...memoContent, title: "Self-minted ruling", knowledgeType: "decision" },
        { ...memoContent, title: "Genuine finding", abstract: "Distinct second finding.", knowledgeType: "procedure" },
      ],
    })

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result.captured).toBe(2)
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: "Self-minted ruling", knowledgeType: "learning" })
    )
    // An allowed type passes through untouched.
    expect(insert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: "Genuine finding", knowledgeType: "procedure" })
    )
  })

  it("should drop an action item an agent's reflection assigns, without it taking a finding's slot", async () => {
    const { service, insert } = setupReflection({
      memoContents: [
        { ...memoContent, title: "Agent-assigned follow-up", knowledgeType: "action_item" },
        { ...memoContent, title: "First finding", abstract: "First finding.", knowledgeType: "learning" },
        { ...memoContent, title: "Second finding", abstract: "Second finding.", knowledgeType: "reference" },
      ],
    })

    const result = await service.captureSessionReflection(reflectionInput)

    expect({
      result,
      inserted: insert.mock.calls.map(([, memo]) => [memo.title, memo.knowledgeType]),
    }).toEqual({
      result: { classified: true, captured: 2, deduped: 0 },
      inserted: [
        ["First finding", "learning"],
        ["Second finding", "reference"],
      ],
    })
  })

  it("dedups a reflective memo whose knowledge already exists in the stream", async () => {
    const { service, insert, streamEventInsertMany } = setupReflection({})
    spyOn(MemoRepository, "findNearDuplicate").mockResolvedValue({
      memo: fakeMemoRow("memo_existing"),
      distance: 0.03,
    })

    const result = await service.captureSessionReflection(reflectionInput)

    expect(result).toEqual({ classified: true, captured: 0, deduped: 1 })
    expect(insert).not.toHaveBeenCalled()
    expect(streamEventInsertMany).not.toHaveBeenCalled()
  })
})

describe("MemoService.processBatch — stream-context projection", () => {
  afterEach(() => mock.restore())

  it("indexes each captured memo at its LATEST source message's created_at", async () => {
    const { service, contextInsertMany } = setupService({ memoContents: [memoContent] })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    const [row] = contextInsertMany.mock.calls[0]?.[1] as unknown as Array<Record<string, unknown>>
    const { id, refId, ...rest } = row
    expect(rest).toEqual({
      workspaceId: WORKSPACE_ID,
      streamId: STREAM_ID,
      rootStreamId: STREAM_ID,
      category: "memo",
      refKind: "memo",
      groupKey: refId,
      sourceMessageId: "msg_1",
      authorId: "usr_1",
      occurredAt: new Date("2026-07-01T10:05:00.000Z"),
      sequence: 2n,
      snippet: memoContent.title,
      detail: { title: memoContent.title, knowledgeType: "decision" },
    })
  })

  it("skips the projection for a sealed stream", async () => {
    const { service, contextInsertMany } = setupService({ memoContents: [memoContent] })
    ;(StreamRepository.findById as never as ReturnType<typeof spyOn>).mockResolvedValue(
      fakeStream({ e2eEnabled: true } as never) as never
    )

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(contextInsertMany).not.toHaveBeenCalled()
  })
})

describe("MemoService — stream-context projection privacy + scoping", () => {
  afterEach(() => mock.restore())

  it("resolves source messages workspace-scoped (INV-8)", async () => {
    const { service, findSourceMessages } = setupService({
      memoContents: [{ ...memoContent, sourceMessageIds: ["msg_2"] }],
    })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(findSourceMessages).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, ["msg_2"])
  })

  it("writes no projection row for a private save into a shared stream (title would leak)", async () => {
    const { service, contextInsertMany, streamEventInsertMany } = setupSaveMemo()

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_human" })

    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(contextInsertMany).not.toHaveBeenCalled()
  })

  it("indexes a user-scope save in the owner's own private scratchpad", async () => {
    const { service, contextInsertMany } = setupSaveMemo()
    stubStreamLookup(() => fakeStream({ type: "scratchpad", visibility: "private", createdBy: "usr_owner" }))

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_owner" })

    expect(contextInsertMany).toHaveBeenCalled()
  })

  it("files a save made inside a thread on the thread's root stream", async () => {
    const { service, contextInsertMany } = setupSaveMemo()
    stubStreamLookup(() => fakeStream({ id: "stream_thread", type: "thread", rootStreamId: "stream_root" }))

    await service.saveMemo(saveMemoInput)

    expect(contextInsertMany.mock.calls[0][1][0]).toMatchObject({
      streamId: "stream_root",
      rootStreamId: "stream_root",
      category: "memo",
    })
  })

  it("writes the projection row for a reflective capture, same transaction as the event", async () => {
    const { service, contextInsertMany, streamEventInsertMany } = setupReflection({})

    await service.captureSessionReflection(reflectionInput)

    expect(streamEventInsertMany).toHaveBeenCalled()
    expect(contextInsertMany.mock.calls[0][1]).toEqual([
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        streamId: STREAM_ID,
        category: "memo",
        refKind: "memo",
        sourceMessageId: "msg_trigger",
      }),
    ])
  })
})

describe("MemoService — memo and pending-item repository calls carry the caller's workspace (INV-8)", () => {
  afterEach(() => mock.restore())

  it("passes the batch's workspace and stream, in order, to every memo and pending-item call in processBatch", async () => {
    const { service, findByStream, findActiveBySourceConversation, updateEmbedding, markProcessed, recordReads } =
      setupService({ memoContents: [memoContent] })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect({
      findByStream: findByStream.mock.calls.map((c) => c.slice(1)),
      findActiveBySourceConversation: findActiveBySourceConversation.mock.calls.map((c) => c.slice(1)),
      updateEmbedding: updateEmbedding.mock.calls.map((c) => c.slice(1)),
      recordClassifiedReads: recordReads.mock.calls.map((c) => c.slice(1)),
      markProcessed: markProcessed.mock.calls.map((c) => c.slice(1)),
    }).toEqual({
      findByStream: [
        [
          memoryHost,
          WORKSPACE_ID,
          STREAM_ID,
          expect.objectContaining({
            status: "active",
            audiences: [{ kind: "room", roomStreamId: STREAM_ID }],
          }),
        ],
      ],
      findActiveBySourceConversation: [
        [memoryHost, WORKSPACE_ID, CONVERSATION_ID, [{ kind: "room", roomStreamId: STREAM_ID }]],
      ],
      updateEmbedding: [[WORKSPACE_ID, expect.stringMatching(/^memo_/), [0.1, 0.2]]],
      recordClassifiedReads: [
        [WORKSPACE_ID, [{ id: "pend_1", fingerprint: expect.any(String), readThrough: expect.any(Date) }]],
      ],
      markProcessed: [[WORKSPACE_ID, [expect.objectContaining({ id: "pend_1", version: 0 })]]],
    })
  })

  it("passes the workspace and the inserted memo's id to updateEmbedding in saveMemo", async () => {
    const { service, insert, updateEmbedding } = setupSaveMemo()

    await service.saveMemo(saveMemoInput)

    expect(updateEmbedding.mock.calls.map((c) => c.slice(1))).toEqual([
      [WORKSPACE_ID, insert.mock.calls[0]![1].id, [0.4, 0.5]],
    ])
  })

  it("passes the workspace and stream to findByStream and the workspace to updateEmbedding in captureSessionReflection", async () => {
    const { service, insert, findByStream, updateEmbedding } = setupReflection({})

    await service.captureSessionReflection(reflectionInput)

    expect({
      findByStream: findByStream.mock.calls.map((c) => c.slice(1)),
      updateEmbedding: updateEmbedding.mock.calls.map((c) => c.slice(1)),
    }).toEqual({
      findByStream: [[memoryHost, WORKSPACE_ID, STREAM_ID, expect.objectContaining({ status: "active" })]],
      updateEmbedding: [[WORKSPACE_ID, insert.mock.calls[0]![1].id, [0.3, 0.6]]],
    })
  })
})

describe("MemoService.processBatch — re-classification change gate", () => {
  afterEach(() => mock.restore())

  it("classifies a conversation it has never seen and records what it was shown", async () => {
    const { service, classifyConversation, recordReads } = setupService({ memoContents: [memoContent] })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(classifyConversation).toHaveBeenCalledTimes(1)
    expect(recordReads.mock.calls[0]?.[2]).toEqual([
      {
        id: "pend_1",
        fingerprint: expect.any(String) as unknown as string,
        readThrough: new Date("2026-07-01T10:05:00.000Z"),
      },
    ])
  })

  it("should leave the item pending and unfingerprinted when a spend limit denies classification", async () => {
    const { service, classifyConversation, recordReads } = setupService({ memoContents: [memoContent] })
    classifyConversation.mockImplementation(async () => {
      throw new AISpendDeniedError(
        { workspaceId: WORKSPACE_ID, functionId: "memo-classify-conversation" },
        "workspace_limit"
      )
    })
    const markProcessed = spyOn(PendingItemRepository, "markProcessed").mockResolvedValue(undefined as never)

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect({
      result,
      fingerprints: recordReads.mock.calls[0]?.[2],
      markProcessedCalls: markProcessed.mock.calls.length,
    }).toEqual({ result: { processed: 0, memosCreated: 0 }, fingerprints: [], markProcessedCalls: 0 })
  })

  it("skips the AI call when the conversation is unchanged since that pass", async () => {
    // The digest the previous pass would have stored, derived from the same
    // fakes this batch will load.
    const stored = classificationFingerprint(fakeConversation(), [...fakeMessages().values()], [], [])
    const { service, classifyConversation, recordReads } = setupService({
      memoContents: [memoContent],
      pendingItem: { classifiedFingerprint: stored },
    })

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(classifyConversation).not.toHaveBeenCalled()
    expect(result.memosCreated).toBe(0)
    // Nothing new was asked, so nothing new is recorded — the stored digest still stands.
    expect(recordReads.mock.calls[0]?.[2]).toEqual([])
  })

  it("still marks a skipped item processed, so it does not re-queue forever", async () => {
    const stored = classificationFingerprint(fakeConversation(), [...fakeMessages().values()], [], [])
    const { service } = setupService({
      memoContents: [memoContent],
      pendingItem: { classifiedFingerprint: stored },
    })
    const markProcessed = PendingItemRepository.markProcessed as unknown as ReturnType<typeof mock>

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(markProcessed.mock.calls[0]?.[2]).toEqual([expect.objectContaining({ id: "pend_1", version: 0 })])
  })

  it("classifies again when the stored digest is stale", async () => {
    const { service, classifyConversation } = setupService({
      memoContents: [memoContent],
      pendingItem: { classifiedFingerprint: "digest-from-before-the-last-two-messages" },
    })

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(classifyConversation).toHaveBeenCalledTimes(1)
  })

  it("asks again when an open action item has appeared in the stream since that pass", async () => {
    const stored = classificationFingerprint(fakeConversation(), [...fakeMessages().values()], [], [])
    const { service, classifyConversation, findByStream } = setupService({
      memoContents: [memoContent],
      pendingItem: { classifiedFingerprint: stored },
    })
    findByStream.mockResolvedValue([
      fakeMemoRow("memo_open", { knowledgeType: "action_item", sourceConversationId: "conv_other" }),
    ])

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect(classifyConversation).toHaveBeenCalledTimes(1)
  })
})

describe("MemoService.processBatch — a conversation that settles an open action item of its stream", () => {
  afterEach(() => mock.restore())

  const openItem = () =>
    fakeMemoRow("memo_open", {
      knowledgeType: "action_item",
      memoType: "conversation",
      sourceConversationId: "conv_other",
      sourceMessageId: null,
    })
  const settlesOnly = { ...classification, isKnowledgeWorthy: false, confidence: 0.2, settlesOpenActionItem: true }

  it("reaches the memorizer though it holds no memo of its own, and retires the item it was shown", async () => {
    const item = openItem()
    const { service, classifyConversation, memorizeConversation, findByStream, captureEvent } = setupService({
      memoContents: [],
      retiresMemoIds: ["memo_open"],
    })
    findByStream.mockResolvedValue([item, fakeMemoRow("memo_decision", { sourceConversationId: "conv_other" })])
    classifyConversation.mockResolvedValue(settlesOnly)
    spyOn(MemoRepository, "lockCardVersions").mockResolvedValue(new Map([["memo_open", item.cardVersion]]))
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([["memo_open", { ...item, status: "superseded" }]])
    )
    const markSuperseded = spyOn(MemoRepository, "markSuperseded").mockImplementation(
      async (_db, _workspaceId, ids) => ids
    )

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect({
      result,
      openItemsShown: (classifyConversation.mock.calls[0] as unknown[] | undefined)?.[3],
      memoryContext: (
        memorizeConversation.mock.calls[0]?.[1] as unknown as { memoryContext: Memo[] }
      ).memoryContext.map((memo) => memo.id),
      retired: markSuperseded.mock.calls.map((call) => call[2]),
      outcome: captureEvent.mock.calls.map(([event]) => event.properties),
    }).toEqual({
      result: { processed: 1, memosCreated: 0 },
      openItemsShown: [item],
      memoryContext: ["memo_open", "memo_decision"],
      retired: [["memo_open"]],
      outcome: [
        {
          outcome: "memorized",
          isRevision: false,
          memoCount: 0,
          retiredCount: 1,
          settlesOpenActionItem: true,
          $process_person_profile: false,
        },
      ],
    })
  })

  it("stops at the gate as before when the stream has no open action item", async () => {
    const { service, classifyConversation, memorizeConversation, captureEvent } = setupService({
      memoContents: [],
      retiresMemoIds: ["memo_open"],
    })
    classifyConversation.mockResolvedValue({ ...settlesOnly, settlesOpenActionItem: false })

    const result = await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect({
      result,
      openItemsShown: (classifyConversation.mock.calls[0] as unknown[] | undefined)?.[3],
      memorized: memorizeConversation.mock.calls.length,
      outcomes: captureEvent.mock.calls.map(([event]) => event.properties?.outcome),
    }).toEqual({
      result: { processed: 1, memosCreated: 0 },
      openItemsShown: [],
      memorized: 0,
      outcomes: ["not_worthy"],
    })
  })

  it("does not list the conversation's own action item as an open item of the stream", async () => {
    const own = fakeMemoRow("memo_own", { knowledgeType: "action_item", sourceConversationId: CONVERSATION_ID })
    const { service, classifyConversation, findByStream, findActiveBySourceConversation } = setupService({
      memoContents: [],
    })
    findByStream.mockResolvedValue([own])
    findActiveBySourceConversation.mockResolvedValue([own])

    await service.processBatch(WORKSPACE_ID, STREAM_ID)

    expect((classifyConversation.mock.calls[0] as unknown[] | undefined)?.slice(2, 4)).toEqual([[own], []])
  })
})
