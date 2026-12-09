import { DisabledAnalyticsReporter, type AnalyticsEvent } from "@threahq/backend-common"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import {
  classificationFingerprint,
  ConversationRepository,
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
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `memo-batch:${STREAM_ID}`,
    ])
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
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `memo-batch:${STREAM_ID}`,
    ])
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
    expect(clientQuery).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `memo-batch:${STREAM_ID}`,
    ])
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
})

describe("MemoService — stream-context projection privacy + scoping", () => {
  afterEach(() => mock.restore())

  it("writes no projection row for a private save into a shared stream (title would leak)", async () => {
    const { service, contextInsertMany, streamEventInsertMany } = setupSaveMemo()

    await service.saveMemo({ ...saveMemoInput, scope: "user", invokingUserId: "usr_human" })

    expect(streamEventInsertMany).not.toHaveBeenCalled()
    expect(contextInsertMany).not.toHaveBeenCalled()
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
})
