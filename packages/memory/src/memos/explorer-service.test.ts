import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import { MemoExplorerService } from "./explorer-service"
import { MemoRepository, type Memo } from "./repository"
import {
  RecordMessageRepository as MessageRepository,
  RecordStreamRepository as StreamRepository,
  type RecordStream as Stream,
} from "@threahq/record"
import * as dbModule from "@threahq/backend-common"
import { ConversationRepository } from "../conversations/repository"
import { openActorDirectory, openMemoryHost } from "../open-host"
import type { EmbeddingServiceLike } from "./embedding-service"
import type { RerankerLike } from "./reranker"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_1"
const MEMO_ID = "memo_1"

function fakeMemo(overrides: Partial<Memo> = {}): Memo {
  return {
    id: MEMO_ID,
    workspaceId: WORKSPACE_ID,
    memoType: "message",
    sourceMessageId: "msg_1",
    sourceConversationId: null,
    title: "Original title",
    abstract: "Original abstract",
    keyPoints: ["one"],
    sourceMessageIds: [],
    participantIds: [],
    knowledgeType: "decision",
    tags: ["a"],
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
    createdAt: new Date("2026-05-01T00:00:00Z"),
    updatedAt: new Date("2026-05-01T00:00:00Z"),
    sourceStreamIds: null,
    requiresBrowse: false,
    archivedAt: null,
    earliestSourceAt: null,
    latestSourceAt: null,
    ...overrides,
  }
}

function fakeStream(): Stream {
  return {
    id: STREAM_ID,
    workspaceId: WORKSPACE_ID,
    type: "channel",
    slug: "general",
    displayName: "general",
    rootStreamId: null,
  } as unknown as Stream
}

function buildService() {
  const embed = mock(async () => [0.42])
  const embeddingService = { embed, embedBatch: mock(async () => [[0.42]]) } as unknown as EmbeddingServiceLike
  const reranker = { rerank: mock(async (_q, c: unknown[]) => c.map((_, i) => i)) } as unknown as RerankerLike
  const service = new MemoExplorerService({
    pool: {} as unknown as Pool,
    embeddingService,
    reranker,
    host: openMemoryHost,
  })
  return { service, embed, rerank: reranker.rerank as ReturnType<typeof mock> }
}

function stubSourceStreamResolution() {
  spyOn(MessageRepository, "findById").mockResolvedValue({ streamId: STREAM_ID } as never)
  spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream() as never)
  spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
  spyOn(MemoRepository, "filterVisibleIds").mockResolvedValue(new Set([MEMO_ID]))
}

const READERS = [{ kind: "users" as const, userIds: ["usr_1"] }]
const ACCESS = { accessibleStreamIds: [STREAM_ID], audiences: READERS }
const NO_ACCESS = { accessibleStreamIds: ["stream_other"], audiences: READERS }

afterEach(() => {
  mock.restore()
})

describe("MemoExplorerService.update (roadmap 6.1)", () => {
  beforeEach(() => {
    // The stemmer is detected from the memo read under lock inside the write
    // transaction; the race that lock closes is covered against real rows in
    // tests/integration/memo-attachment-search-config.
    spyOn(MemoRepository, "findByIdForUpdate").mockResolvedValue(fakeMemo())
  })

  it("re-embeds when the abstract changes and persists both in one transaction", async () => {
    const { service, embed } = buildService()
    stubSourceStreamResolution()
    const findById = spyOn(MemoRepository, "findById").mockResolvedValue(fakeMemo())
    const updated = fakeMemo({ abstract: "New abstract" })
    const updateSpy = spyOn(MemoRepository, "update").mockResolvedValue(updated)
    const embeddingSpy = spyOn(MemoRepository, "updateEmbedding").mockResolvedValue(undefined)
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: unknown) => unknown) =>
      fn({} as never)) as typeof dbModule.withTransaction)

    const result = await service.update(WORKSPACE_ID, MEMO_ID, ACCESS, { abstract: "New abstract" })

    expect(result?.memo.abstract).toBe("New abstract")
    expect(embed).toHaveBeenCalledTimes(1)
    expect(findById.mock.calls.map((c) => c.slice(1))).toEqual([[WORKSPACE_ID, MEMO_ID]])
    expect(embeddingSpy.mock.calls.map((c) => c.slice(1))).toEqual([[WORKSPACE_ID, MEMO_ID, [0.42]]])
    expect(updateSpy).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, MEMO_ID, {
      title: undefined,
      abstract: "New abstract",
      keyPoints: undefined,
      tags: undefined,
      searchConfig: "english",
    })
  })

  it("returns null when the source stream is not accessible", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(fakeMemo())
    const updateSpy = spyOn(MemoRepository, "update").mockResolvedValue(fakeMemo())

    const result = await service.update(WORKSPACE_ID, MEMO_ID, NO_ACCESS, { title: "x" })

    expect(result).toBeNull()
    expect(updateSpy).not.toHaveBeenCalled()
  })
})

describe("MemoExplorerService.archive / unarchive (roadmap 6.1)", () => {
  beforeEach(() => {
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: unknown) => unknown) =>
      fn({} as never)) as typeof dbModule.withTransaction)
  })

  it("archives an accessible memo", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    const findById = spyOn(MemoRepository, "findById").mockResolvedValue(fakeMemo())
    const archiveSpy = spyOn(MemoRepository, "archive").mockResolvedValue(fakeMemo({ status: "archived" }))

    const result = await service.archive(WORKSPACE_ID, MEMO_ID, ACCESS)

    expect(result?.memo.status).toBe("archived")
    expect(findById.mock.calls.map((c) => c.slice(1))).toEqual([[WORKSPACE_ID, MEMO_ID]])
    expect(archiveSpy.mock.calls.map((c) => c.slice(1))).toEqual([[WORKSPACE_ID, MEMO_ID]])
  })
})

describe("MemoExplorerService.getById (roadmap 6.1)", () => {
  it("resolves a conversation-sourced memo's source stream through the memo's own workspace", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(
      fakeMemo({ memoType: "conversation", sourceMessageId: null, sourceConversationId: "conv_1" })
    )
    const findConversation = spyOn(ConversationRepository, "findById").mockResolvedValue({
      id: "conv_1",
      streamId: STREAM_ID,
    } as never)

    const result = await service.getById(WORKSPACE_ID, MEMO_ID, ACCESS)

    expect(result?.memo.id).toBe(MEMO_ID)
    expect(findConversation).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, "conv_1")
  })

  function stubSupersededBy(successor: Memo) {
    spyOn(MemoRepository, "findById").mockImplementation(async (_db, _workspaceId, id) =>
      id === successor.id ? successor : fakeMemo({ status: "superseded" })
    )
    spyOn(MemoRepository, "findActiveSuccessor").mockResolvedValue(successor)
  }

  it("withholds the successor link when the successor is not visible to the reader", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    stubSupersededBy(fakeMemo({ id: "memo_2", requiresBrowse: true }))

    const result = await service.getById(WORKSPACE_ID, MEMO_ID, ACCESS)

    expect(result?.memo.status).toBe("superseded")
    expect(result?.successorMemoId).toBeNull()
  })
})

describe("MemoExplorerService.getById — agent provenance (roadmap 6.6)", () => {
  it("resolves the capturing persona's name for an agent-authored memo", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(
      fakeMemo({ authoredByKind: "agent", sourceSessionId: "agsess_1" })
    )
    const sessionLookup = spyOn(openActorDirectory, "sessionProvenance").mockResolvedValue({
      personaId: "persona_1",
      personaName: "Ariadne",
      streamId: STREAM_ID,
    })

    const result = await service.getById(WORKSPACE_ID, MEMO_ID, ACCESS)

    expect(result?.memo.authoredByKind).toBe("agent")
    expect(result?.capturedByPersonaName).toBe("Ariadne")
    expect(sessionLookup).toHaveBeenCalledWith(expect.anything(), WORKSPACE_ID, "agsess_1")
  })
})

describe("MemoExplorerService — user-scope owner gate (roadmap 6.4)", () => {
  const OWNER = {
    accessibleStreamIds: [STREAM_ID],
    userId: "usr_owner",
    audiences: [{ kind: "users" as const, userIds: ["usr_owner"] }],
  }
  const OTHER_USER = {
    accessibleStreamIds: [STREAM_ID],
    userId: "usr_other",
    audiences: [{ kind: "users" as const, userIds: ["usr_other"] }],
  }
  const NO_USER = { accessibleStreamIds: [STREAM_ID], audiences: READERS }
  const userMemo = () => fakeMemo({ scope: "user", scopeUserId: "usr_owner" })

  it("hides another user's private memo even with source-stream access (the footgun)", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(userMemo())

    expect(await service.getById(WORKSPACE_ID, MEMO_ID, OTHER_USER)).toBeNull()
    expect(await service.getById(WORKSPACE_ID, MEMO_ID, NO_USER)).toBeNull()
  })

  it("reranks by default and skips both the embedding and the reranker for a fast search with a caller embedding", async () => {
    const { service, embed, rerank } = buildService()
    const hybrid = spyOn(MemoRepository, "hybridSearch").mockResolvedValue([
      { memo: fakeMemo({ id: "memo_a" }), distance: 0.1, sourceStream: null, rootStream: null },
      { memo: fakeMemo({ id: "memo_b" }), distance: 0.2, sourceStream: null, rootStream: null },
    ])
    const base = { workspaceId: WORKSPACE_ID, permissions: OWNER, query: "prefs" }

    await service.search(base)
    expect(embed).toHaveBeenCalledTimes(1)
    expect(rerank).toHaveBeenCalledTimes(1)
    expect(hybrid).toHaveBeenLastCalledWith(
      expect.anything(),
      openMemoryHost,
      expect.objectContaining({ embedding: [0.42], limit: 50 })
    )

    const fast = await service.search({ ...base, mode: "fast", embedding: [0.9] })
    expect(embed).toHaveBeenCalledTimes(1)
    expect(rerank).toHaveBeenCalledTimes(1)
    expect(hybrid).toHaveBeenLastCalledWith(
      expect.anything(),
      openMemoryHost,
      expect.objectContaining({ embedding: [0.9], limit: 30 })
    )
    expect(fast.map((r) => r.memo.id)).toEqual(["memo_a", "memo_b"])
  })

  it("refuses to delete a shared (workspace-scoped) memo — archive is the path there", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(fakeMemo({ scope: "workspace", scopeUserId: null }))
    const del = spyOn(MemoRepository, "delete").mockResolvedValue(true)

    expect(await service.delete(WORKSPACE_ID, MEMO_ID, OWNER)).toBe("forbidden")
    expect(del).not.toHaveBeenCalled()
  })

  it("reports not_found when deleting another user's private memo", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(userMemo())
    const del = spyOn(MemoRepository, "delete").mockResolvedValue(true)

    expect(await service.delete(WORKSPACE_ID, MEMO_ID, OTHER_USER)).toBe("not_found")
    expect(del).not.toHaveBeenCalled()
  })
})

describe("MemoExplorerService — audience gate", () => {
  it("should return null for a memo when the caller's audience cannot read it despite source-stream access", async () => {
    const { service } = buildService()
    stubSourceStreamResolution()
    spyOn(MemoRepository, "findById").mockResolvedValue(fakeMemo())
    const filterVisibleIds = spyOn(MemoRepository, "filterVisibleIds").mockResolvedValue(new Set())

    expect(await service.getById(WORKSPACE_ID, MEMO_ID, ACCESS)).toBeNull()
    expect(filterVisibleIds).toHaveBeenCalledWith(expect.anything(), openMemoryHost, WORKSPACE_ID, [MEMO_ID], READERS)
  })
})
