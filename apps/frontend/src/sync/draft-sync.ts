import Dexie from "dexie"
import {
  db,
  generateLocalDraftId,
  getActiveDb,
  type CachedDraft,
  type PendingOperation,
  type ThreaDatabase,
} from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import type { DraftContextRef } from "@/lib/context-bag/types"
import {
  deleteDraftFromCache,
  hasSeededDraftCache,
  migrateDraftScopeInCache,
  migrateLoadedDraftInCache,
  setComposerLoadedInCache,
  upsertDraftInCache,
} from "@/stores/draft-store"
import {
  MAX_DRAFTS_PER_USER,
  type DeleteDraftInput,
  type Draft,
  type DraftDeletedPayload,
  type DraftUpsertedPayload,
  type ResolveDraftInput,
  type ResolveDraftResponse,
  type UpsertDraftInput,
  type UpsertDraftResponse,
} from "@threahq/types"
import { EMPTY_DOC, isEmptyContent } from "@/lib/prosemirror-utils"
import { clearStagedDraft, listStagedDrafts, readStagedDraft, type StagedDraft } from "@/lib/drafts/draft-staging"
import { getAccountAssertionGeneration } from "@/api/account-assertion"
import { isResolvedDraftEcho, markDraftMigrated } from "./draft-resolution-guard"
import { newOperationStamp } from "./operation-stamp"
import { draftWriteId } from "@/lib/ids"

export interface DraftsServiceLike {
  upsert: (workspaceId: string, id: string, input: UpsertDraftInput) => Promise<UpsertDraftResponse>
  resolve: (workspaceId: string, id: string, input: ResolveDraftInput) => Promise<ResolveDraftResponse>
  delete: (workspaceId: string, id: string, input?: DeleteDraftInput) => Promise<void>
}

export function cachedDraftFromWire(draft: Draft): CachedDraft {
  const contextRefs =
    draft.contextRefs && draft.contextRefs.length > 0 ? (draft.contextRefs as unknown as DraftContextRef[]) : undefined
  const clientUpdatedAt = Date.parse(draft.clientUpdatedAt)
  return {
    id: draft.id,
    workspaceId: draft.workspaceId,
    scope: draft.scope,
    contentJson: draft.contentJson ?? EMPTY_DOC,
    attachments: [],
    contextRefs,
    attachmentIds: draft.attachmentIds,
    baseVersion: draft.version,
    clientUpdatedAt: Number.isNaN(clientUpdatedAt) ? Date.now() : clientUpdatedAt,
    stashedAt: draft.stashedAt ? Date.parse(draft.stashedAt) : null,
    ...(draft.ciphertext != null
      ? { ciphertext: draft.ciphertext, envelope: draft.envelope, e2eVersion: draft.e2eVersion ?? undefined }
      : {}),
  }
}

function emitCacheAfterTxn(emit: () => void): void {
  const txn = Dexie.currentTransaction
  if (txn) txn.on("complete", emit)
  else emit()
}

function canPublishDraftCache(database: ThreaDatabase, workspaceId: string): boolean {
  return database === getActiveDb() && hasSeededDraftCache(workspaceId)
}

export async function putLocalDraft(row: CachedDraft, database: ThreaDatabase = getActiveDb()): Promise<void> {
  await database.drafts.put(row)
  if (canPublishDraftCache(database, row.workspaceId)) upsertDraftInCache(row.workspaceId, row)
}

export async function deleteLocalDraft(
  workspaceId: string,
  id: string,
  database: ThreaDatabase = getActiveDb()
): Promise<CachedDraft | undefined> {
  let clearedScope: string | null = null
  let removed: CachedDraft | undefined
  await database.transaction("rw", database.drafts, database.composerLoaded, async () => {
    const row = await database.drafts.get(id)
    if (!row) return
    removed = row
    const loaded = await database.composerLoaded.get([workspaceId, row.scope])
    if (loaded?.draftId === id) {
      await database.composerLoaded.delete([workspaceId, row.scope])
      clearedScope = row.scope
    }
    await database.drafts.delete(id)
  })
  emitCacheAfterTxn(() => {
    if (!canPublishDraftCache(database, workspaceId)) return
    deleteDraftFromCache(workspaceId, id)
    if (clearedScope) setComposerLoadedInCache(workspaceId, clearedScope, null)
  })
  return removed
}

export async function deleteDraftById(workspaceId: string, id: string): Promise<void> {
  await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    const removed = await deleteLocalDraft(workspaceId, id)
    if (removed) await syncDraftRemoval(workspaceId, id, removed.baseVersion)
  })
}

export async function migrateLocalDraftScope(
  workspaceId: string,
  fromScope: string,
  toRow: CachedDraft,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  let movedToScope: string | null = null
  await database.transaction("rw", database.drafts, database.composerLoaded, async () => {
    await database.drafts.put(toRow)
    const loaded = await database.composerLoaded.get([workspaceId, fromScope])
    if (loaded?.draftId === toRow.id) {
      await database.composerLoaded.delete([workspaceId, fromScope])
      await database.composerLoaded.put({ scope: toRow.scope, workspaceId, draftId: toRow.id })
      movedToScope = toRow.scope
    }
  })
  emitCacheAfterTxn(() => {
    if (!canPublishDraftCache(database, workspaceId)) return
    migrateDraftScopeInCache(workspaceId, fromScope, toRow, movedToScope)
  })
}

export async function migrateLocalDraftId(
  workspaceId: string,
  fromId: string,
  toRow: CachedDraft,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  markDraftMigrated(fromId, toRow.id)
  let repointedScope: string | null = null
  let finalRow: CachedDraft = toRow
  await database.transaction("rw", database.drafts, database.composerLoaded, async () => {
    const live = await database.drafts.get(fromId)
    finalRow = live ? { ...live, id: toRow.id, baseVersion: toRow.baseVersion } : toRow
    await database.drafts.put(finalRow)
    const loaded = await database.composerLoaded.get([workspaceId, finalRow.scope])
    if (loaded?.draftId === fromId) {
      await database.composerLoaded.put({ ...loaded, draftId: finalRow.id })
      repointedScope = finalRow.scope
    }
    await database.drafts.delete(fromId)
  })
  emitCacheAfterTxn(() => {
    if (!canPublishDraftCache(database, workspaceId)) return
    migrateLoadedDraftInCache(workspaceId, fromId, finalRow, repointedScope)
  })
}

async function pendingDraftOps(
  type: "upsert_draft" | "resolve_draft" | "delete_draft",
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<PendingOperation[]> {
  const ops = await database.pendingOperations.where("type").equals(type).toArray()
  return ops.filter((op) => op.payload.draftId === draftId)
}

export async function hasPendingDraftUpsert(
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<boolean> {
  return (await pendingDraftOps("upsert_draft", draftId, database)).length > 0
}

export async function hasPendingDraftDelete(
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<boolean> {
  return (await pendingDraftOps("delete_draft", draftId, database)).length > 0
}

export async function pendingDraftResolveVersion(
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<number | undefined> {
  const ops = await pendingDraftOps("resolve_draft", draftId, database)
  let version: number | undefined
  for (const op of ops) {
    const expected = Number(op.payload.expectedVersion)
    if (!Number.isFinite(expected)) continue
    version = version === undefined ? expected : Math.max(version, expected)
  }
  return version
}

async function pendingSupersededWriteKind(
  writeId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<"resolve" | "delete" | null> {
  const [resolves, deletes] = await Promise.all([
    database.pendingOperations.where("type").equals("resolve_draft").toArray(),
    database.pendingOperations.where("type").equals("delete_draft").toArray(),
  ])
  const carries = (op: PendingOperation) =>
    Array.isArray(op.payload.supersededWriteIds) && op.payload.supersededWriteIds.some((value) => value === writeId)
  if (resolves.some(carries)) return "resolve"
  if (deletes.some(carries)) return "delete"
  return null
}

const MAX_PRIOR_WRITE_IDS = 64

function opWriteLineage(op: PendingOperation): string[] {
  const ids: string[] = []
  if (typeof op.payload.writeId === "string") ids.push(op.payload.writeId)
  if (Array.isArray(op.payload.priorWriteIds)) {
    for (const id of op.payload.priorWriteIds) {
      if (typeof id === "string") ids.push(id)
    }
  }
  return ids
}

export async function enqueueDraftUpsert(
  workspaceId: string,
  draftId: string,
  options?: {
    forceNewOp?: boolean
  },
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await database.transaction("rw", database.pendingOperations, async () => {
    const dupes = await pendingDraftOps("upsert_draft", draftId, database)
    if (!options?.forceNewOp && dupes.length > 0 && dupes.every((op) => op.startedAt === undefined)) {
      return
    }
    const priorWriteIds = [...new Set(dupes.flatMap(opWriteLineage))].slice(0, MAX_PRIOR_WRITE_IDS)
    if (dupes.length > 0) await database.pendingOperations.bulkDelete(dupes.map((op) => op.id))
    await database.pendingOperations.add({
      ...newOperationStamp(),
      workspaceId,
      type: "upsert_draft",
      payload: { draftId, writeId: draftWriteId(), priorWriteIds },
      retryCount: 0,
    })
  })
}

export async function enqueueDraftDelete(
  workspaceId: string,
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await database.transaction("rw", database.pendingOperations, async () => {
    const upserts = await pendingDraftOps("upsert_draft", draftId, database)
    const deletes = await pendingDraftOps("delete_draft", draftId, database)
    const supersededWriteIds = [
      ...new Set([
        ...upserts.flatMap(opWriteLineage),
        ...deletes.flatMap((op) =>
          Array.isArray(op.payload.supersededWriteIds)
            ? op.payload.supersededWriteIds.filter((id): id is string => typeof id === "string")
            : []
        ),
      ]),
    ].slice(0, MAX_PRIOR_WRITE_IDS)
    const stale = [...upserts, ...deletes]
    if (stale.length > 0) await database.pendingOperations.bulkDelete(stale.map((op) => op.id))
    await database.pendingOperations.add({
      ...newOperationStamp(),
      workspaceId,
      type: "delete_draft",
      payload: { draftId, supersededWriteIds },
      retryCount: 0,
    })
  })
}

export async function enqueueDraftResolve(
  workspaceId: string,
  draftId: string,
  expectedVersion: number,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await database.transaction("rw", database.pendingOperations, async () => {
    const pendingUpserts = await pendingDraftOps("upsert_draft", draftId, database)
    const staleResolves = await pendingDraftOps("resolve_draft", draftId, database)
    const supersededWriteIds = [
      ...new Set([
        ...pendingUpserts.flatMap(opWriteLineage),
        ...staleResolves.flatMap((op) =>
          Array.isArray(op.payload.supersededWriteIds)
            ? op.payload.supersededWriteIds.filter((id): id is string => typeof id === "string")
            : []
        ),
      ]),
    ].slice(0, MAX_PRIOR_WRITE_IDS)
    const stale = [...staleResolves, ...(await pendingDraftOps("delete_draft", draftId, database))]
    if (stale.length > 0) await database.pendingOperations.bulkDelete(stale.map((op) => op.id))
    await database.pendingOperations.add({
      ...newOperationStamp(),
      workspaceId,
      type: "resolve_draft",
      payload: { draftId, expectedVersion, supersededWriteIds },
      retryCount: 0,
    })
  })
}

export async function cancelPendingDraftUpsert(
  draftId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const dupes = await pendingDraftOps("upsert_draft", draftId, database)
  if (dupes.length > 0) await database.pendingOperations.bulkDelete(dupes.map((op) => op.id))
}

export async function syncDraftRemoval(
  workspaceId: string,
  id: string,
  _baseVersion: number | undefined
): Promise<void> {
  await enqueueDraftDelete(workspaceId, id)
}

export async function syncDraftResolution(
  workspaceId: string,
  id: string,
  baseVersion: number | undefined
): Promise<void> {
  if ((baseVersion ?? 0) > 0) {
    await enqueueDraftResolve(workspaceId, id, baseVersion as number)
  } else {
    await enqueueDraftDelete(workspaceId, id)
  }
}

export async function applyDraftUpserted(
  payload: DraftUpsertedPayload,
  expectedWorkspaceId: string,
  pendingUpsertIds?: ReadonlySet<string>,
  pendingDeleteIds?: ReadonlySet<string>,
  pendingResolveVersions?: ReadonlyMap<string, number>,
  pendingResolveSupersededWriteIds?: ReadonlySet<string>,
  pendingDeleteSupersededWriteIds?: ReadonlySet<string>,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const { draft } = payload
  if (draft.workspaceId !== expectedWorkspaceId) return

  if (isResolvedDraftEcho(draft.id, draft.version)) return

  const pendingResolveVersion =
    pendingResolveVersions?.get(draft.id) ?? (await pendingDraftResolveVersion(draft.id, database))
  if (pendingResolveVersion !== undefined && draft.version <= pendingResolveVersion) return

  const lastWriteId = draft.lastClientWriteId ?? null
  let ownWriteKind: "resolve" | "delete" | null = null
  if (lastWriteId) {
    if (pendingResolveSupersededWriteIds || pendingDeleteSupersededWriteIds) {
      if (pendingResolveSupersededWriteIds?.has(lastWriteId)) ownWriteKind = "resolve"
      else if (pendingDeleteSupersededWriteIds?.has(lastWriteId)) ownWriteKind = "delete"
    } else {
      ownWriteKind = await pendingSupersededWriteKind(lastWriteId, database)
    }
  }
  if (ownWriteKind === "resolve") {
    await enqueueDraftResolve(expectedWorkspaceId, draft.id, draft.version, database)
    return
  }
  if (ownWriteKind === "delete") {
    await enqueueDraftDelete(expectedWorkspaceId, draft.id, database)
    return
  }

  const deleting = pendingDeleteIds ? pendingDeleteIds.has(draft.id) : await hasPendingDraftDelete(draft.id, database)
  if (deleting) return

  const dirty = pendingUpsertIds ? pendingUpsertIds.has(draft.id) : await hasPendingDraftUpsert(draft.id, database)
  if (dirty) return

  const local = await database.drafts.get(draft.id)
  if (!local) {
    await putLocalDraft(cachedDraftFromWire(draft), database)
    return
  }

  if (draft.version <= (local.baseVersion ?? 0)) return

  const accepted = { ...cachedDraftFromWire(draft), attachments: local.attachments }
  if (local.scope !== draft.scope) {
    await migrateLocalDraftScope(expectedWorkspaceId, local.scope, accepted, database)
  } else {
    await putLocalDraft(accepted, database)
  }
}

export async function applyDraftDeleted(payload: DraftDeletedPayload, expectedWorkspaceId: string): Promise<void> {
  if (payload.workspaceId !== expectedWorkspaceId) return

  const preserved = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    if (!(await hasPendingDraftUpsert(payload.draftId))) return false
    const current = await db.drafts.get(payload.draftId)
    if (!current) return false
    const replacementId = generateLocalDraftId()
    await cancelPendingDraftUpsert(payload.draftId)
    await migrateLocalDraftId(payload.workspaceId, payload.draftId, {
      ...current,
      id: replacementId,
      baseVersion: 0,
    })
    await enqueueDraftUpsert(payload.workspaceId, replacementId)
    return true
  })
  if (preserved) return

  await cancelPendingDraftUpsert(payload.draftId)
  await deleteLocalDraft(payload.workspaceId, payload.draftId)
}

export async function applyDraftsBootstrap(workspaceId: string, drafts: Draft[]): Promise<void> {
  const serverIds = new Set(drafts.map((d) => d.id))
  const [upsertOps, deleteOps, resolveOps] = await Promise.all([
    db.pendingOperations.where("type").equals("upsert_draft").toArray(),
    db.pendingOperations.where("type").equals("delete_draft").toArray(),
    db.pendingOperations.where("type").equals("resolve_draft").toArray(),
  ])
  const pendingUpsertIds = new Set(upsertOps.map((op) => op.payload.draftId as string))
  const pendingDeleteIds = new Set(deleteOps.map((op) => op.payload.draftId as string))
  const pendingResolveVersions = new Map<string, number>()
  const collectSuperseded = (op: PendingOperation, into: Set<string>) => {
    if (!Array.isArray(op.payload.supersededWriteIds)) return
    for (const value of op.payload.supersededWriteIds) {
      if (typeof value === "string") into.add(value)
    }
  }
  const pendingResolveSupersededWriteIds = new Set<string>()
  const pendingDeleteSupersededWriteIds = new Set<string>()
  for (const op of resolveOps) {
    const draftId = op.payload.draftId as string
    const expectedVersion = Number(op.payload.expectedVersion)
    if (Number.isFinite(expectedVersion)) {
      pendingResolveVersions.set(draftId, Math.max(pendingResolveVersions.get(draftId) ?? 0, expectedVersion))
    }
    collectSuperseded(op, pendingResolveSupersededWriteIds)
  }
  for (const op of deleteOps) collectSuperseded(op, pendingDeleteSupersededWriteIds)
  for (const draft of drafts) {
    await applyDraftUpserted(
      { workspaceId: draft.workspaceId, targetUserId: draft.userId, draft },
      workspaceId,
      pendingUpsertIds,
      pendingDeleteIds,
      pendingResolveVersions,
      pendingResolveSupersededWriteIds,
      pendingDeleteSupersededWriteIds
    )
  }

  const snapshotTruncated = drafts.length >= MAX_DRAFTS_PER_USER

  const localDrafts = await db.drafts.where("workspaceId").equals(workspaceId).toArray()
  for (const local of localDrafts) {
    if (serverIds.has(local.id)) continue
    const confirmed = (local.baseVersion ?? 0) > 0
    const queued = pendingUpsertIds.has(local.id)
    if (confirmed) {
      if (!queued && !snapshotTruncated) await deleteLocalDraft(workspaceId, local.id)
    } else if (!queued) {
      await enqueueDraftUpsert(workspaceId, local.id)
      pendingUpsertIds.add(local.id)
    }
  }
}

export async function reconcileStagedDrafts(workspaceId: string): Promise<void> {
  const staged = listStagedDrafts(workspaceId)
  for (const entry of staged) {
    try {
      await applyStagedDraft(workspaceId, entry)
    } catch (err) {
      console.error("Failed to recover staged draft", err)
      continue
    }
    clearStagedDraft(workspaceId, entry.scope)
  }
}

export async function recoverStagedDraft(workspaceId: string, scope: string): Promise<void> {
  const entry = readStagedDraft(workspaceId, scope)
  if (!entry) return
  await applyStagedDraft(workspaceId, entry)
  const current = readStagedDraft(workspaceId, scope)
  if (current && JSON.stringify(current.contentJson) !== JSON.stringify(entry.contentJson)) return
  clearStagedDraft(workspaceId, scope)
}

async function applyStagedDraft(workspaceId: string, entry: StagedDraft): Promise<void> {
  if (isEmptyContent(entry.contentJson)) return
  const loadedId = (await db.composerLoaded.get([workspaceId, entry.scope]))?.draftId ?? null
  const existing = loadedId ? await db.drafts.get(loadedId) : undefined

  if (existing?.ciphertext != null) return
  if (existing && JSON.stringify(existing.contentJson) === JSON.stringify(entry.contentJson)) return

  const id = existing?.id ?? generateLocalDraftId()
  await enqueueDraftUpsert(workspaceId, id)
  const row: CachedDraft = existing
    ? { ...existing, contentJson: entry.contentJson, clientUpdatedAt: entry.clientUpdatedAt }
    : {
        id,
        workspaceId,
        scope: entry.scope,
        contentJson: entry.contentJson,
        attachments: [],
        clientUpdatedAt: entry.clientUpdatedAt,
      }

  await db.transaction("rw", db.drafts, db.composerLoaded, async () => {
    await db.drafts.put(row)
    if (!existing) await db.composerLoaded.put({ scope: entry.scope, workspaceId, draftId: id })
  })
}

export async function executeDraftUpsert(
  workspaceId: string,
  draftId: string,
  writeIdValue: string,
  service: DraftsServiceLike,
  priorWriteIds: string[] = [],
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const account = getAccountGeneration()
  const assertion = getAccountAssertionGeneration()
  const retired = () => getAccountGeneration() !== account || getAccountAssertionGeneration() !== assertion
  const row = await database.drafts.get(draftId)
  if (!row || retired()) return

  const isE2e = row.ciphertext != null
  let attachmentIds: string[] = []
  if (!isE2e) {
    attachmentIds = row.attachments.length > 0 ? row.attachments.map((a) => a.id) : (row.attachmentIds ?? [])
  }
  const input: UpsertDraftInput = {
    scope: row.scope,
    rootStreamId: null,
    expectedVersion: row.baseVersion ?? 0,
    writeId: writeIdValue,
    priorWriteIds,
    clientUpdatedAt: new Date(row.clientUpdatedAt).toISOString(),
    contentJson: isE2e ? null : row.contentJson,
    attachmentIds,
    contextRefs: (row.contextRefs as unknown as Record<string, unknown>[] | undefined) ?? null,
    ciphertext: isE2e ? row.ciphertext : null,
    envelope: isE2e ? row.envelope : null,
    e2eVersion: isE2e ? (row.e2eVersion ?? null) : null,
    stashedAt: row.stashedAt ? new Date(row.stashedAt).toISOString() : null,
  }

  const res = await service.upsert(workspaceId, draftId, input)
  if (retired()) return

  if (res.split) {
    const current = await database.drafts.get(draftId)
    if (!current) {
      await deleteLocalDraft(workspaceId, res.draft.id, database)
      if ((await pendingDraftResolveVersion(draftId, database)) !== undefined) {
        await enqueueDraftResolve(workspaceId, res.draft.id, res.draft.version, database)
      } else {
        await enqueueDraftDelete(workspaceId, res.draft.id, database)
      }
      await cancelPendingDraftUpsert(draftId, database)
      await seedKeptDraft(res, workspaceId, database)
      return
    }
    await migrateLocalDraftId(
      workspaceId,
      draftId,
      {
        ...current,
        id: res.draft.id,
        baseVersion: res.draft.version,
      },
      database
    )
    await cancelPendingDraftUpsert(draftId, database)
    await enqueueDraftUpsert(workspaceId, res.draft.id, undefined, database)
    await seedKeptDraft(res, workspaceId, database)
    return
  }

  let confirmed: CachedDraft | undefined
  await database.transaction("rw", database.drafts, async () => {
    const current = await database.drafts.get(draftId)
    if (!current) return
    confirmed = { ...current, baseVersion: res.draft.version }
    await database.drafts.put(confirmed)
  })
  if (!confirmed) {
    if ((await pendingDraftResolveVersion(draftId, database)) !== undefined) {
      await enqueueDraftResolve(workspaceId, draftId, res.draft.version, database)
    } else {
      await enqueueDraftDelete(workspaceId, draftId, database)
    }
    return
  }
  if (canPublishDraftCache(database, workspaceId)) upsertDraftInCache(workspaceId, confirmed)
}

async function seedKeptDraft(
  res: UpsertDraftResponse,
  workspaceId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  if (!res.keptDraft) return
  await applyDraftUpserted(
    { workspaceId, targetUserId: res.keptDraft.userId, draft: res.keptDraft },
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    database
  )
}

export async function executeDraftResolve(
  workspaceId: string,
  draftId: string,
  expectedVersion: number,
  service: DraftsServiceLike,
  supersededWriteIds: string[] = []
): Promise<void> {
  await service.resolve(workspaceId, draftId, { expectedVersion, supersededWriteIds })
}

export async function executeDraftDelete(
  workspaceId: string,
  draftId: string,
  service: DraftsServiceLike,
  supersededWriteIds: string[] = []
): Promise<void> {
  await service.delete(workspaceId, draftId, { supersededWriteIds })
}
