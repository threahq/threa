import { useCallback, useEffect, useRef } from "react"
import { getAccountAssertionGeneration } from "@/api/account-assertion"
import { db, generateLocalDraftId, getActiveDb, type CachedDraft, type DraftAttachment, type ThreaDatabase } from "@/db"
import type { DraftContextRef } from "@/lib/context-bag/types"
import {
  deleteDraftFromCache,
  hasSeededDraftCache,
  setComposerLoadedInCache,
  upsertDraftInCache,
  upsertLoadedDraftInCache,
  useComposerLoadedFromStore,
  useDraftsFromStore,
} from "@/stores/draft-store"
import {
  enqueueDraftUpsert,
  migrateLocalDraftScope,
  recoverStagedDraft,
  syncDraftRemoval,
  syncDraftResolution,
} from "@/sync/draft-sync"
import { clearStagedDraft, readStagedDraft, stageDraftContent } from "@/lib/drafts/draft-staging"
import {
  getScopeResolveSeq,
  markDraftResolved,
  recordScopeResolved,
  resolveMigratedDraftId,
} from "@/sync/draft-resolution-guard"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { type JSONContent, draftStreamScope, draftThreadScope } from "@threahq/types"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { EMPTY_DOC, isEmptyContent } from "@/lib/prosemirror-utils"
import { useE2eSession } from "@/stores/e2e-session-store"
import { sealDraftContent, type SealedDraftFields } from "@/lib/crypto/seal-draft"
import { invalidateDecryption, seedDecryption } from "@/lib/crypto/decrypt-cache"
import { cachedDraftAttachments, cachedDraftBody } from "@/lib/drafts/decryption"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"
import { useDecryptedDraftContent } from "./use-decrypted-draft-content"

export function getDraftMessageKey(
  location: { type: "stream"; streamId: string } | { type: "thread"; anchorId: string }
): string {
  if (location.type === "stream") {
    return draftStreamScope(location.streamId)
  }
  return draftThreadScope(location.anchorId)
}

const DEBOUNCE_MS = import.meta.env.VITE_DRAFT_DEBOUNCE_MS ? Number(import.meta.env.VITE_DRAFT_DEBOUNCE_MS) : 500

function isStaleObservedResolve(workspaceId: string, scope: string, observedResolveSeq: number | undefined): boolean {
  return observedResolveSeq !== undefined && getScopeResolveSeq(workspaceId, scope) > observedResolveSeq
}

async function getLoadedDraftId(workspaceId: string, scope: string): Promise<string | null> {
  const row = await db.composerLoaded.get([workspaceId, scope])
  return row?.draftId ?? null
}

async function scopeHasAttachment(workspaceId: string, scope: string, attachmentId: string): Promise<boolean> {
  const rows = await db.drafts.where("[workspaceId+scope]").equals([workspaceId, scope]).toArray()
  return rows.some((row) =>
    (row.ciphertext ? cachedDraftAttachments(row.id) : (row.attachments ?? [])).some((a) => a.id === attachmentId)
  )
}

export interface DraftFields {
  contentJson: JSONContent
  attachments: DraftAttachment[]
  contextRefs?: DraftContextRef[]
}

function sameDraftPayload(row: CachedDraft, fields: DraftFields): boolean {
  const contentJson = row.ciphertext ? cachedDraftBody(row.id) : row.contentJson
  if (!contentJson) return false
  const attachments = row.ciphertext ? cachedDraftAttachments(row.id) : row.attachments
  return (
    JSON.stringify(contentJson) === JSON.stringify(fields.contentJson) &&
    JSON.stringify(attachments) === JSON.stringify(fields.attachments) &&
    JSON.stringify(row.contextRefs ?? []) === JSON.stringify(fields.contextRefs ?? [])
  )
}

export interface DraftSealContext {
  senderId: string
  streamId: string
}

export async function upsertLoadedDraft(
  workspaceId: string,
  scope: string,
  fields: DraftFields,
  seal?: DraftSealContext,
  opts?: {
    observedResolveSeq?: number
    expectedDraftId?: undefined
    createIfMissing?: boolean
    onPointerClaimed?: (draftId: string) => void
  }
): Promise<CachedDraft>
export async function upsertLoadedDraft(
  workspaceId: string,
  scope: string,
  fields: DraftFields,
  seal?: DraftSealContext,
  opts?: {
    observedResolveSeq?: number
    expectedDraftId?: string | null
    createIfMissing?: boolean
    onPointerClaimed?: (draftId: string) => void
  }
): Promise<CachedDraft | null>
export async function upsertLoadedDraft(
  workspaceId: string,
  scope: string,
  fields: DraftFields,
  seal?: DraftSealContext,
  opts?: {
    observedResolveSeq?: number
    expectedDraftId?: string | null
    createIfMissing?: boolean
    onPointerClaimed?: (draftId: string) => void
  }
): Promise<CachedDraft | null> {
  let row!: CachedDraft
  const expectedId = opts?.expectedDraftId ?? null
  let forceCreate = false
  let unchangedForeignRow: CachedDraft | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    let loadedId = forceCreate ? null : (expectedId ?? (await getLoadedDraftId(workspaceId, scope)))
    let existing = loadedId ? await db.drafts.get(loadedId) : undefined
    if (expectedId && !existing && !forceCreate) {
      const migratedId = resolveMigratedDraftId(expectedId)
      const migratedRow = migratedId === expectedId ? undefined : await db.drafts.get(migratedId)
      if (migratedRow) {
        loadedId = migratedId
        existing = migratedRow
      } else if (!opts?.createIfMissing) {
        return null
      }
    }
    const id = existing?.id ?? generateLocalDraftId()

    let sealedAttachmentRefs: SealedDraftFields["attachmentRefs"] = []
    if (seal) {
      const sealed = await sealDraftContent({
        workspaceId,
        senderId: seal.senderId,
        streamId: seal.streamId,
        draftId: id,
        contentJson: fields.contentJson,
        attachmentIds: fields.attachments.map((a) => a.id),
      })
      row = {
        id,
        workspaceId,
        scope,
        contentJson: EMPTY_DOC,
        attachments: [],
        clientUpdatedAt: Date.now(),
        baseVersion: existing?.baseVersion,
        stashedAt: existing?.stashedAt,
        ciphertext: sealed.ciphertext,
        envelope: sealed.envelope,
        e2eVersion: sealed.e2eVersion,
      }
      sealedAttachmentRefs = sealed.attachmentRefs
    } else {
      const contextRefs = fields.contextRefs && fields.contextRefs.length > 0 ? fields.contextRefs : undefined
      row = {
        id,
        workspaceId,
        scope,
        contentJson: fields.contentJson,
        attachments: fields.attachments,
        contextRefs,
        clientUpdatedAt: Date.now(),
        baseVersion: existing?.baseVersion,
        stashedAt: existing?.stashedAt,
        attachmentIds: existing?.attachmentIds,
      }
    }

    let wrotePointer = false
    const outcome = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
      if (isStaleObservedResolve(workspaceId, scope, opts?.observedResolveSeq)) return "dropped"
      const livePointer = await getLoadedDraftId(workspaceId, scope)
      if (!expectedId && livePointer !== loadedId) return "conflict"
      if (existing) {
        const liveRow = await db.drafts.get(id)
        if (!liveRow) return "conflict"
        if (expectedId) {
          const holders = await db.composerLoaded.where("workspaceId").equals(workspaceId).toArray()
          if (holders.some((p) => p.draftId === id && p.scope !== scope)) {
            if (sameDraftPayload(liveRow, fields)) {
              unchangedForeignRow = liveRow
              return "unchanged-foreign"
            }
            return "foreign"
          }
        }
        row = seal
          ? { ...row, baseVersion: liveRow.baseVersion, stashedAt: liveRow.stashedAt }
          : {
              ...row,
              baseVersion: liveRow.baseVersion,
              stashedAt: liveRow.stashedAt,
              attachmentIds: liveRow.attachmentIds,
            }
        await db.drafts.put(row)
      } else {
        await db.drafts.put(row)
        if (livePointer === null) {
          await db.composerLoaded.put({ scope, workspaceId, draftId: id })
          wrotePointer = true
        }
      }
      await enqueueDraftUpsert(workspaceId, id)
      return "persisted"
    })

    if (outcome === "foreign") {
      forceCreate = true
      continue
    }
    if (outcome === "unchanged-foreign") return unchangedForeignRow!
    if (outcome === "conflict") continue
    if (outcome === "dropped") return row
    if (wrotePointer) {
      opts?.onPointerClaimed?.(row.id)
      upsertLoadedDraftInCache(workspaceId, row, scope)
    } else {
      upsertDraftInCache(workspaceId, row)
    }

    if (seal) {
      invalidateDecryption(id)
      seedDecryption(id, {
        contentMarkdown: serializeToMarkdown(fields.contentJson),
        contentJson: fields.contentJson,
        attachmentRefs: sealedAttachmentRefs,
        sources: [],
      })
    }
    return row
  }
  return row
}

async function removeLoadedDraftLocally(
  workspaceId: string,
  scope: string,
  mirror: (loadedId: string, baseVersion: number | undefined) => Promise<void>,
  expectedDraftId?: string | null,
  fallbackDraftId?: string | null
): Promise<void> {
  let removedId: string | null = null
  const clearedScopes: string[] = []
  await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    let loadedId = await getLoadedDraftId(workspaceId, scope)
    if (expectedDraftId && loadedId !== expectedDraftId) return
    if (!loadedId && fallbackDraftId && (await db.drafts.get(fallbackDraftId))) loadedId = fallbackDraftId
    let version: number | undefined
    if (loadedId) {
      const row = await db.drafts.get(loadedId)
      version = row?.baseVersion
      await db.drafts.delete(loadedId)
      const holders = await db.composerLoaded.where("workspaceId").equals(workspaceId).toArray()
      for (const holder of holders) {
        if (holder.draftId === loadedId && holder.scope !== scope) {
          await db.composerLoaded.delete([workspaceId, holder.scope])
          clearedScopes.push(holder.scope)
        }
      }
    }
    await db.composerLoaded.delete([workspaceId, scope])
    if (loadedId) await mirror(loadedId, version)
    removedId = loadedId
  })
  if (removedId) deleteDraftFromCache(workspaceId, removedId)
  setComposerLoadedInCache(workspaceId, scope, null)
  for (const clearedScope of clearedScopes) {
    clearStagedDraft(workspaceId, clearedScope)
    setComposerLoadedInCache(workspaceId, clearedScope, null)
  }
}

export async function clearLoadedDraft(
  workspaceId: string,
  scope: string,
  expectedDraftId?: string | null
): Promise<void> {
  let targetId: string | null = null
  if (expectedDraftId) {
    targetId = (await db.drafts.get(expectedDraftId)) ? expectedDraftId : resolveMigratedDraftId(expectedDraftId)
    const pointer = await getLoadedDraftId(workspaceId, scope)
    if (pointer !== targetId) {
      await removeDraftRowById(workspaceId, targetId, (id, baseVersion) =>
        syncDraftRemoval(workspaceId, id, baseVersion)
      )
      return
    }
  }
  clearStagedDraft(workspaceId, scope)
  await removeLoadedDraftLocally(
    workspaceId,
    scope,
    (loadedId, baseVersion) => syncDraftRemoval(workspaceId, loadedId, baseVersion),
    targetId
  )
}

async function removeDraftRowById(
  workspaceId: string,
  draftId: string,
  mirror: (draftId: string, baseVersion: number | undefined) => Promise<void>
): Promise<void> {
  const removed = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    const row = await db.drafts.get(draftId)
    if (!row) return false
    const holders = await db.composerLoaded.where("workspaceId").equals(workspaceId).toArray()
    if (holders.some((p) => p.draftId === draftId)) return false
    await db.drafts.delete(draftId)
    await mirror(draftId, row.baseVersion)
    return true
  })
  if (removed) deleteDraftFromCache(workspaceId, draftId)
}

export async function resolveLoadedDraft(
  workspaceId: string,
  scope: string,
  sentDraftId?: string | null,
  onResolved?: (draftId: string) => void
): Promise<void> {
  clearStagedDraft(workspaceId, scope)
  recordScopeResolved(workspaceId, scope)
  await removeLoadedDraftLocally(
    workspaceId,
    scope,
    async (loadedId, baseVersion) => {
      markDraftResolved(loadedId, baseVersion ?? 0)
      onResolved?.(loadedId)
      await syncDraftResolution(workspaceId, loadedId, baseVersion)
    },
    undefined,
    sentDraftId
  )
}

export async function purgeScopeDrafts(workspaceId: string, scope: string): Promise<void> {
  clearStagedDraft(workspaceId, scope)
  recordScopeResolved(workspaceId, scope)
  const rows = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    const found = await db.drafts.where("[workspaceId+scope]").equals([workspaceId, scope]).toArray()
    for (const row of found) await db.drafts.delete(row.id)
    await db.composerLoaded.delete([workspaceId, scope])
    for (const row of found) await syncDraftRemoval(workspaceId, row.id, row.baseVersion)
    return found
  })
  for (const row of rows) deleteDraftFromCache(workspaceId, row.id)
  setComposerLoadedInCache(workspaceId, scope, null)
}

export async function purgePlaintextScopeDrafts(workspaceId: string, scope: string): Promise<void> {
  clearStagedDraft(workspaceId, scope)
  let clearedPointer = false
  const removed = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    const found = await db.drafts.where("[workspaceId+scope]").equals([workspaceId, scope]).toArray()
    const plaintext = found.filter((row) => !row.ciphertext)
    const loaded = await db.composerLoaded.get([workspaceId, scope])
    for (const row of plaintext) await db.drafts.delete(row.id)
    if (loaded && plaintext.some((row) => row.id === loaded.draftId)) {
      await db.composerLoaded.delete([workspaceId, scope])
      clearedPointer = true
    }
    for (const row of plaintext) await syncDraftRemoval(workspaceId, row.id, row.baseVersion)
    return plaintext
  })
  for (const row of removed) deleteDraftFromCache(workspaceId, row.id)
  if (clearedPointer) setComposerLoadedInCache(workspaceId, scope, null)
}

export async function stashLoadedDraft(
  workspaceId: string,
  scope: string,
  opts?: { putAway?: boolean }
): Promise<string | null> {
  const putAway = opts?.putAway ?? true
  await recoverStagedDraft(workspaceId, scope)
  let stashed: CachedDraft | null = null
  const draftId = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    const id = await getLoadedDraftId(workspaceId, scope)
    if (!id) return null
    const row = await db.drafts.get(id)
    if (putAway && row && row.stashedAt == null) {
      stashed = { ...row, stashedAt: Date.now() }
      await db.drafts.put(stashed)
      await enqueueDraftUpsert(workspaceId, id)
    }
    await db.composerLoaded.delete([workspaceId, scope])
    return id
  })
  if (!draftId) return null
  if (stashed) upsertDraftInCache(workspaceId, stashed)
  setComposerLoadedInCache(workspaceId, scope, null)
  return draftId
}

export async function restoreStashedDraftToComposer(
  workspaceId: string,
  scope: string,
  draftId: string
): Promise<boolean> {
  clearStagedDraft(workspaceId, scope)
  let pointedId = draftId
  let unstashed: CachedDraft | null = null
  const detached = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
    if (!(await db.drafts.get(pointedId))) {
      const migrated = resolveMigratedDraftId(pointedId)
      if (migrated === pointedId || !(await db.drafts.get(migrated))) return null
      pointedId = migrated
    }
    const holders = await db.composerLoaded.where("workspaceId").equals(workspaceId).toArray()
    const others = holders.filter((row) => row.draftId === pointedId && row.scope !== scope)
    for (const row of others) await db.composerLoaded.delete([workspaceId, row.scope])
    await db.composerLoaded.put({ scope, workspaceId, draftId: pointedId })
    const row = await db.drafts.get(pointedId)
    if (row && row.stashedAt != null) {
      unstashed = { ...row, stashedAt: null }
      await db.drafts.put(unstashed)
      await enqueueDraftUpsert(workspaceId, pointedId)
    }
    return others.map((row) => row.scope)
  })
  if (detached === null) return false
  if (unstashed) upsertDraftInCache(workspaceId, unstashed)
  for (const detachedScope of detached) {
    clearStagedDraft(workspaceId, detachedScope)
    setComposerLoadedInCache(workspaceId, detachedScope, null)
  }
  setComposerLoadedInCache(workspaceId, scope, pointedId)
  return true
}

export async function rescopeScopeDrafts(
  workspaceId: string,
  fromScope: string,
  toScope: string,
  database: ThreaDatabase = getActiveDb(),
  { moveStaged = true }: { moveStaged?: boolean } = {}
): Promise<void> {
  const accountGeneration = getAccountAssertionGeneration()
  const rows = await database.drafts.where("[workspaceId+scope]").equals([workspaceId, fromScope]).toArray()
  for (const row of rows) {
    await database.transaction("rw", database.drafts, database.composerLoaded, database.pendingOperations, async () => {
      const live = await database.drafts.get(row.id)
      if (!live || live.scope !== fromScope) return
      await migrateLocalDraftScope(workspaceId, fromScope, { ...live, scope: toScope }, database)
      await enqueueDraftUpsert(workspaceId, live.id, { forceNewOp: true }, database)
    })
  }
  if (getActiveDb() !== database || getAccountAssertionGeneration() !== accountGeneration) return
  const staged = readStagedDraft(workspaceId, fromScope)
  if (staged) {
    if (moveStaged) stageDraftContent(workspaceId, toScope, staged.contentJson)
    clearStagedDraft(workspaceId, fromScope)
  }
}

export async function relocateLoadedDraft(
  workspaceId: string,
  fromScope: string,
  toScope: string,
  opts?: { targetHost?: string }
): Promise<CachedDraft | null> {
  let moved: CachedDraft | null = null
  await db.transaction("rw", db.drafts, db.composerLoaded, db.composerTarget, db.pendingOperations, async () => {
    const loadedId = await getLoadedDraftId(workspaceId, fromScope)
    const live = loadedId ? await db.drafts.get(loadedId) : null
    if (live && live.scope === fromScope) {
      moved = { ...live, scope: toScope }
      await migrateLocalDraftScope(workspaceId, fromScope, moved)
      await enqueueDraftUpsert(workspaceId, live.id, { forceNewOp: true })
    }
    if (opts?.targetHost) {
      if (toScope === opts.targetHost) await db.composerTarget.delete([workspaceId, opts.targetHost])
      else await db.composerTarget.put({ host: opts.targetHost, workspaceId, scope: toScope })
    }
  })

  const staged = readStagedDraft(workspaceId, fromScope)
  if (staged) {
    stageDraftContent(workspaceId, toScope, staged.contentJson)
    clearStagedDraft(workspaceId, fromScope)
  }
  return moved
}

export function useDraftMessage(
  workspaceId: string,
  draftKey: string,
  e2eStreamId?: string | null,
  contentDraftIdRef?: { current: string | null }
) {
  const e2eEnabled = !!e2eStreamId
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSaveRef = useRef<{ contentJson: JSONContent; expectedDraftId: string | null } | null>(null)
  const fallbackContentDraftIdRef = useRef<string | null>(null)
  const writeChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const chainWrite = useCallback(<T>(run: () => Promise<T>): Promise<T> => {
    const next = writeChainRef.current.then(run, run)
    writeChainRef.current = next.catch(() => undefined)
    return next
  }, [])
  const contentDraftId = contentDraftIdRef ?? fallbackContentDraftIdRef
  const strictIdentity = contentDraftIdRef !== undefined

  const senderId = useCurrentWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, senderId ?? "")
  const e2eUnlocked =
    e2eEnabled && !!senderId && session.status === "unlocked" && !!session.privateKey && !!session.keyId

  const drafts = useDraftsFromStore(workspaceId)
  const loaded = useComposerLoadedFromStore(workspaceId)
  const loadedId = loaded.find((row) => row.scope === draftKey)?.draftId ?? null
  const resolvedDraft = loadedId ? drafts.find((draft) => draft.id === loadedId) : undefined

  const decryptedContent = useDecryptedDraftContent(workspaceId, resolvedDraft, e2eStreamId)

  const syncEngine = useOptionalSyncEngine()

  const e2eGateRef = useRef({ enabled: e2eEnabled, unlocked: e2eUnlocked, senderId, streamId: e2eStreamId ?? null })
  useEffect(() => {
    e2eGateRef.current = { enabled: e2eEnabled, unlocked: e2eUnlocked, senderId, streamId: e2eStreamId ?? null }
  }, [e2eEnabled, e2eUnlocked, senderId, e2eStreamId])

  useEffect(() => {
    if (!e2eEnabled) return
    void purgePlaintextScopeDrafts(workspaceId, draftKey)
  }, [e2eEnabled, draftKey, workspaceId])

  const saveDraft = useCallback(
    async (
      contentJson: JSONContent,
      attachments?: DraftAttachment[],
      expectedDraftId?: string | null,
      options?: { keepEmpty?: boolean }
    ): Promise<CachedDraft | null> => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      pendingSaveRef.current = null
      const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey)
      return chainWrite(async () => {
        const targetId = expectedDraftId ?? contentDraftId.current
        const advanceIdentity = (next: string | null) => {
          if (contentDraftId.current === targetId) contentDraftId.current = next
        }

        let effectiveTarget = targetId
        let mintedDetachedId = false
        if (strictIdentity && targetId === null && (await getLoadedDraftId(workspaceId, draftKey)) !== null) {
          if (isEmptyContent(contentJson) && (attachments?.length ?? 0) === 0) return null
          effectiveTarget = generateLocalDraftId()
          mintedDetachedId = true
        }
        if (options?.keepEmpty && effectiveTarget === null && (await getLoadedDraftId(workspaceId, draftKey)) === null)
          return null

        const gate = e2eGateRef.current
        if (gate.enabled) {
          if (!gate.unlocked || !gate.senderId || !gate.streamId) return null
          const currentLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
          const finalAttachments = attachments ?? (currentLoadedId ? cachedDraftAttachments(currentLoadedId) : [])
          if (!options?.keepEmpty && isEmptyContent(contentJson) && finalAttachments.length === 0) {
            await clearLoadedDraft(workspaceId, draftKey, effectiveTarget)
            advanceIdentity(null)
            syncEngine?.kickOperationQueue()
            return null
          }
          try {
            const saved = await upsertLoadedDraft(
              workspaceId,
              draftKey,
              { contentJson, attachments: finalAttachments },
              { senderId: gate.senderId, streamId: gate.streamId },
              {
                observedResolveSeq,
                expectedDraftId: effectiveTarget,
                createIfMissing: mintedDetachedId,
                onPointerClaimed: advanceIdentity,
              }
            )
            if (!saved || isStaleObservedResolve(workspaceId, draftKey, observedResolveSeq)) return null
            advanceIdentity(saved.id)
            syncEngine?.kickOperationQueue()
            return saved
          } catch (err) {
            console.error("Failed to seal draft; kept in composer", err)
          }
          return null
        }

        const currentLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
        const currentDraft = currentLoadedId ? await db.drafts.get(currentLoadedId) : undefined
        const finalAttachments = attachments ?? currentDraft?.attachments ?? []
        const finalContextRefs = currentDraft?.contextRefs ?? []

        if (
          !options?.keepEmpty &&
          isEmptyContent(contentJson) &&
          finalAttachments.length === 0 &&
          finalContextRefs.length === 0
        ) {
          await clearLoadedDraft(workspaceId, draftKey, effectiveTarget)
          advanceIdentity(null)
          syncEngine?.kickOperationQueue()
          return null
        }

        const saved = await upsertLoadedDraft(
          workspaceId,
          draftKey,
          { contentJson, attachments: finalAttachments, contextRefs: finalContextRefs },
          undefined,
          {
            observedResolveSeq,
            expectedDraftId: effectiveTarget,
            createIfMissing: mintedDetachedId,
            onPointerClaimed: advanceIdentity,
          }
        )
        if (!saved || isStaleObservedResolve(workspaceId, draftKey, observedResolveSeq)) return null
        advanceIdentity(saved.id)
        syncEngine?.kickOperationQueue()
        return saved
      })
    },
    [draftKey, workspaceId, syncEngine, contentDraftId, chainWrite]
  )

  const saveDraftDebounced = useCallback(
    (contentJson: JSONContent) => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
      }
      if (!e2eEnabled) stageDraftContent(workspaceId, draftKey, contentJson)
      const expectedDraftId = contentDraftId.current
      pendingSaveRef.current = { contentJson, expectedDraftId }
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null
        pendingSaveRef.current = null
        void saveDraft(contentJson, undefined, expectedDraftId)
      }, DEBOUNCE_MS)
    },
    [saveDraft, workspaceId, draftKey, e2eEnabled, contentDraftId]
  )

  const addAttachment = useCallback(
    async (attachment: DraftAttachment) => {
      const armedId = contentDraftId.current
      const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey)
      await chainWrite(async () => {
        const targetId = armedId ?? contentDraftId.current
        const advanceIdentity = (next: string | null) => {
          if (contentDraftId.current === targetId) contentDraftId.current = next
        }
        let effectiveTarget = targetId
        let mintedDetachedId = false
        if (strictIdentity && targetId === null && (await getLoadedDraftId(workspaceId, draftKey)) !== null) {
          if (await scopeHasAttachment(workspaceId, draftKey, attachment.id)) return
          effectiveTarget = generateLocalDraftId()
          mintedDetachedId = true
        }
        if (e2eEnabled) {
          const gate = e2eGateRef.current
          if (!gate.unlocked || !gate.senderId || !gate.streamId) return
          const sealedLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
          const currentSealed = sealedLoadedId ? cachedDraftAttachments(sealedLoadedId) : []
          if (currentSealed.some((a) => a.id === attachment.id)) return
          const body = (sealedLoadedId ? cachedDraftBody(sealedLoadedId) : null) ?? EMPTY_DOC
          try {
            const saved = await upsertLoadedDraft(
              workspaceId,
              draftKey,
              { contentJson: body, attachments: [...currentSealed, attachment] },
              { senderId: gate.senderId, streamId: gate.streamId },
              {
                observedResolveSeq,
                expectedDraftId: effectiveTarget,
                createIfMissing: mintedDetachedId,
                onPointerClaimed: advanceIdentity,
              }
            )
            if (!saved || isStaleObservedResolve(workspaceId, draftKey, observedResolveSeq)) return
            advanceIdentity(saved.id)
            syncEngine?.kickOperationQueue()
          } catch (err) {
            console.error("Failed to seal draft attachment; kept in composer", err)
          }
          return
        }
        const currentLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
        const currentDraft = currentLoadedId ? await db.drafts.get(currentLoadedId) : undefined
        const currentAttachments = currentDraft?.attachments ?? []

        if (currentAttachments.some((a) => a.id === attachment.id)) {
          return
        }

        const saved = await upsertLoadedDraft(
          workspaceId,
          draftKey,
          {
            contentJson: currentDraft?.contentJson ?? EMPTY_DOC,
            attachments: [...currentAttachments, attachment],
            contextRefs: currentDraft?.contextRefs,
          },
          undefined,
          {
            observedResolveSeq,
            expectedDraftId: effectiveTarget,
            createIfMissing: mintedDetachedId,
            onPointerClaimed: advanceIdentity,
          }
        )
        if (!saved || isStaleObservedResolve(workspaceId, draftKey, observedResolveSeq)) return
        advanceIdentity(saved.id)
        syncEngine?.kickOperationQueue()
      })
    },
    [draftKey, workspaceId, e2eEnabled, syncEngine, contentDraftId, chainWrite]
  )

  const removeAttachment = useCallback(
    async (attachmentId: string) => {
      const armedId = contentDraftId.current
      await chainWrite(async () => {
        const targetId = armedId ?? contentDraftId.current
        const advanceIdentity = (next: string | null) => {
          if (contentDraftId.current === targetId) contentDraftId.current = next
        }
        let effectiveTarget = targetId
        let mintedDetachedId = false
        if (strictIdentity && targetId === null && (await getLoadedDraftId(workspaceId, draftKey)) !== null) {
          effectiveTarget = generateLocalDraftId()
          mintedDetachedId = true
        }
        if (e2eEnabled) {
          const gate = e2eGateRef.current
          if (!gate.unlocked || !gate.senderId || !gate.streamId) return
          const sealedLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
          if (!sealedLoadedId) return
          const remaining = cachedDraftAttachments(sealedLoadedId).filter((a) => a.id !== attachmentId)
          const body = cachedDraftBody(sealedLoadedId) ?? EMPTY_DOC
          if (isEmptyContent(body) && remaining.length === 0) {
            await clearLoadedDraft(workspaceId, draftKey, effectiveTarget)
            advanceIdentity(null)
            syncEngine?.kickOperationQueue()
            return
          }
          try {
            const saved = await upsertLoadedDraft(
              workspaceId,
              draftKey,
              { contentJson: body, attachments: remaining },
              { senderId: gate.senderId, streamId: gate.streamId },
              { expectedDraftId: effectiveTarget, createIfMissing: mintedDetachedId }
            )
            if (!saved) return
            advanceIdentity(saved.id)
            syncEngine?.kickOperationQueue()
          } catch (err) {
            console.error("Failed to re-seal draft after attachment removal; kept in composer", err)
          }
          return
        }
        const currentLoadedId = effectiveTarget ?? (await getLoadedDraftId(workspaceId, draftKey))
        const currentDraft = currentLoadedId ? await db.drafts.get(currentLoadedId) : undefined
        if (!currentDraft) return

        const remainingAttachments = (currentDraft.attachments ?? []).filter((a) => a.id !== attachmentId)

        if (isEmptyContent(currentDraft.contentJson) && remainingAttachments.length === 0) {
          await clearLoadedDraft(workspaceId, draftKey, effectiveTarget)
          advanceIdentity(null)
          syncEngine?.kickOperationQueue()
          return
        }

        const saved = await upsertLoadedDraft(
          workspaceId,
          draftKey,
          {
            contentJson: currentDraft.contentJson,
            attachments: remainingAttachments,
            contextRefs: currentDraft.contextRefs,
          },
          undefined,
          { expectedDraftId: effectiveTarget, createIfMissing: mintedDetachedId }
        )
        if (!saved) return
        advanceIdentity(saved.id)
        syncEngine?.kickOperationQueue()
      })
    },
    [draftKey, workspaceId, e2eEnabled, syncEngine, contentDraftId, chainWrite]
  )

  const cancelPendingSave = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    pendingSaveRef.current = null
  }, [])

  const clearDraft = useCallback(async () => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    pendingSaveRef.current = null

    await clearLoadedDraft(workspaceId, draftKey)
    contentDraftId.current = null
    syncEngine?.kickOperationQueue()
  }, [draftKey, workspaceId, syncEngine, contentDraftId])

  const resolveDraft = useCallback(
    async (onResolved?: (draftId: string) => void) => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      pendingSaveRef.current = null

      await resolveLoadedDraft(workspaceId, draftKey, contentDraftId.current, onResolved)
      contentDraftId.current = null
      syncEngine?.kickOperationQueue()
    },
    [draftKey, workspaceId, syncEngine, contentDraftId]
  )

  const saveDraftRef = useRef(saveDraft)
  saveDraftRef.current = saveDraft
  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
      const pending = pendingSaveRef.current
      pendingSaveRef.current = null
      if (!pending) return
      void saveDraftRef.current(pending.contentJson, undefined, pending.expectedDraftId).catch((err) => {
        console.error("Failed to persist the draft tail on teardown", err)
      })
    }
  }, [])

  const contentJson = decryptedContent.contentJson ?? EMPTY_DOC
  const contentDraftScope = contentDraftId.current
    ? (drafts.find((draft) => draft.id === contentDraftId.current)?.scope ?? null)
    : null

  return {
    isLoaded: hasSeededDraftCache(workspaceId) && decryptedContent.status !== "pending",
    isDecrypting: decryptedContent.status === "pending",
    decryptFailed: decryptedContent.status === "failed",
    loadedDraftId: loadedId,
    contentDraftScope,
    contentJson,
    attachments: decryptedContent.attachments,
    contextRefs: (resolvedDraft?.contextRefs ?? []) as DraftContextRef[],
    saveDraft,
    saveDraftDebounced,
    cancelPendingSave,
    addAttachment,
    removeAttachment,
    clearDraft,
    resolveDraft,
  }
}
