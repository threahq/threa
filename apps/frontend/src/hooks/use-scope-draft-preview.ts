import { useCallback, useSyncExternalStore } from "react"
import { liveQuery, type Subscription } from "dexie"
import { type CachedDraft } from "@/db"
import { createDbScopedRegistry } from "@/lib/db-scoped-registry"
import { collapsedComposerPreview } from "@/lib/drafts/collapsed-composer-preview"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import { parseBoardDraftKey, BOARD_DRAFT_SCOPE_PREFIX } from "@/lib/board/draft-keys"

export interface ScopeDraftPreview {
  draftId: string
  preview: string
  attachmentCount: number
  isCheckedOut: boolean
}

export interface SubtopicDraftEntry extends ScopeDraftPreview {
  scope: string
  streamId: string
  messageId: string
}

function hasPayload(draft: CachedDraft): boolean {
  return draft.ciphertext != null || !isEmptyContent(draft.contentJson) || (draft.attachments?.length ?? 0) > 0
}

function toPreview(best: CachedDraft, loadedDraftId: string | null): ScopeDraftPreview {
  return {
    draftId: best.id,
    preview: collapsedComposerPreview(best.contentJson),
    attachmentCount: best.attachments?.length ?? 0,
    isCheckedOut: best.id === loadedDraftId,
  }
}

function bestRow(rows: CachedDraft[], loadedDraftId: string | null): CachedDraft | null {
  const withPayload = rows.filter(hasPayload)
  const checkedOut = withPayload.find((row) => row.id === loadedDraftId)
  if (checkedOut) return checkedOut
  const advertisable = withPayload.filter((row) => row.stashedAt == null)
  if (advertisable.length === 0) return null
  return advertisable.reduce((a, b) => (b.clientUpdatedAt > a.clientUpdatedAt ? b : a))
}

const THREAD_DRAFT_SCOPE_PREFIX = "thread:"
const STREAM_DRAFT_SCOPE_PREFIX = "stream:"

interface BoardDraftsSnapshot {
  previewByScope: Map<string, ScopeDraftPreview>
  subtopicByMessageId: Map<string, SubtopicDraftEntry>
  checkedOutScopes: Set<string>
  payloadScopes: Set<string>
  threadDraftByAnchorId: Map<string, ScopeDraftPreview>
  threadDraftByStreamId: Map<string, ScopeDraftPreview>
}

const EMPTY_SNAPSHOT: BoardDraftsSnapshot = {
  previewByScope: new Map(),
  subtopicByMessageId: new Map(),
  checkedOutScopes: new Set(),
  payloadScopes: new Set(),
  threadDraftByAnchorId: new Map(),
  threadDraftByStreamId: new Map(),
}

interface BoardDraftsEntry {
  snapshot: BoardDraftsSnapshot
  resolved: boolean
  listeners: Set<() => void>
  subscription: Subscription
  refCount: number
}

function buildSnapshot(rows: CachedDraft[], loadedByScope: Map<string, string | null>): BoardDraftsSnapshot {
  const byScope = new Map<string, CachedDraft[]>()
  for (const row of rows) {
    const list = byScope.get(row.scope)
    if (list) list.push(row)
    else byScope.set(row.scope, [row])
  }
  const previewByScope = new Map<string, ScopeDraftPreview>()
  const subtopicByMessageId = new Map<string, SubtopicDraftEntry>()
  const checkedOutScopes = new Set<string>()
  const payloadScopes = new Set<string>()
  const threadDraftByAnchorId = new Map<string, ScopeDraftPreview>()
  const threadDraftByStreamId = new Map<string, ScopeDraftPreview>()
  for (const [scope, scopeRows] of byScope) {
    const loadedDraftId = loadedByScope.get(scope) ?? null
    const best = bestRow(scopeRows, loadedDraftId)
    if (!scope.startsWith(BOARD_DRAFT_SCOPE_PREFIX)) {
      if (best && scope.startsWith(THREAD_DRAFT_SCOPE_PREFIX)) {
        threadDraftByAnchorId.set(scope.slice(THREAD_DRAFT_SCOPE_PREFIX.length), toPreview(best, loadedDraftId))
      } else if (best && scope.startsWith(STREAM_DRAFT_SCOPE_PREFIX)) {
        threadDraftByStreamId.set(scope.slice(STREAM_DRAFT_SCOPE_PREFIX.length), toPreview(best, loadedDraftId))
      }
      continue
    }
    if (loadedDraftId !== null && scopeRows.some((row) => row.id === loadedDraftId)) checkedOutScopes.add(scope)
    if (scopeRows.some(hasPayload)) payloadScopes.add(scope)
    if (best) previewByScope.set(scope, toPreview(best, loadedDraftId))
    const parsed = parseBoardDraftKey(scope)
    if (parsed?.kind === "subtopic") {
      const withPayload = scopeRows.filter(hasPayload)
      const member =
        withPayload.find((row) => row.id === loadedDraftId) ??
        (withPayload.length > 0 ? withPayload.reduce((a, b) => (b.clientUpdatedAt > a.clientUpdatedAt ? b : a)) : null)
      if (member) {
        subtopicByMessageId.set(parsed.messageId, {
          ...toPreview(member, loadedDraftId),
          scope,
          streamId: parsed.streamId,
          messageId: parsed.messageId,
        })
      }
    }
  }
  return {
    previewByScope,
    subtopicByMessageId,
    checkedOutScopes,
    payloadScopes,
    threadDraftByAnchorId,
    threadDraftByStreamId,
  }
}

const boardDraftsRegistry = createDbScopedRegistry<BoardDraftsEntry>()

function subscribeBoardDrafts(workspaceId: string, listener: () => void): () => void {
  const { database, entry, isNew } = boardDraftsRegistry.acquire(workspaceId, () => ({
    snapshot: EMPTY_SNAPSHOT,
    resolved: false,
    listeners: new Set<() => void>(),
    refCount: 0,
    subscription: { unsubscribe() {} } as Subscription,
  }))
  if (isNew) {
    entry.subscription = liveQuery(async () => {
      const [rows, pointers] = await Promise.all([
        database.drafts.where("workspaceId").equals(workspaceId).toArray(),
        database.composerLoaded.where("workspaceId").equals(workspaceId).toArray(),
      ])
      return { rows, pointers }
    }).subscribe(({ rows, pointers }) => {
      if (!boardDraftsRegistry.holds(database, workspaceId, entry)) return
      const loadedByScope = new Map(pointers.map((p) => [p.scope, p.draftId]))
      entry.snapshot = buildSnapshot(rows, loadedByScope)
      entry.resolved = true
      for (const notify of entry.listeners) notify()
    })
  }
  entry.listeners.add(listener)
  entry.refCount += 1
  let released = false
  return () => {
    if (released) return
    released = true
    entry.listeners.delete(listener)
    entry.refCount -= 1
    if (entry.refCount <= 0) {
      entry.subscription.unsubscribe()
      boardDraftsRegistry.remove(database, workspaceId, entry)
    }
  }
}

function useBoardDraftsSubscription(workspaceId: string) {
  return useCallback((onChange: () => void) => subscribeBoardDrafts(workspaceId, onChange), [workspaceId])
}

export function useScopeDraftPreview(workspaceId: string, scope: string): ScopeDraftPreview | null {
  if (!scope.startsWith(BOARD_DRAFT_SCOPE_PREFIX)) {
    throw new Error(`useScopeDraftPreview only serves board draft scopes (board:*); got "${scope}"`)
  }
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(
    () => boardDraftsRegistry.peek(workspaceId)?.snapshot.previewByScope.get(scope) ?? null,
    [workspaceId, scope]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useThreadDraft(
  workspaceId: string,
  anchorId: string,
  threadId?: string | null
): ScopeDraftPreview | null {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(() => {
    const snapshot = boardDraftsRegistry.peek(workspaceId)?.snapshot
    if (!snapshot) return null
    const byStream = threadId ? snapshot.threadDraftByStreamId.get(threadId) : undefined
    return byStream ?? snapshot.threadDraftByAnchorId.get(anchorId) ?? null
  }, [workspaceId, anchorId, threadId])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBoardScopeDraftIndex(workspaceId: string): Map<string, ScopeDraftPreview> {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(
    () => boardDraftsRegistry.peek(workspaceId)?.snapshot.previewByScope ?? EMPTY_SNAPSHOT.previewByScope,
    [workspaceId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBoardSubtopicDraftIndex(workspaceId: string): Map<string, SubtopicDraftEntry> {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(
    () => boardDraftsRegistry.peek(workspaceId)?.snapshot.subtopicByMessageId ?? EMPTY_SNAPSHOT.subtopicByMessageId,
    [workspaceId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBoardCheckedOutDraftScopes(workspaceId: string): ReadonlySet<string> {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(
    () => boardDraftsRegistry.peek(workspaceId)?.snapshot.checkedOutScopes ?? EMPTY_SNAPSHOT.checkedOutScopes,
    [workspaceId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBoardDraftPayloadScopes(workspaceId: string): ReadonlySet<string> {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(
    () => boardDraftsRegistry.peek(workspaceId)?.snapshot.payloadScopes ?? EMPTY_SNAPSHOT.payloadScopes,
    [workspaceId]
  )
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function useBoardDraftsReady(workspaceId: string): boolean {
  const subscribe = useBoardDraftsSubscription(workspaceId)
  const getSnapshot = useCallback(() => boardDraftsRegistry.peek(workspaceId)?.resolved ?? false, [workspaceId])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function __clearBoardDraftsRegistry(): void {
  for (const entry of boardDraftsRegistry.all()) entry.subscription.unsubscribe()
  boardDraftsRegistry.clear()
}
