import { useCallback, useEffect, useRef } from "react"
import { useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { useLiveQuery } from "dexie-react-hooks"
import type { JSONContent } from "@threahq/types"
import { db } from "@/db"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import {
  RESTORE_REFUSAL_MESSAGE,
  type DraftRestoreRefusal,
  type DraftRestoreResult,
} from "@/lib/drafts/restore-refusal"
import { enqueueDraftUpsert, migrateLocalDraftScope } from "@/sync/draft-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { restoreStashedDraftToComposer, stashLoadedDraft } from "./use-draft-message"
import { setComposerTarget } from "./use-composer-target"
import {
  useStashedDrafts,
  type CachedDraft,
  type StashedDraftOrigin,
  type StashedDraftSource,
} from "./use-stashed-drafts"
import type { DraftComposerState } from "./use-draft-composer"

export type DraftRestorePlan =
  | { action: "same-scope" }
  | { action: "adopt"; targetHost: string; targetScope: string }
  | { action: "move"; fromScope: string; toScope: string }
  | { action: "navigate"; conversationId: string }

export function planDraftRestore(input: {
  hostScope: string
  targetHost: string | null
  draftScope: string
  draftSource: StashedDraftSource | null
}): DraftRestorePlan {
  const { hostScope, targetHost, draftScope, draftSource } = input
  if (draftScope === hostScope) return { action: "same-scope" }
  if (draftSource?.kind === "branch") return { action: "navigate", conversationId: draftSource.conversationId }
  const adoptableSource = draftSource?.kind === "conversation"
  if (targetHost && (adoptableSource || draftScope === targetHost)) {
    return { action: "adopt", targetHost, targetScope: draftScope }
  }
  return { action: "move", fromScope: draftScope, toScope: hostScope }
}

export interface StashComposerHost {
  targetHost: string
  disarmTarget: () => Promise<void>
}

function refuse(reason: DraftRestoreRefusal, message: string): DraftRestoreResult {
  console.error(`[stash] ${message}`)
  return { ok: false, reason }
}

export interface UseStashComposerResult {
  drafts: CachedDraft[]
  originByDraftId: Map<string, StashedDraftOrigin>
  setPileOpen: (open: boolean) => void
  handleStashDraft: () => Promise<void>
  handleStashBeforeReplace: (contentJson: JSONContent) => Promise<boolean>
  handleRestoreStashed: (id: string) => Promise<DraftRestoreResult>
  handleDeleteStashed: (id: string) => Promise<void>
}

export function useStashParamDraftRow(
  workspaceId: string
): { draftId: string; scope: string; isLoadedForScope: boolean } | null {
  const [searchParams] = useSearchParams()
  const draftId = searchParams.get("stash")
  const found = useLiveQuery(async () => {
    if (!draftId) return undefined
    const draft = await db.drafts.get(draftId)
    if (!draft) return undefined
    const pointer = await db.composerLoaded.get([draft.workspaceId, draft.scope])
    return { draft, isLoadedForScope: pointer?.draftId === draftId }
  }, [draftId])
  if (!draftId || !found || found.draft.workspaceId !== workspaceId) return null
  return { draftId, scope: found.draft.scope, isLoadedForScope: found.isLoadedForScope }
}

export function useStashComposer(
  composer: DraftComposerState,
  workspaceId: string,
  scope: string | undefined,
  host?: StashComposerHost
): UseStashComposerResult {
  const stashedDrafts = useStashedDrafts(workspaceId, scope)
  const stashParamRow = useStashParamDraftRow(workspaceId)
  const syncEngine = useOptionalSyncEngine()
  const targetHost = host?.targetHost ?? null
  const disarmTarget = host?.disarmTarget ?? null

  const stashCurrentDraft = useCallback(
    async (contentJson?: JSONContent): Promise<boolean> => {
      if (!scope) return false
      const persisted = await composer.flushDraftWithResult(contentJson ? { contentJson } : undefined)
      if (!persisted) return false
      const stashedId = await stashLoadedDraft(workspaceId, scope)
      if (!stashedId) return false
      syncEngine?.kickOperationQueue()
      composer.markNeedsRehydrate()
      return true
    },
    [composer, workspaceId, scope, syncEngine]
  )

  const handleStashDraft = useCallback(async () => {
    const hasContent = !isEmptyContent(composer.content)
    const hasAttachments = composer.uploadedIds.length > 0
    if (!hasContent && !hasAttachments) return
    await stashCurrentDraft()
  }, [composer.content, composer.uploadedIds.length, stashCurrentDraft])

  const handleStashBeforeReplace = useCallback(
    (contentJson: JSONContent) => stashCurrentDraft(contentJson),
    [stashCurrentDraft]
  )

  const { canHostForeignDraft, describeScope } = stashedDrafts

  const restoreDraftHere = useCallback(
    async (id: string): Promise<DraftRestoreResult> => {
      if (!scope) return refuse("host-ineligible", `refusing restore of ${id}: host has no scope yet`)
      const row = await db.drafts.get(id)
      if (!row || row.workspaceId !== workspaceId) {
        return refuse("missing", `refusing restore of missing draft ${id}`)
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const live = attempt === 0 ? row : await db.drafts.get(id)
        if (!live || live.workspaceId !== workspaceId) {
          return refuse("missing", `refusing restore of missing draft ${id}`)
        }
        const plan = planDraftRestore({
          hostScope: scope,
          targetHost,
          draftScope: live.scope,
          draftSource: describeScope(live.scope),
        })
        if (plan.action === "navigate") {
          throw new Error(`[stash] navigate row ${id} reached restoreDraftHere — route via origin.openHref`)
        }
        if (plan.action !== "same-scope" && !canHostForeignDraft()) {
          return refuse("host-ineligible", `refusing restore of ${id} into ${scope}: host is not eligible`)
        }

        if (attempt === 0) {
          try {
            await composer.flushDraft()
          } catch (err) {
            console.error("Failed to flush current content before restoring", err)
          }
        }

        if (plan.action === "adopt") {
          if (!(await restoreStashedDraftToComposer(workspaceId, plan.targetScope, id))) {
            return refuse("missing", `draft ${id} vanished (or re-keyed away) before its adopt could land`)
          }
          syncEngine?.kickOperationQueue()
          if (plan.targetScope === plan.targetHost) {
            if (!disarmTarget) throw new Error(`[stash] host ${plan.targetHost} can retarget but has no disarm`)
            await disarmTarget()
          } else await setComposerTarget(workspaceId, plan.targetHost, plan.targetScope)
          composer.markNeedsRehydrate()
          return { ok: true }
        }

        if (plan.action === "move") {
          const moved = await db.transaction("rw", db.drafts, db.composerLoaded, db.pendingOperations, async () => {
            const inTxn = await db.drafts.get(id)
            if (!inTxn) return "missing"
            if (inTxn.scope === plan.toScope) return "done"
            if (inTxn.scope !== plan.fromScope) return "replan"
            await migrateLocalDraftScope(workspaceId, plan.fromScope, { ...inTxn, scope: plan.toScope })
            await enqueueDraftUpsert(workspaceId, id, { forceNewOp: true })
            return "done"
          })
          if (moved === "missing") {
            return refuse("missing", `draft ${id} vanished before its move could run`)
          }
          if (moved === "replan") continue
          syncEngine?.kickOperationQueue()
        }

        if (!(await restoreStashedDraftToComposer(workspaceId, scope, id))) {
          return refuse("missing", `draft ${id} vanished (or re-keyed away) before its restore could land`)
        }
        syncEngine?.kickOperationQueue()
        composer.markNeedsRehydrate()
        return { ok: true }
      }
      return refuse("raced", `draft ${id} kept moving while being restored`)
    },
    [composer, workspaceId, scope, targetHost, disarmTarget, canHostForeignDraft, describeScope, syncEngine]
  )

  const [searchParams, setSearchParams] = useSearchParams()
  const pendingStashRestoreRef = useRef<string | null>(null)
  useEffect(() => {
    const stashId = searchParams.get("stash")
    if (!stashId || !scope || !composer.isLoaded) return
    if (!composer.isStashClaimant) return
    if (!stashParamRow || stashParamRow.draftId !== stashId || stashParamRow.scope !== scope) return
    if (stashParamRow.isLoadedForScope) return
    if (pendingStashRestoreRef.current === stashId) return

    pendingStashRestoreRef.current = stashId

    restoreDraftHere(stashId).then(
      (result) => {
        if (!result.ok) {
          toast.error(RESTORE_REFUSAL_MESSAGE[result.reason])
          return
        }
        const nextParams = new URLSearchParams(searchParams)
        nextParams.delete("stash")
        setSearchParams(nextParams, { replace: true })
      },
      (err) => {
        console.error("Failed to auto-restore stashed draft from URL", err)
      }
    )
  }, [
    searchParams,
    setSearchParams,
    scope,
    composer.isLoaded,
    composer.isStashClaimant,
    stashParamRow,
    restoreDraftHere,
  ])

  return {
    drafts: stashedDrafts.drafts,
    originByDraftId: stashedDrafts.originByDraftId,
    setPileOpen: stashedDrafts.setPileOpen,
    handleStashDraft,
    handleStashBeforeReplace,
    handleRestoreStashed: restoreDraftHere,
    handleDeleteStashed: stashedDrafts.deleteStashedDraft,
  }
}
