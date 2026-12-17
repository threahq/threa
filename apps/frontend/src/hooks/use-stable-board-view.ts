import { useCallback, useMemo, useRef, useState } from "react"
import { matchesBoardLens, type BoardLens, type BoardScopeStreamType } from "@threahq/types"
import { useBoardPosts } from "@/stores/board-store"
import { projectNestedBoardView } from "@/lib/board/nested-board-view"
import {
  buildConversationGraph,
  useStreamStructuralIndex,
  branchParentConversationId,
} from "@/hooks/use-conversation-graph"
import type { CachedBoardPost } from "@/db"

export type BoardViewPost = CachedBoardPost

export interface CommittedView {
  order: string[]
  activityById: Map<string, number>
}

const EMPTY_VIEW: CommittedView = { order: [], activityById: new Map() }

export interface BoardScope {
  key: string
  ids: ReadonlySet<string>
}

export interface BoardTypeScope {
  key: string
  ids: ReadonlySet<BoardScopeStreamType>
}

export interface BoardLabelScope {
  key: string
  streamIds: ReadonlySet<string>
}

export interface BoardUnreadScope {
  key: string
  streamIds: ReadonlySet<string>
  clearedConversationIds?: ReadonlySet<string>
}

export interface BoardDraftScope {
  key: string
  conversationIds: ReadonlySet<string>
  subtopicMessageIds: ReadonlySet<string>
}

export interface BoardViewFilter {
  lens: BoardLens
  scope: BoardScope | null
  types: BoardTypeScope | null
  excludeStreams: BoardScope | null
  excludeTypes: BoardTypeScope | null
  labels: BoardLabelScope | null
  excludeLabels: BoardLabelScope | null
  unread: BoardUnreadScope | null
  drafts: BoardDraftScope | null
  showArchived: boolean
  archivedRootIds: ReadonlySet<string>
}

export interface BoardExclusionState {
  hidden: Map<string, number>
  muted: Set<string>
  muteActive: boolean
}

const NO_EXCLUSIONS: BoardExclusionState = { hidden: new Map(), muted: new Set(), muteActive: true }

export interface BoardSeedState {
  settled: boolean
  newest: { id: string; activityMs: number } | null
}

function matchesScope(post: CachedBoardPost, scope: BoardScope | null): boolean {
  if (!scope) return true
  return scope.ids.has(post.rootStreamId ?? post.conversation.streamId)
}

function matchesTypeScope(post: CachedBoardPost, types: BoardTypeScope | null): boolean {
  if (!types) return true
  if (post.rootStreamType === undefined) return true
  return types.ids.has(post.rootStreamType)
}

function matchesExcludedStreams(post: CachedBoardPost, excluded: BoardScope | null): boolean {
  if (!excluded) return true
  return (
    !excluded.ids.has(post.rootStreamId ?? post.conversation.streamId) && !excluded.ids.has(post.conversation.streamId)
  )
}

function matchesExcludedTypes(post: CachedBoardPost, excluded: BoardTypeScope | null): boolean {
  if (!excluded) return true
  if (post.rootStreamType === undefined) return true
  return !excluded.ids.has(post.rootStreamType)
}

function onLabeledStream(post: CachedBoardPost, scope: BoardLabelScope): boolean {
  return (
    scope.streamIds.has(post.conversation.streamId) ||
    scope.streamIds.has(post.rootStreamId ?? post.conversation.streamId)
  )
}

function matchesLabelScope(post: CachedBoardPost, labels: BoardLabelScope | null): boolean {
  if (!labels) return true
  return onLabeledStream(post, labels)
}

function matchesExcludedLabels(post: CachedBoardPost, labels: BoardLabelScope | null): boolean {
  if (!labels) return true
  return !onLabeledStream(post, labels)
}

function matchesUnread(post: CachedBoardPost, unread: BoardUnreadScope | null): boolean {
  if (!unread) return true
  if (unread.clearedConversationIds?.has(post.conversation.id)) return false
  return unread.streamIds.has(post.rootStreamId ?? post.conversation.streamId)
}

function matchesDrafts(post: CachedBoardPost, drafts: BoardDraftScope | null): boolean {
  if (!drafts) return true
  if (drafts.conversationIds.has(post.conversation.id)) return true
  return post.conversation.messageIds?.some((id) => drafts.subtopicMessageIds.has(id)) ?? false
}

function postId(post: CachedBoardPost): string {
  return post.conversation.id
}

function postMs(post: CachedBoardPost): number {
  const ms = Date.parse(post.conversation.lastActivityAt)
  return Number.isNaN(ms) ? 0 : ms
}

function snapshot(live: CachedBoardPost[]): CommittedView {
  return {
    order: live.map(postId),
    activityById: new Map(live.map((post) => [postId(post), postMs(post)])),
  }
}

function sameIds(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function reconcileStableView(
  committed: CommittedView,
  live: CachedBoardPost[]
): { committed: CommittedView; buffered: string[] } {
  if (committed.order.length === 0) {
    return live.length === 0 ? { committed, buffered: [] } : { committed: snapshot(live), buffered: [] }
  }

  const committedSet = new Set(committed.order)
  let floor = Infinity
  for (const ms of committed.activityById.values()) if (ms < floor) floor = ms

  const paged: CachedBoardPost[] = []
  const revealed: CachedBoardPost[] = []
  const buffered: string[] = []
  for (const post of live) {
    const id = postId(post)
    if (committedSet.has(id)) continue
    if (post._status === "pending") revealed.push(post)
    else if (postMs(post) < floor) paged.push(post)
    else buffered.push(id)
  }

  if (paged.length === 0 && revealed.length === 0) return { committed, buffered }

  revealed.sort((a, b) => postMs(b) - postMs(a))
  paged.sort((a, b) => postMs(b) - postMs(a))
  const activityById = new Map(committed.activityById)
  for (const post of [...revealed, ...paged]) activityById.set(postId(post), postMs(post))
  return {
    committed: {
      order: [...revealed.map(postId), ...committed.order, ...paged.map(postId)],
      activityById,
    },
    buffered,
  }
}

export interface RemovedSuccessor {
  conversationId: string
  streamId: string
  topicSummary: string | null
}

export interface StableBoardView {
  posts: CachedBoardPost[]
  activityById: Map<string, number>
  newCount: number
  newIds: readonly string[]
  commit: () => void
  isLoading: boolean
  hasRawPosts: boolean
  removedIds: ReadonlySet<string>
  removedSuccessorById: ReadonlyMap<string, RemovedSuccessor | null>
  draftResolvedIds: ReadonlySet<string>
}

export function useStableBoardView(
  workspaceId: string,
  filter: BoardViewFilter,
  exclusions: BoardExclusionState = NO_EXCLUSIONS,
  seed: BoardSeedState | undefined
): StableBoardView {
  const {
    lens,
    scope,
    types,
    excludeStreams,
    excludeTypes,
    labels,
    excludeLabels,
    unread,
    drafts,
    showArchived,
    archivedRootIds,
  } = filter
  const { hidden, muted, muteActive } = exclusions
  const rawLive = useBoardPosts(workspaceId)

  const isExcluded = useCallback(
    (post: CachedBoardPost): boolean => {
      const hiddenAt = hidden.get(post.conversation.id)
      if (hiddenAt !== undefined && postMs(post) <= hiddenAt) return true
      if (muteActive && muted.has(post.rootStreamId ?? post.conversation.streamId)) return true
      if (!showArchived) {
        if (post.rootArchived === true) return true
        if (archivedRootIds.has(post.rootStreamId ?? post.conversation.streamId)) return true
      }
      return false
    },
    [hidden, muted, muteActive, showArchived, archivedRootIds]
  )

  const graph = useMemo(() => (rawLive ? buildConversationGraph(rawLive) : null), [rawLive])
  const index = useStreamStructuralIndex(workspaceId)
  const live = useMemo(
    () =>
      rawLive === undefined || graph === null
        ? undefined
        : projectNestedBoardView(
            rawLive.filter(
              (post) =>
                matchesBoardLens(post, lens) &&
                matchesScope(post, scope) &&
                matchesTypeScope(post, types) &&
                matchesExcludedStreams(post, excludeStreams) &&
                matchesExcludedTypes(post, excludeTypes) &&
                matchesLabelScope(post, labels) &&
                matchesExcludedLabels(post, excludeLabels) &&
                matchesUnread(post, unread) &&
                matchesDrafts(post, drafts) &&
                !isExcluded(post)
            ),
            (conversationId) => branchParentConversationId(conversationId, index, graph)
          ),
    [
      rawLive,
      lens,
      scope,
      types,
      excludeStreams,
      excludeTypes,
      labels,
      excludeLabels,
      unread,
      drafts,
      isExcluded,
      graph,
      index,
    ]
  )
  const [committed, setCommitted] = useState<CommittedView>(EMPTY_VIEW)
  const [buffered, setBuffered] = useState<string[]>([])
  const retainedRef = useRef<Map<string, CachedBoardPost>>(new Map())
  const liveRef = useRef<CachedBoardPost[]>([])

  const viewKey = `${workspaceId}|${lens}|${scope?.key ?? ""}|${types?.key ?? ""}|${excludeStreams?.key ?? ""}|${excludeTypes?.key ?? ""}|${labels?.key ?? ""}|${excludeLabels?.key ?? ""}|${unread?.key ?? ""}|${drafts?.key ?? ""}|${showArchived ? "arch" : ""}`
  const viewKeyRef = useRef(viewKey)
  let committedInput = committed
  let bufferedInput = buffered
  if (viewKeyRef.current !== viewKey) {
    viewKeyRef.current = viewKey
    retainedRef.current = new Map()
    liveRef.current = []
    committedInput = EMPTY_VIEW
    bufferedInput = []
    if (committed !== EMPTY_VIEW) setCommitted(EMPTY_VIEW)
    if (buffered.length > 0) setBuffered([])
  }

  const seedWorkspaceRef = useRef(workspaceId)
  const hasCommittedForWorkspaceRef = useRef(false)
  if (seedWorkspaceRef.current !== workspaceId) {
    seedWorkspaceRef.current = workspaceId
    hasCommittedForWorkspaceRef.current = false
  }

  const seedNewest = seed?.newest ?? null
  const seedLanded =
    seed !== undefined &&
    seed.settled &&
    (seedNewest === null ||
      (rawLive?.some((post) => post.conversation.id === seedNewest.id && postMs(post) >= seedNewest.activityMs) ??
        false))
  const holdingForSeed = seed !== undefined && !seedLanded && !hasCommittedForWorkspaceRef.current
  if (live && !holdingForSeed) {
    liveRef.current = live
    for (const post of live) retainedRef.current.set(postId(post), post)
    const next = reconcileStableView(committedInput, live)
    if (next.committed !== committedInput) {
      hasCommittedForWorkspaceRef.current = true
      setCommitted(next.committed)
    }
    if (!sameIds(bufferedInput, next.buffered)) setBuffered(next.buffered)
  }

  const commit = useCallback(() => {
    const snap = snapshot(liveRef.current)
    hasCommittedForWorkspaceRef.current = true
    setCommitted(snap)
    setBuffered([])
    const keep = new Set(snap.order)
    for (const id of [...retainedRef.current.keys()]) if (!keep.has(id)) retainedRef.current.delete(id)
  }, [])

  const { posts, removedIds, removedSuccessorById, draftResolvedIds } = useMemo(() => {
    const liveById = new Map((live ?? []).map((post) => [postId(post), post]))
    const rawIds = rawLive ? new Set(rawLive.map(postId)) : null
    const out: CachedBoardPost[] = []
    const removed = new Set<string>()
    const gone = new Set<string>()
    const draftResolved = new Set<string>()
    for (const id of committed.order) {
      const post = liveById.get(id) ?? retainedRef.current.get(id)
      if (!post) continue
      if (isExcluded(post)) continue
      if (!matchesUnread(post, unread)) continue
      if (!matchesDrafts(post, drafts)) {
        draftResolved.add(id)
        removed.add(id)
      }
      if (rawIds !== null && !rawIds.has(id)) {
        gone.add(id)
        removed.add(id)
      }
      out.push(post)
    }
    const successorById = new Map<string, RemovedSuccessor | null>()
    if (gone.size > 0 && rawLive) {
      const removedPosts = out.filter((post) => gone.has(postId(post)))
      for (const post of removedPosts) {
        const openingId = post.openingMessage?.id ?? null
        const successor = openingId
          ? (rawLive.find((row) => row.conversation.messageIds?.includes(openingId)) ?? null)
          : null
        successorById.set(
          postId(post),
          successor
            ? {
                conversationId: successor.conversation.id,
                streamId: successor.conversation.streamId,
                topicSummary: successor.conversation.topicSummary ?? null,
              }
            : null
        )
      }
    }
    return {
      posts: out,
      removedIds: removed as ReadonlySet<string>,
      removedSuccessorById: successorById as ReadonlyMap<string, RemovedSuccessor | null>,
      draftResolvedIds: draftResolved as ReadonlySet<string>,
    }
  }, [committed, live, rawLive, unread, drafts, isExcluded])

  return {
    posts,
    activityById: committed.activityById,
    newCount: buffered.length,
    newIds: buffered,
    commit,
    isLoading: live === undefined || holdingForSeed,
    hasRawPosts: (rawLive?.length ?? 0) > 0,
    removedIds,
    removedSuccessorById,
    draftResolvedIds,
  }
}
