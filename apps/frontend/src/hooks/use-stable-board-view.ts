import { useCallback, useMemo, useRef, useState } from "react"
import { matchesBoardLens, type BoardLens, type BoardScopeStreamType } from "@threahq/types"
import { useBoardPosts } from "@/stores/board-store"
import { projectNestedBoardView } from "@/lib/board/nested-board-view"
import {
  buildConversationGraph,
  useStreamStructuralIndex,
  branchParentConversationId,
} from "@/hooks/use-conversation-graph"
import { newestMessageOf, useBoardMessageAuthors, useResolvedBoardRails } from "@/hooks/use-board-card-messages"
import type { BoardPlace } from "@/lib/board/place-storage"
import type { CachedBoardPost } from "@/db"

export type BoardViewPost = CachedBoardPost

export interface BoardLanding {
  id: string
  offsetPx: number
}

export interface PlacedView {
  order: string[]
  activityById: ReadonlyMap<string, number>
  settledById: ReadonlyMap<string, number>
  newestMs: number
  ownNewest: string | null
  unseen: ReadonlySet<string>
  unseenDismissed: boolean
  landing: BoardLanding | null
  restoredAtMs: number
}

export interface CardsInUse {
  ids: ReadonlySet<string>
  first: string | null
}

export interface BoardArrival {
  kind: "new" | "moved" | "gap" | "own"
  post: BoardViewPost
  activityMs: number
}

export const EMPTY_VIEW: PlacedView = {
  order: [],
  activityById: new Map(),
  settledById: new Map(),
  newestMs: 0,
  ownNewest: null,
  unseen: new Set(),
  unseenDismissed: false,
  landing: null,
  restoredAtMs: 0,
}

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

export interface BoardStreamScopes {
  scope: BoardScope | null
  types: BoardTypeScope | null
  excludeStreams: BoardScope | null
  excludeTypes: BoardTypeScope | null
  labels: BoardLabelScope | null
  excludeLabels: BoardLabelScope | null
}

export interface BoardScopes extends BoardStreamScopes {
  lens: BoardLens
  drafts: BoardDraftScope | null
}

export interface BoardViewFilter extends BoardScopes {
  unread: BoardUnreadScope | null
  showArchived: boolean
  archivedRootIds: ReadonlySet<string>
}

export interface BoardExclusionState {
  hidden: Map<string, number>
  muted: Set<string>
  muteActive: boolean
}

const NO_EXCLUSIONS: BoardExclusionState = { hidden: new Map(), muted: new Set(), muteActive: true }

export interface BoardReturn {
  place: BoardPlace | null
  viewerId: string | null
  membersKnown: boolean
}

const NO_RETURN: BoardReturn = { place: null, viewerId: null, membersKnown: true }

export interface BoardSeedState {
  settled: boolean
  newest: { id: string; activityMs: number } | null
}

type PostStream = Pick<CachedBoardPost, "rootStreamId" | "rootStreamType"> & {
  conversation: Pick<CachedBoardPost["conversation"], "streamId">
}

function matchesScope(post: PostStream, scope: BoardScope | null): boolean {
  if (!scope) return true
  return scope.ids.has(post.rootStreamId ?? post.conversation.streamId)
}

function matchesTypeScope(post: PostStream, types: BoardTypeScope | null): boolean {
  if (!types) return true
  if (post.rootStreamType === undefined) return true
  return types.ids.has(post.rootStreamType)
}

function matchesExcludedStreams(post: PostStream, excluded: BoardScope | null): boolean {
  if (!excluded) return true
  return (
    !excluded.ids.has(post.rootStreamId ?? post.conversation.streamId) && !excluded.ids.has(post.conversation.streamId)
  )
}

function matchesExcludedTypes(post: PostStream, excluded: BoardTypeScope | null): boolean {
  if (!excluded) return true
  if (post.rootStreamType === undefined) return true
  return !excluded.ids.has(post.rootStreamType)
}

function onLabeledStream(post: PostStream, scope: BoardLabelScope): boolean {
  return (
    scope.streamIds.has(post.conversation.streamId) ||
    scope.streamIds.has(post.rootStreamId ?? post.conversation.streamId)
  )
}

function matchesLabelScope(post: PostStream, labels: BoardLabelScope | null): boolean {
  if (!labels) return true
  return onLabeledStream(post, labels)
}

function matchesExcludedLabels(post: PostStream, labels: BoardLabelScope | null): boolean {
  if (!labels) return true
  return !onLabeledStream(post, labels)
}

export function matchesStreamScopes(post: PostStream, scopes: BoardStreamScopes): boolean {
  return (
    matchesScope(post, scopes.scope) &&
    matchesTypeScope(post, scopes.types) &&
    matchesExcludedStreams(post, scopes.excludeStreams) &&
    matchesExcludedTypes(post, scopes.excludeTypes) &&
    matchesLabelScope(post, scopes.labels) &&
    matchesExcludedLabels(post, scopes.excludeLabels)
  )
}

function matchesUnread(post: CachedBoardPost, unread: BoardUnreadScope | null): boolean {
  if (!unread) return true
  if (unread.clearedConversationIds?.has(post.conversation.id)) return false
  return unread.streamIds.has(post.rootStreamId ?? post.conversation.streamId)
}

export function matchesDrafts(post: CachedBoardPost, drafts: BoardDraftScope | null): boolean {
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

function snapshot(live: CachedBoardPost[]): PlacedView {
  const activityById = new Map(live.map((post) => [postId(post), postMs(post)]))
  return {
    ...EMPTY_VIEW,
    order: live.map(postId),
    activityById,
    settledById: activityById,
    newestMs: postMs(live[0]),
  }
}

export function restorePlacedView(
  live: CachedBoardPost[],
  place: BoardPlace,
  byViewer: (post: CachedBoardPost) => boolean,
  nowMs: number
): PlacedView {
  const leftById = new Map(place.cards.map((card) => [card.id, card]))
  const kept = live
    .flatMap((post) => {
      const id = postId(post)
      const activityMs = postMs(post)
      const left = leftById.get(id)
      if (activityMs > place.settledMs && !(left && byViewer(post))) return []
      return [{ id, activityMs, placedMs: left?.placedMs ?? activityMs }]
    })
    .sort((a, b) => b.placedMs - a.placedMs)
  if (kept.length === 0) return snapshot(live)

  const placedById = new Map(kept.map(({ id, placedMs }) => [id, placedMs]))
  const [anchor] = place.cards
  const landing = place.cards.find(({ id }) => placedById.has(id)) ?? {
    ...(kept.find(({ placedMs }) => placedMs <= anchor.placedMs) ?? kept[kept.length - 1]),
    offsetPx: anchor.offsetPx,
  }
  return {
    order: kept.map(({ id }) => id),
    activityById: placedById,
    settledById: new Map(kept.map(({ id, activityMs }) => [id, activityMs])),
    newestMs: place.settledMs,
    ownNewest: null,
    unseen: new Set(place.unseen.filter((id) => placedById.has(id))),
    unseenDismissed: place.unseenDismissed,
    landing: { id: landing.id, offsetPx: landing.offsetPx },
    restoredAtMs: nowMs,
  }
}

export function reconcilePlacedView(view: PlacedView, live: CachedBoardPost[]): PlacedView {
  if (view.order.length === 0) return live.length === 0 ? view : snapshot(live)

  const floor = view.activityById.get(view.order[view.order.length - 1]) ?? 0
  const paged = live
    .filter((post) => !view.activityById.has(postId(post)) && postMs(post) < floor)
    .sort((a, b) => postMs(b) - postMs(a))
  if (paged.length === 0) return view

  const pagedMs = paged.map((post) => [postId(post), postMs(post)] as const)
  return {
    ...view,
    order: [...view.order, ...paged.map(postId)],
    activityById: new Map([...view.activityById, ...pagedMs]),
    settledById: new Map([...view.settledById, ...pagedMs]),
  }
}

export function findArrivals(
  view: Pick<PlacedView, "settledById" | "newestMs">,
  live: CachedBoardPost[]
): BoardArrival[] {
  const arrivals: BoardArrival[] = []
  for (const post of live) {
    const activityMs = postMs(post)
    const settledMs = view.settledById.get(postId(post))
    if (settledMs === undefined) {
      arrivals.push({ kind: activityMs > view.newestMs ? "new" : "gap", post, activityMs })
    } else if (activityMs > settledMs) {
      arrivals.push({ kind: "moved", post, activityMs })
    }
  }
  return arrivals
}

export function settleArrivals(view: PlacedView, arrivals: readonly BoardArrival[]): PlacedView {
  const settledById = new Map(view.settledById)
  for (const { post, activityMs } of arrivals) settledById.set(postId(post), activityMs)
  return { ...view, settledById }
}

export function placeArrivals(
  view: PlacedView,
  arrivals: readonly BoardArrival[],
  { above, keeps }: { above: string | null; keeps: (id: string) => boolean }
): PlacedView {
  const moving = new Set(arrivals.map(({ post }) => postId(post)))
  const order = view.order.filter((id) => !moving.has(id) && (id === above || keeps(id)))
  const activityById = new Map(order.map((id) => [id, view.activityById.get(id) ?? 0]))
  const placedMs = (id: string) => activityById.get(id) ?? 0
  for (const { kind, post, activityMs } of [...arrivals].sort((a, b) => a.activityMs - b.activityMs)) {
    const byActivity = order.findIndex((id) => placedMs(id) <= activityMs)
    let index = byActivity < 0 ? order.length : byActivity
    if (kind !== "gap") index = Math.min(index, above === null ? 0 : Math.max(0, order.indexOf(above)))
    const below = order[index]
    activityById.set(postId(post), below === undefined ? activityMs : Math.max(activityMs, placedMs(below)))
    order.splice(index, 0, postId(post))
  }
  const settled = settleArrivals(view, arrivals).settledById
  const counted = arrivals.filter(({ kind }) => kind === "new" || kind === "moved").map(({ post }) => postId(post))
  const own = arrivals.find(({ kind }) => kind === "own")
  return {
    ...view,
    order,
    activityById,
    settledById: new Map(order.map((id) => [id, settled.get(id) ?? placedMs(id)])),
    ownNewest: own ? postId(own.post) : view.ownNewest,
    unseen: new Set([...order.filter((id) => view.unseen.has(id)), ...counted]),
    unseenDismissed: view.unseenDismissed && counted.length === 0,
  }
}

export function markSeen(view: PlacedView, ids: Iterable<string>): PlacedView {
  const unseen = new Set(view.unseen)
  for (const id of ids) unseen.delete(id)
  return unseen.size === view.unseen.size ? view : { ...view, unseen }
}

export interface RemovedSuccessor {
  conversationId: string
  streamId: string
  topicSummary: string | null
}

export interface StableBoardView {
  posts: CachedBoardPost[]
  activityById: ReadonlyMap<string, number>
  arrivals: readonly BoardArrival[]
  settle: (arrivals: readonly BoardArrival[]) => void
  place: (arrivals: readonly BoardArrival[], inUse: CardsInUse) => void
  ownNewest: string | null
  unseen: ReadonlySet<string>
  unseenDismissed: boolean
  settledMs: number
  landing: BoardLanding | null
  restoredAtMs: number
  see: (ids: Iterable<string>) => void
  dismissUnseen: () => void
  isLoading: boolean
  rawIds: ReadonlySet<string>
  removedIds: ReadonlySet<string>
  removedSuccessorById: ReadonlyMap<string, RemovedSuccessor | null>
  draftResolvedIds: ReadonlySet<string>
}

export function useStableBoardView(
  workspaceId: string,
  filter: BoardViewFilter,
  exclusions: BoardExclusionState = NO_EXCLUSIONS,
  seed: BoardSeedState | undefined,
  { place: leftAt, viewerId, membersKnown }: BoardReturn = NO_RETURN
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
                matchesStreamScopes(post, { scope, types, excludeStreams, excludeTypes, labels, excludeLabels }) &&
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
  const retainedRef = useRef<Map<string, CachedBoardPost>>(new Map())
  const liveRef = useRef<CachedBoardPost[]>([])

  const viewKey = `${workspaceId}|${lens}|${scope?.key ?? ""}|${types?.key ?? ""}|${excludeStreams?.key ?? ""}|${excludeTypes?.key ?? ""}|${labels?.key ?? ""}|${excludeLabels?.key ?? ""}|${unread?.key ?? ""}|${drafts?.key ?? ""}|${showArchived ? "arch" : ""}`
  const [shown, setShown] = useState({ viewKey, placed: EMPTY_VIEW })
  const { placed } = shown
  const setPlaced = useCallback(
    (change: (current: PlacedView) => PlacedView) =>
      setShown((current) => {
        const next = change(current.placed)
        return next === current.placed ? current : { ...current, placed: next }
      }),
    []
  )
  let view = placed
  if (shown.viewKey !== viewKey) {
    retainedRef.current = new Map()
    liveRef.current = []
    view = EMPTY_VIEW
  }

  const seedWorkspaceRef = useRef(workspaceId)
  const hasPlacedForWorkspaceRef = useRef(false)
  if (seedWorkspaceRef.current !== workspaceId) {
    seedWorkspaceRef.current = workspaceId
    hasPlacedForWorkspaceRef.current = false
  }

  const seedNewest = seed?.newest ?? null
  const seedLanded =
    seed !== undefined &&
    seed.settled &&
    (seedNewest === null ||
      (rawLive?.some((post) => post.conversation.id === seedNewest.id && postMs(post) >= seedNewest.activityMs) ??
        false))
  const returningTo = view.order.length === 0 ? leftAt : null
  const holdingForSeed = seed !== undefined && !seedLanded && !hasPlacedForWorkspaceRef.current && returningTo === null

  const answers = useMemo(() => {
    if (!returningTo || !live) return []
    const left = new Set(returningTo.cards.map(({ id }) => id))
    return live.filter((post) => left.has(postId(post)) && postMs(post) > returningTo.settledMs).map(newestMessageOf)
  }, [returningTo, live])
  const answerStreamIds = answers.flatMap(({ streamIds }) => streamIds)
  const authors = useBoardMessageAuthors(workspaceId, answers)
  const rails = useResolvedBoardRails(workspaceId, answerStreamIds)
  const holdingForAuthors = !answerStreamIds.every((id) => rails.has(id))

  const holding = !membersKnown || holdingForSeed || holdingForAuthors
  if (live && !holding) {
    liveRef.current = live
    for (const post of live) retainedRef.current.set(postId(post), post)
    view =
      returningTo && live.length > 0
        ? restorePlacedView(
            live,
            returningTo,
            (post) => viewerId !== null && authors.get(newestMessageOf(post).messageId) === viewerId,
            Date.now()
          )
        : reconcilePlacedView(view, live)
    if (view !== EMPTY_VIEW) hasPlacedForWorkspaceRef.current = true
  }
  if (view !== placed || shown.viewKey !== viewKey) setShown({ viewKey, placed: view })

  const { order, settledById, newestMs } = placed
  const arrivals = useMemo(
    () => (live && order.length > 0 ? findArrivals({ settledById, newestMs }, live) : []),
    [order, settledById, newestMs, live]
  )
  const settle = useCallback(
    (handled: readonly BoardArrival[]) => setPlaced((current) => settleArrivals(current, handled)),
    [setPlaced]
  )
  const place = useCallback(
    (ready: readonly BoardArrival[], { ids, first }: CardsInUse) => {
      const kept = new Set([...liveRef.current.map(postId), ...ids])
      setPlaced((current) => placeArrivals(current, ready, { above: first, keeps: (id) => kept.has(id) }))
    },
    [setPlaced]
  )
  const see = useCallback((ids: Iterable<string>) => setPlaced((current) => markSeen(current, ids)), [setPlaced])
  const dismissUnseen = useCallback(() => setPlaced((current) => ({ ...current, unseenDismissed: true })), [setPlaced])

  const settledMs = useMemo(() => Math.max(newestMs, ...settledById.values()), [newestMs, settledById])

  const rawIds = useMemo<ReadonlySet<string>>(() => new Set(rawLive?.map(postId)), [rawLive])
  const { posts, removedIds, removedSuccessorById, draftResolvedIds } = useMemo(() => {
    const liveById = new Map((live ?? []).map((post) => [postId(post), post]))
    const out: CachedBoardPost[] = []
    const removed = new Set<string>()
    const gone = new Set<string>()
    const draftResolved = new Set<string>()
    for (const id of order) {
      const post = liveById.get(id) ?? retainedRef.current.get(id)
      if (!post) continue
      if (isExcluded(post)) continue
      if (!matchesUnread(post, unread)) continue
      if (!matchesDrafts(post, drafts)) {
        draftResolved.add(id)
        removed.add(id)
      }
      if (rawLive && !rawIds.has(id)) {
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
  }, [order, live, rawLive, rawIds, unread, drafts, isExcluded])

  return {
    posts,
    activityById: placed.activityById,
    arrivals,
    settle,
    place,
    ownNewest: placed.ownNewest,
    unseen: placed.unseen,
    unseenDismissed: placed.unseenDismissed,
    settledMs,
    landing: placed.landing,
    restoredAtMs: placed.restoredAtMs,
    see,
    dismissUnseen,
    isLoading: live === undefined || holding,
    rawIds,
    removedIds,
    removedSuccessorById,
    draftResolvedIds,
  }
}
