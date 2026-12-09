import { useCallback, useMemo, useRef, useState } from "react"
import { collectSealedStreamIds } from "@/lib/streams"
import { shareById, useShared } from "@/lib/structural-sharing"
import { type CachedDraft, type CachedStream } from "@/db"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import { isDraftInHostPile, resolveDraftHomeStream, type DraftPileContext } from "@/lib/drafts/home-stream"
import { useComposerLoadedFromStore, useDraftsFromStore } from "@/stores/draft-store"
import { conversationPanelHref } from "@/lib/board/panel-href"
import { useMountedComposerScopes } from "./use-draft-composer"
import { useWorkspaceStreamsRaw } from "@/stores/workspace-store"
import { deleteDraftById } from "@/sync/draft-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { draftHasPayload, isStreamArchived } from "./use-all-drafts"
import { draftScopesSignature, useBoardDraftContext, useThreadAnchorContext } from "./use-board-draft-context"

export type { CachedDraft }

export type StashedDraftSource =
  | { kind: "stream"; streamId: string }
  | { kind: "conversation"; conversationId: string }
  | { kind: "branch"; conversationId: string }
  | { kind: "thread"; anchorId: string; streamId: string | null }
  | { kind: "subtopic"; streamId: string; messageId: string }

export type StashedDraftOrigin = StashedDraftSource & {
  tier: "own" | "borrowed"
  checkedOutElsewhere: boolean
  openHref: string | null
  openConversationId: string | null
  openCarriesDraft: boolean
  title: string | null
  anchorStreamId: string | null
}

export interface UseStashedDraftsResult {
  drafts: CachedDraft[]
  originByDraftId: Map<string, StashedDraftOrigin>
  canHostForeignDraft: () => boolean
  describeScope: (scope: string) => StashedDraftSource | null
  deleteStashedDraft: (id: string) => Promise<void>
  setPileOpen: (open: boolean) => void
}

function draftSource(
  scope: string,
  streamByAnchorId: ReadonlyMap<string, { streamId: string }>
): StashedDraftSource | null {
  if (scope.startsWith("stream:")) {
    const streamId = scope.slice("stream:".length)
    return streamId ? { kind: "stream", streamId } : null
  }
  if (scope.startsWith("thread:")) {
    const anchorId = scope.slice("thread:".length)
    if (!anchorId) return null
    return { kind: "thread", anchorId, streamId: streamByAnchorId.get(anchorId)?.streamId ?? null }
  }
  const board = parseBoardDraftKey(scope)
  if (!board) return null
  if (board.kind === "reply") return { kind: "conversation", conversationId: board.conversationId }
  if (board.kind === "branch-reply") return { kind: "branch", conversationId: board.conversationId }
  return { kind: "subtopic", streamId: board.streamId, messageId: board.messageId }
}

function isStreamEncrypted(streamId: string, streamMap: Map<string, CachedStream>): boolean {
  const stream = streamMap.get(streamId)
  if (!stream) return true
  if (stream.e2eEnabled) return true
  const root = stream.rootStreamId ? streamMap.get(stream.rootStreamId) : null
  return root?.e2eEnabled === true
}

function isHostHomeEligible(
  scope: string,
  pileContext: DraftPileContext,
  streamMap: Map<string, CachedStream>,
  archivedStreamIds: ReadonlySet<string>
): boolean {
  const home = resolveDraftHomeStream(scope, pileContext)
  if (!home) return false
  return !isStreamEncrypted(home, streamMap) && !isStreamArchived(home, archivedStreamIds)
}

export function useStashedDrafts(workspaceId: string, scope: string | undefined): UseStashedDraftsResult {
  const allDrafts = useDraftsFromStore(workspaceId)
  const loaded = useComposerLoadedFromStore(workspaceId)
  const cachedStreams = useWorkspaceStreamsRaw(workspaceId)

  const loadedId = scope ? (loaded.find((row) => row.scope === scope)?.draftId ?? null) : null
  const mountedScopes = useMountedComposerScopes(workspaceId)
  const pointerScopeByDraftId = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of loaded) if (row.draftId) map.set(row.draftId, row.scope)
    return map
  }, [loaded])

  const streamMap = useMemo(() => {
    const map = new Map<string, CachedStream>()
    for (const stream of cachedStreams ?? []) map.set(stream.id, stream)
    return map
  }, [cachedStreams])

  const archivedStreamIds = useMemo(() => collectSealedStreamIds(cachedStreams ?? []), [cachedStreams])

  const candidates = useMemo(() => allDrafts.filter(draftHasPayload), [allDrafts])

  const pileScopes = useMemo(() => {
    const scopes = candidates.map((draft) => draft.scope)
    return scope ? [...scopes, scope] : scopes
  }, [candidates, scope])

  const boardContextSignature = useMemo(
    () => draftScopesSignature(pileScopes.filter((candidate) => parseBoardDraftKey(candidate) !== null)),
    [pileScopes]
  )

  const anchorIdsSignature = useMemo(() => {
    const anchorIds: string[] = []
    for (const candidate of pileScopes) {
      if (candidate.startsWith("thread:")) {
        anchorIds.push(candidate.slice("thread:".length))
        continue
      }
      if (candidate.startsWith("stream:")) {
        const row = streamMap.get(candidate.slice("stream:".length))
        const anchorId = row?.parentAnchorId ?? row?.parentMessageId
        if (anchorId) anchorIds.push(anchorId)
        continue
      }
      const board = parseBoardDraftKey(candidate)
      if (board?.kind === "subtopic") anchorIds.push(board.messageId)
    }
    return draftScopesSignature(anchorIds.filter(Boolean))
  }, [pileScopes, streamMap])

  const { boardPostMap, hostPostByMessageId, parentPostByBranchConversationId } = useBoardDraftContext(
    workspaceId,
    boardContextSignature
  )
  const { streamByAnchorId, conversationIdByAnchorId } = useThreadAnchorContext(workspaceId, anchorIdsSignature)

  const conversationIdByMessageId = useMemo(() => {
    const map = new Map<string, string>(conversationIdByAnchorId)
    for (const [messageId, post] of hostPostByMessageId) map.set(messageId, post.id)
    for (const post of boardPostMap.values()) {
      for (const messageId of post.conversation.messageIds ?? []) map.set(messageId, post.id)
    }
    return map
  }, [conversationIdByAnchorId, hostPostByMessageId, boardPostMap])

  const parentConversationIdByBranchId = useMemo(() => {
    const map = new Map<string, string>()
    for (const [branchId, post] of parentPostByBranchConversationId) map.set(branchId, post.id)
    return map
  }, [parentPostByBranchConversationId])

  const pileContext = useMemo<DraftPileContext>(
    () => ({
      streamById: streamMap,
      boardPostByConversationId: boardPostMap,
      threadAnchorStreamById: streamByAnchorId,
      conversationIdByMessageId,
      parentConversationIdByBranchId,
    }),
    [streamMap, boardPostMap, streamByAnchorId, conversationIdByMessageId, parentConversationIdByBranchId]
  )

  const scopeExact = useMemo(() => {
    if (!workspaceId || !scope) return []
    return allDrafts
      .filter((draft) => draft.scope === scope && draft.id !== loadedId)
      .sort((a, b) => b.clientUpdatedAt - a.clientUpdatedAt)
  }, [allDrafts, workspaceId, scope, loadedId])

  const comparePile = useCallback(
    (a: CachedDraft, b: CachedDraft) => {
      const tier = (draft: CachedDraft) => (draft.scope === scope ? 0 : 1)
      return tier(a) - tier(b) || b.clientUpdatedAt - a.clientUpdatedAt
    },
    [scope]
  )

  const livePile = useMemo(() => {
    if (!workspaceId || !scope) return []
    if (!isHostHomeEligible(scope, pileContext, streamMap, archivedStreamIds)) return scopeExact

    const borrowed = candidates
      .filter(
        (draft) => draft.scope !== scope && draft.id !== loadedId && isDraftInHostPile(scope, draft.scope, pileContext)
      )
      .sort((a, b) => b.clientUpdatedAt - a.clientUpdatedAt)
    return [...scopeExact, ...borrowed]
  }, [workspaceId, scope, pileContext, scopeExact, candidates, loadedId, streamMap, archivedStreamIds])

  const [pileOpen, setPileOpen] = useState(false)
  const latchedIdsRef = useRef<string[] | null>(null)
  const draftsById = useMemo(() => {
    const map = new Map<string, CachedDraft>()
    for (const draft of allDrafts) map.set(draft.id, draft)
    return map
  }, [allDrafts])

  const pile = useMemo(() => {
    if (!pileOpen) {
      latchedIdsRef.current = null
      return livePile
    }
    if (!latchedIdsRef.current) latchedIdsRef.current = livePile.map((draft) => draft.id)
    const rows = new Map<string, CachedDraft>()
    for (const id of latchedIdsRef.current) {
      const row = draftsById.get(id)
      if (!row || row.id === loadedId) continue
      if (row.scope !== scope && !draftHasPayload(row)) continue
      rows.set(id, row)
    }
    for (const row of livePile) rows.set(row.id, row)
    return [...rows.values()].sort(comparePile)
  }, [pileOpen, livePile, draftsById, loadedId, comparePile, scope])
  const drafts = useShared(pile, shareById)

  const originByDraftId = useMemo(() => {
    const topicSummary = (source: StashedDraftSource): string | null => {
      if (source.kind === "conversation" || source.kind === "branch") {
        return boardPostMap.get(source.conversationId)?.conversation.topicSummary ?? null
      }
      if (source.kind === "subtopic") {
        return hostPostByMessageId.get(source.messageId)?.conversation.topicSummary ?? null
      }
      return null
    }
    const anchorStream = (source: StashedDraftSource): string | null => {
      if (source.kind === "conversation" || source.kind === "branch") {
        return boardPostMap.get(source.conversationId)?.conversation.streamId ?? null
      }
      if (source.kind === "subtopic") return source.streamId
      if (source.kind === "thread") return source.streamId
      if (source.kind === "stream") return source.streamId
      return null
    }
    const map = new Map<string, StashedDraftOrigin>()
    for (const draft of drafts) {
      const source = draftSource(draft.scope, streamByAnchorId)
      if (!source) continue
      const pointerScope = pointerScopeByDraftId.get(draft.id)
      const navigateTarget = ((): { href: string; conversationId: string; carriesDraft: boolean } | null => {
        if (draft.scope === scope) return null
        if (source.kind === "branch") {
          const parent = parentPostByBranchConversationId.get(source.conversationId)
          if (parent) {
            return {
              href: conversationPanelHref(workspaceId, parent.id, parent.conversation.streamId, draft.id),
              conversationId: parent.id,
              carriesDraft: true,
            }
          }
          return {
            href: conversationPanelHref(workspaceId, source.conversationId, anchorStream(source)),
            conversationId: source.conversationId,
            carriesDraft: false,
          }
        }
        if (source.kind === "conversation" && mountedScopes.has(draft.scope)) {
          const stashId = pointerScope === draft.scope ? undefined : draft.id
          return {
            href: conversationPanelHref(workspaceId, source.conversationId, anchorStream(source), stashId),
            conversationId: source.conversationId,
            carriesDraft: true,
          }
        }
        return null
      })()
      map.set(draft.id, {
        ...source,
        tier: draft.scope === scope ? "own" : "borrowed",
        checkedOutElsewhere: pointerScope !== undefined && pointerScope !== scope,
        openHref: navigateTarget?.href ?? null,
        openConversationId: navigateTarget?.conversationId ?? null,
        openCarriesDraft: navigateTarget?.carriesDraft ?? false,
        title: topicSummary(source),
        anchorStreamId: anchorStream(source),
      })
    }
    return map
  }, [
    drafts,
    scope,
    workspaceId,
    streamByAnchorId,
    boardPostMap,
    hostPostByMessageId,
    pointerScopeByDraftId,
    parentPostByBranchConversationId,
    mountedScopes,
  ])

  const canHostForeignDraft = useCallback(
    () => !!workspaceId && !!scope && isHostHomeEligible(scope, pileContext, streamMap, archivedStreamIds),
    [workspaceId, scope, pileContext, streamMap, archivedStreamIds]
  )

  const describeScope = useCallback((candidate: string) => draftSource(candidate, streamByAnchorId), [streamByAnchorId])

  const syncEngine = useOptionalSyncEngine()

  const deleteStashedDraft = useCallback(
    async (id: string) => {
      await deleteDraftById(workspaceId, id)
      syncEngine?.kickOperationQueue()
    },
    [workspaceId, syncEngine]
  )

  return {
    drafts,
    originByDraftId,
    canHostForeignDraft,
    describeScope,
    deleteStashedDraft,
    setPileOpen,
  }
}
