import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { DraftsService } from "./service"
import { DraftsRepository, type Draft } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import * as dbModule from "../../db"

const WORKSPACE_ID = "ws_1"
const USER_ID = "usr_1"
const DRAFT_ID = "draft_01"
const NOW = new Date("2026-06-13T12:00:00.000Z")

function fakeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: DRAFT_ID,
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    scope: "stream:stream_1",
    rootStreamId: "stream_1",
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "hello",
    attachmentIds: [],
    command: null,
    contextRefs: null,
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
    version: 1,
    lastClientWriteId: "write_1",
    stashedAt: null,
    supersededWriteIds: null,
    clientUpdatedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  }
}

function baseUpsertParams() {
  return {
    stashedAt: null,
    workspaceId: WORKSPACE_ID,
    userId: USER_ID,
    id: DRAFT_ID,
    scope: "stream:stream_1",
    rootStreamId: "stream_1" as string | null,
    expectedVersion: 0,
    writeId: "write_1",
    priorWriteIds: [] as string[],
    clientUpdatedAt: NOW,
    contentJson: { type: "doc" as const, content: [] },
    contentMarkdown: "hello",
    attachmentIds: [] as string[],
    command: null,
    contextRefs: null,
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
}

function setupService() {
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
  return new DraftsService({ pool: {} as any })
}

describe("DraftsService.upsert", () => {
  afterEach(() => mock.restore())

  it("inserts a brand-new draft and publishes draft:upserted without splitting", async () => {
    const service = setupService()
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValue(fakeDraft())
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert(baseUpsertParams())

    expect(result.split).toBe(false)
    expect(result.originalId).toBeUndefined()
    expect(result.draft.id).toBe(DRAFT_ID)
    expect(outbox).toHaveBeenCalledWith(
      expect.anything(),
      "draft:upserted",
      expect.objectContaining({ targetUserId: USER_ID, workspaceId: WORKSPACE_ID })
    )
  })

  it("returns the row unchanged on an EXACT lost-ack retry (same writeId) — true idempotency, no version churn", async () => {
    const service = setupService()
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValue(null)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 4, lastClientWriteId: "write_retry" })
    )
    const casUpdate = spyOn(DraftsRepository, "casUpdate")
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_retry", expectedVersion: 3 })

    expect(result.split).toBe(false)
    expect(result.draft.version).toBe(4)
    expect(casUpdate).not.toHaveBeenCalled()
    expect(outbox).not.toHaveBeenCalled()
  })

  it("SPLITS on genuine drift: keeps the original id, mints a fresh draft, returns originalId + keptDraft", async () => {
    const service = setupService()
    const splitRow = fakeDraft({ id: "draft_split", version: 1 })
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValueOnce(null).mockResolvedValueOnce(splitRow)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 5, lastClientWriteId: "write_other_device" })
    )
    spyOn(DraftsRepository, "casUpdate").mockResolvedValue(null)
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_drift", expectedVersion: 2 })

    expect(result).toMatchObject({ split: true, originalId: DRAFT_ID, draft: { id: "draft_split" } })
    expect(result.keptDraft).toMatchObject({ id: DRAFT_ID, version: 5 })
  })

  it("drops a late first insert whose lineage the negative tombstone superseded (discard raced the insert)", async () => {
    const service = setupService()
    const insertIfAbsent = spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValue(null)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 1, lastClientWriteId: null, supersededWriteIds: ["write_late"], deletedAt: NOW })
    )
    const casUpdate = spyOn(DraftsRepository, "casUpdate")
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_late", expectedVersion: 0 })

    expect(result.split).toBe(false)
    expect(result.originalId).toBeUndefined()
    expect(result.draft.id).toBe(DRAFT_ID)
    expect(insertIfAbsent).toHaveBeenCalledTimes(1)
    expect(casUpdate).not.toHaveBeenCalled()
    expect(outbox).not.toHaveBeenCalled()
  })

  it("SPLITS a version-0 push onto a tombstone with no lineage evidence (no-loss default)", async () => {
    const service = setupService()
    const splitRow = fakeDraft({ id: "draft_split", version: 1 })
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValueOnce(null).mockResolvedValueOnce(splitRow)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 2, lastClientWriteId: "write_other", supersededWriteIds: null, deletedAt: NOW })
    )
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_late", expectedVersion: 0 })

    expect(result).toMatchObject({ split: true, originalId: DRAFT_ID, draft: { id: "draft_split" } })
  })

  it("SPLITS when only a PRIOR write id matches the tombstone's last accepted write (unsent tail survives)", async () => {
    const service = setupService()
    const splitRow = fakeDraft({ id: "draft_split", version: 1 })
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValueOnce(null).mockResolvedValueOnce(splitRow)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 3, lastClientWriteId: "write_1", supersededWriteIds: [], deletedAt: NOW })
    )
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({
      ...baseUpsertParams(),
      writeId: "write_2",
      priorWriteIds: ["write_1"],
      expectedVersion: 1,
    })

    expect(result).toMatchObject({ split: true, originalId: DRAFT_ID, draft: { id: "draft_split" } })
  })

  it("drops a lost-ack retry landing on its own tombstone (resolve raced the write) — no zombie split", async () => {
    const service = setupService()
    const insertIfAbsent = spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValue(null)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({ version: 3, lastClientWriteId: "write_dup", deletedAt: NOW })
    )
    const casUpdate = spyOn(DraftsRepository, "casUpdate")
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_dup", expectedVersion: 2 })

    expect(result.split).toBe(false)
    expect(result.originalId).toBeUndefined()
    expect(insertIfAbsent).toHaveBeenCalledTimes(1)
    expect(casUpdate).not.toHaveBeenCalled()
    expect(outbox).not.toHaveBeenCalled()
  })

  it("still SPLITS on a tombstone for a foreign write lineage (no-loss for another device's edits)", async () => {
    const service = setupService()
    const splitRow = fakeDraft({ id: "draft_split", version: 1 })
    spyOn(DraftsRepository, "insertIfAbsent").mockResolvedValueOnce(null).mockResolvedValueOnce(splitRow)
    spyOn(DraftsRepository, "findByIdForUpdate").mockResolvedValue(
      fakeDraft({
        version: 3,
        lastClientWriteId: "write_other",
        supersededWriteIds: ["write_other_inflight"],
        deletedAt: NOW,
      })
    )
    const casUpdate = spyOn(DraftsRepository, "casUpdate")
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.upsert({ ...baseUpsertParams(), writeId: "write_mine", expectedVersion: 2 })

    expect(result).toMatchObject({ split: true, originalId: DRAFT_ID, draft: { id: "draft_split" } })
    expect(result.keptDraft).toBeUndefined()
    expect(casUpdate).not.toHaveBeenCalled()
  })
})

describe("DraftsService.resolve", () => {
  afterEach(() => mock.restore())

  it("soft-deletes on a version match and publishes draft:deleted", async () => {
    const service = setupService()
    const softDelete = spyOn(DraftsRepository, "softDeleteCas").mockResolvedValue(fakeDraft({ deletedAt: NOW }))
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.resolve({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      id: DRAFT_ID,
      expectedVersion: 1,
      supersededWriteIds: ["write_sent"],
    })

    expect(result.resolved).toBe(true)
    expect(softDelete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ expectedVersion: 1, supersededWriteIds: ["write_sent"] })
    )
    expect(outbox).toHaveBeenCalledWith(
      expect.anything(),
      "draft:deleted",
      expect.objectContaining({ targetUserId: USER_ID, draftId: DRAFT_ID })
    )
  })

  it("declines on version drift — the drifted copy survives, nothing published, lineage still merged onto a tombstone", async () => {
    const service = setupService()
    spyOn(DraftsRepository, "softDeleteCas").mockResolvedValue(null)
    const merge = spyOn(DraftsRepository, "mergeTombstoneSupersededWriteIds").mockResolvedValue()
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await service.resolve({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      id: DRAFT_ID,
      expectedVersion: 1,
      supersededWriteIds: ["write_sent"],
    })

    expect(result.resolved).toBe(false)
    expect(outbox).not.toHaveBeenCalled()
    expect(merge).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: DRAFT_ID, supersededWriteIds: ["write_sent"] })
    )
  })
})

describe("DraftsService.delete", () => {
  afterEach(() => mock.restore())

  it("does not publish when already tombstoned, but merges this device's lineage onto the tombstone", async () => {
    const service = setupService()
    spyOn(DraftsRepository, "softDelete").mockResolvedValue(null)
    const merge = spyOn(DraftsRepository, "mergeTombstoneSupersededWriteIds").mockResolvedValue()
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await service.delete({
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      id: DRAFT_ID,
      supersededWriteIds: ["write_inflight"],
    })

    expect(outbox).not.toHaveBeenCalled()
    expect(merge).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: DRAFT_ID, supersededWriteIds: ["write_inflight"] })
    )
  })
})
