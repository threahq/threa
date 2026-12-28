import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react"
import type { VirtualizerHandle } from "virtua"
import { CircleAlert, BoardIcon } from "@/components/icons"
import { Link, type To } from "react-router-dom"
import { Button, buttonVariants } from "@/components/ui/button"
import { useRevealReady } from "@/contexts"
import { resolveStreamName } from "@/lib/streams"
import { formatISODate, localStartOfDayMs } from "@/lib/dates"
import {
  useWorkspaceStreams,
  useWorkspaceUsers,
  useWorkspaceDmPeers,
  useWorkspaceLabelAssignments,
  useWorkspaceUnreadState,
} from "@/stores/workspace-store"
import { useStableBoardView, type BoardViewFilter, type BoardViewPost } from "@/hooks/use-stable-board-view"
import { selectLabeledStreamIds } from "@/hooks/use-labels"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useBoardStreamSubscriptions } from "@/hooks/use-board-stream-subscriptions"
import { useWorkspaceConversations, useBoardExclusions } from "@/hooks/use-conversations"
import { useBoardHiddenConversations, useBoardMutedStreamIds } from "@/stores/board-exclusions-store"
import { useBoardArrivals } from "@/hooks/use-board-arrivals"
import { useBoardPaging } from "@/hooks/use-board-paging"
import { useKeepBoardPlace } from "@/hooks/use-board-place"
import { useBoardPostsReady } from "@/hooks/use-board-posts-ready"
import { useBoardRevealLatch } from "@/hooks/use-board-reveal-latch"
import { closeRevealWindows } from "@/hooks/board-reveal-windows"
import {
  useBoardCheckedOutDraftScopes,
  useBoardDraftsReady,
  useBoardDraftPayloadScopes,
  useBoardSubtopicDraftIndex,
} from "@/hooks/use-scope-draft-preview"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import { SKELETON_DELAY_MS, useCoordinatedPhase } from "@/contexts/coordinated-loading-context"
import { FloatingComposerAnchorProvider, FLOATING_COMPOSER_HEIGHT_VAR } from "@/components/composer"
import { STREAM_COMPOSER_HEIGHT_VAR, readVirtualViewport, scrollByScreen } from "@/hooks/use-timeline-scroll"
import type { FeedStripRow } from "@/components/timeline/conversation-overlay/strip-model"
import type { FeedStripSource } from "@/components/timeline/conversation-overlay/conversation-strip"
import { BoardCard, BoardCardSkeleton } from "@/components/board/board-card"
import {
  BoardFeedList,
  BUFFER_SIZE_PX,
  readActivityAhead,
  readBoardPlace,
  readCardsOnScreen,
  type FeedRowPlace,
} from "@/components/board/board-feed-list"
import { BoardNewAbove } from "@/components/board/board-new-above"
import { prefersReducedMotion } from "@/components/panes/pane-glide"
import { FeedRowHoldContext, FeedRowKeyContext, useFeedRowHolds } from "@/components/board/feed-row-hold"
import { BoardRemovedCard } from "@/components/board/board-removed-card"
import { BoardUnreadLatchContext, createBoardUnreadLatchStorage } from "@/stores/board-unread-latch-store"
import {
  boardViewKey,
  isBoardFiltered,
  narrowsBoardFeed,
  type BoardFeedSelection,
  type BoardFeedSurface,
} from "@/lib/board/filter-state"
import { loadBoardPlace, type BoardPlace } from "@/lib/board/place-storage"
import { BOARD_UNREAD_ON, BOARD_DRAFTS_ON } from "@/components/board/board-filter-params"
import { cn } from "@/lib/utils"
import type { BoardLens, ConversationWithStaleness } from "@threahq/types"
import type { JumpResult } from "@/components/timeline/conversation-overlay/jump"

const EMPTY_CLEARED_UNREAD: ReadonlySet<string> = new Set()

const REVEAL_PREWARM_CARDS = 12
const LANDING_PREWARM_ABOVE = 2

const SEED_COMMIT_TIMEOUT_MS = SKELETON_DELAY_MS * 2

const LENS_EMPTY_COPY: Record<BoardLens, { title: string; body: string }> = {
  all: {
    title: "Nothing on the board yet",
    body: "As your conversations build up, the topics worth returning to surface here, newest activity first.",
  },
  mine: {
    title: "Nothing here for you yet",
    body: "Conversations you start, join, or get mentioned in surface here — the slice of the board that's yours.",
  },
}

const SCOPED_EMPTY_COPY = {
  title: "Nothing here right now",
  body: "No conversations match the current filters.",
}

const STREAM_EMPTY_COPY = {
  title: "No conversations yet",
  body: "Conversations in this stream show up here as cards.",
}

function recencyBucket(activityMs: number, nowMs: number): string {
  const daysAgo = Math.round(
    (localStartOfDayMs(new Date(nowMs)) - localStartOfDayMs(new Date(activityMs))) / 86_400_000
  )
  if (daysAgo <= 0) return "Today"
  if (daysAgo === 1) return "Yesterday"
  if (daysAgo <= 6) return "Earlier this week"
  if (daysAgo <= 30) return "This month"
  return "Older"
}

interface BoardSection {
  label: string
  posts: BoardViewPost[]
}

function groupByRecency(
  posts: BoardViewPost[],
  activityById: ReadonlyMap<string, number>,
  nowMs: number
): BoardSection[] {
  const sections: BoardSection[] = []
  for (const post of posts) {
    const ms = activityById.get(post.conversation.id) ?? Date.parse(post.conversation.lastActivityAt)
    const label = recencyBucket(ms, nowMs)
    const last = sections[sections.length - 1]
    if (last?.label === label) last.posts.push(post)
    else sections.push({ label, posts: [post] })
  }
  return sections
}

type FeedRow =
  | { kind: "header"; key: string; label: string }
  | { kind: "card"; key: string; post: BoardViewPost }
  | { kind: "older"; key: string }

function useCanonicalIds<T extends string>(ids: readonly T[]): { key: string; ids: T[] } {
  const key = [...ids].sort().join(",")
  const stable = useMemo(() => (key ? (key.split(",") as T[]) : []), [key])
  return { key, ids: stable }
}

export interface BoardFeedHandle {
  scrollToTop: () => void
  revealCard: (conversationId: string) => Promise<JumpResult>
  cancelReveal: () => void
}

const REVEAL_MAX_PAGES = 20
const REVEAL_SETTLE_MS = 10_000

interface CardReveal {
  conversationId: string
  pagesRequested: number
  resolve: (result: JumpResult) => void
}

interface BoardFeedProps {
  workspaceId: string
  selection: BoardFeedSelection
  clearFiltersTo?: To
  surface?: BoardFeedSurface
  ref?: Ref<BoardFeedHandle>
  observeCard?: (element: HTMLElement, conversationId: string) => () => void
  renderStrip?: (strip: FeedStripSource) => ReactNode
  children?: ReactNode
}

export function BoardFeed({
  workspaceId,
  selection,
  clearFiltersTo,
  surface = "page",
  ref,
  observeCard,
  renderStrip,
  children,
}: BoardFeedProps) {
  const { lens, showArchived, unreadOnly, draftsOnly } = selection
  const { key: scopeKey, ids: scopeStreamIds } = useCanonicalIds(selection.scopeStreamIds)
  const { key: excludeScopeKey, ids: excludeStreamIds } = useCanonicalIds(selection.excludeStreamIds)
  const { key: typeKey, ids: scopeStreamTypes } = useCanonicalIds(selection.scopeStreamTypes)
  const { key: excludeTypeKey, ids: excludeStreamTypes } = useCanonicalIds(selection.excludeStreamTypes)
  const { key: labelKey, ids: scopeLabelIds } = useCanonicalIds(selection.scopeLabelIds)
  const { key: excludeLabelKey, ids: excludeLabelIds } = useCanonicalIds(selection.excludeLabelIds)
  const unreadState = useWorkspaceUnreadState(workspaceId)
  const mutedStreamIds = useBoardMutedStreamIds(workspaceId)
  const liveUnreadStreamIds = useMemo(() => {
    if (!unreadOnly || !unreadState) return null
    const ids = new Set<string>()
    for (const [streamId, count] of Object.entries(unreadState.unreadCounts)) {
      if (count > 0 && !mutedStreamIds.has(streamId)) ids.add(streamId)
    }
    return ids
  }, [unreadOnly, unreadState, mutedStreamIds])
  const unreadFloorRef = useRef<Set<string>>(new Set())
  const unreadFloorSnapshotRef = useRef<ReadonlySet<string> | null>(null)
  const [clearedUnreadIds, setClearedUnreadIds] = useState<ReadonlySet<string>>(EMPTY_CLEARED_UNREAD)
  const unreadViewRef = useRef(unreadOnly)
  if (unreadViewRef.current !== unreadOnly) {
    unreadViewRef.current = unreadOnly
    unreadFloorRef.current = new Set()
    unreadFloorSnapshotRef.current = null
    if (clearedUnreadIds.size > 0) setClearedUnreadIds(EMPTY_CLEARED_UNREAD)
  }
  const unreadStreamIds = useMemo(() => {
    if (liveUnreadStreamIds === null) return null
    const floor = unreadFloorRef.current
    let grew = false
    for (const id of liveUnreadStreamIds) {
      if (!floor.has(id)) {
        floor.add(id)
        grew = true
      }
    }
    if (grew || unreadFloorSnapshotRef.current === null) unreadFloorSnapshotRef.current = new Set(floor)
    return unreadFloorSnapshotRef.current
  }, [liveUnreadStreamIds])
  const clearUnreadCard = useCallback((conversationId: string) => {
    setClearedUnreadIds((prev) => new Set(prev).add(conversationId))
  }, [])

  const labelAssignments = useWorkspaceLabelAssignments(workspaceId)
  const labelStreamIds = useMemo(
    () => selectLabeledStreamIds(labelAssignments, scopeLabelIds),
    [labelAssignments, scopeLabelIds]
  )
  const excludeLabelStreamIds = useMemo(
    () => selectLabeledStreamIds(labelAssignments, excludeLabelIds),
    [labelAssignments, excludeLabelIds]
  )

  const streams = useWorkspaceStreams(workspaceId)
  const archivedRootSignature = useMemo(() => {
    const ids: string[] = []
    for (const stream of streams) if (stream.archivedAt) ids.push(stream.id)
    return ids.sort().join(",")
  }, [streams])
  const archivedRootIds = useMemo(
    () => new Set<string>(archivedRootSignature ? archivedRootSignature.split(",") : []),
    [archivedRootSignature]
  )

  const subtopicDraftIndex = useBoardSubtopicDraftIndex(workspaceId)
  const checkedOutDraftScopes = useBoardCheckedOutDraftScopes(workspaceId)
  const payloadDraftScopes = useBoardDraftPayloadScopes(workspaceId)
  const draftConversationSignature = useMemo(() => {
    const ids = new Set<string>()
    for (const scope of [...payloadDraftScopes, ...checkedOutDraftScopes]) {
      const parsed = parseBoardDraftKey(scope)
      if (parsed && (parsed.kind === "reply" || parsed.kind === "branch-reply")) ids.add(parsed.conversationId)
    }
    return [...ids].sort().join(",")
  }, [payloadDraftScopes, checkedOutDraftScopes])
  const draftConversationIds = useMemo(
    () => new Set<string>(draftConversationSignature ? draftConversationSignature.split(",") : []),
    [draftConversationSignature]
  )
  const subtopicMessageSignature = useMemo(() => {
    const ids = new Set<string>(subtopicDraftIndex.keys())
    for (const scope of [...payloadDraftScopes, ...checkedOutDraftScopes]) {
      const parsed = parseBoardDraftKey(scope)
      if (parsed?.kind === "subtopic") ids.add(parsed.messageId)
    }
    return [...ids].sort().join(",")
  }, [subtopicDraftIndex, payloadDraftScopes, checkedOutDraftScopes])
  const subtopicDraftMessageIds = useMemo(
    () => new Set<string>(subtopicMessageSignature ? subtopicMessageSignature.split(",") : []),
    [subtopicMessageSignature]
  )

  const filter = useMemo<BoardViewFilter>(
    () => ({
      lens,
      scope: scopeStreamIds.length > 0 ? { key: scopeKey, ids: new Set(scopeStreamIds) } : null,
      types: scopeStreamTypes.length > 0 ? { key: typeKey, ids: new Set(scopeStreamTypes) } : null,
      excludeStreams: excludeStreamIds.length > 0 ? { key: excludeScopeKey, ids: new Set(excludeStreamIds) } : null,
      excludeTypes: excludeStreamTypes.length > 0 ? { key: excludeTypeKey, ids: new Set(excludeStreamTypes) } : null,
      labels: labelStreamIds ? { key: labelKey, streamIds: labelStreamIds } : null,
      excludeLabels: excludeLabelStreamIds ? { key: excludeLabelKey, streamIds: excludeLabelStreamIds } : null,
      unread: unreadStreamIds
        ? { key: BOARD_UNREAD_ON, streamIds: unreadStreamIds, clearedConversationIds: clearedUnreadIds }
        : null,
      drafts: draftsOnly
        ? {
            key: BOARD_DRAFTS_ON,
            conversationIds: draftConversationIds,
            subtopicMessageIds: subtopicDraftMessageIds,
          }
        : null,
      showArchived,
      archivedRootIds,
    }),
    [
      lens,
      scopeKey,
      scopeStreamIds,
      typeKey,
      scopeStreamTypes,
      excludeScopeKey,
      excludeStreamIds,
      excludeTypeKey,
      excludeStreamTypes,
      labelKey,
      labelStreamIds,
      excludeLabelKey,
      excludeLabelStreamIds,
      unreadStreamIds,
      clearedUnreadIds,
      draftsOnly,
      draftConversationIds,
      subtopicDraftMessageIds,
      showArchived,
      archivedRootIds,
    ]
  )

  const conversations = useWorkspaceConversations(workspaceId, {
    lens,
    streams: scopeStreamIds,
    types: scopeStreamTypes,
    excludeStreams: excludeStreamIds,
    excludeTypes: excludeStreamTypes,
    labels: scopeLabelIds,
    excludeLabels: excludeLabelIds,
    showArchived,
    limit: 50,
  })
  const {
    data,
    isLoading,
    isError,
    isFetchedAfterMount,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = conversations

  useBoardExclusions(workspaceId)
  const hidden = useBoardHiddenConversations(workspaceId)
  const muted = useBoardMutedStreamIds(workspaceId)
  const exclusions = useMemo(
    () => ({ hidden, muted, muteActive: scopeStreamIds.length === 0 }),
    [hidden, muted, scopeStreamIds.length]
  )
  const [seedTimedOut, setSeedTimedOut] = useState(false)
  const seedWorkspaceRef = useRef(workspaceId)
  const [unreadLatchStorage] = useState(createBoardUnreadLatchStorage)
  let timedOut = seedTimedOut
  if (seedWorkspaceRef.current !== workspaceId) {
    seedWorkspaceRef.current = workspaceId
    unreadLatchStorage.clear()
    timedOut = false
    if (seedTimedOut) setSeedTimedOut(false)
  }
  useEffect(() => {
    const timer = setTimeout(() => setSeedTimedOut(true), SEED_COMMIT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [workspaceId])
  const newestSeedPost = isFetchedAfterMount ? data?.pages[0]?.posts[0] : undefined
  const newestSeedId = newestSeedPost?.conversation.id ?? null
  const newestSeedActivityMs = newestSeedPost ? Date.parse(newestSeedPost.conversation.lastActivityAt) : null
  const seedSettled = !isLoading || timedOut
  const seed = useMemo(
    () => ({
      settled: seedSettled,
      newest:
        timedOut || newestSeedId === null || newestSeedActivityMs === null
          ? null
          : { id: newestSeedId, activityMs: newestSeedActivityMs },
    }),
    [seedSettled, timedOut, newestSeedId, newestSeedActivityMs]
  )
  const viewKey = boardViewKey(surface, selection)
  const leftAt = useMemo(() => loadBoardPlace(workspaceId, viewKey), [workspaceId, viewKey])
  const viewerId = useWorkspaceUserId(workspaceId)
  const draftsReady = useBoardDraftsReady(workspaceId)
  const membersKnown = (!unreadOnly || unreadStreamIds !== null) && (!draftsOnly || draftsReady)
  const {
    posts,
    activityById,
    arrivals,
    settle,
    place,
    ownNewest,
    unseen,
    unseenDismissed,
    settledMs,
    landing,
    restoredAtMs,
    see,
    dismissUnseen,
    isLoading: viewLoading,
    rawIds,
    removedIds,
    removedSuccessorById,
    draftResolvedIds,
  } = useStableBoardView(workspaceId, filter, exclusions, seed, { place: leftAt, viewerId, membersKnown })
  const seedPending =
    isFetchedAfterMount &&
    rawIds.size === 0 &&
    (data?.pages.some((page) => page.posts.length > 0) ?? false) &&
    posts.length === 0
  const waitingPosts = useMemo(() => arrivals.map((arrival) => arrival.post), [arrivals])
  useBoardStreamSubscriptions(useMemo(() => [...posts, ...waitingPosts], [posts, waitingPosts]))
  const firstPosts = useMemo(() => {
    const landingIndex = landing ? posts.findIndex((post) => post.conversation.id === landing.id) : 0
    const first = Math.max(0, landingIndex - LANDING_PREWARM_ABOVE)
    return posts.slice(first, first + REVEAL_PREWARM_CARDS)
  }, [posts, landing])
  const readyIds = useBoardPostsReady(
    workspaceId,
    useMemo(() => [...firstPosts, ...waitingPosts], [firstPosts, waitingPosts])
  )
  const firstPostsReady = firstPosts.every((post) => readyIds.has(post.conversation.id))
  const revealReady = useBoardRevealLatch(firstPostsReady, posts.length > 0, workspaceId)
  const holding = posts.length > 0 && !revealReady
  const loading = (isLoading && posts.length === 0) || viewLoading || seedPending || holding
  const skeletonVisible = useCoordinatedPhase({ isLoading: loading, isReady: !loading }) === "skeleton"
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const streamById = useMemo(() => new Map(streams.map((s) => [s.id, s])), [streams])
  const dmPeerByStreamId = useMemo(() => new Map(dmPeers.map((p) => [p.streamId, p.userId])), [dmPeers])
  const sections = useMemo(() => groupByRecency(posts, activityById, Date.now()), [posts, activityById])

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<VirtualizerHandle | null>(null)
  const registerScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node
  }, [])

  const [arrived, setArrived] = useState({ viewKey, done: false })
  if (arrived.viewKey !== viewKey) setArrived({ viewKey, done: false })
  const pendingLanding = arrived.done ? null : landing
  const endLanding = useCallback(() => setArrived({ viewKey, done: true }), [viewKey])
  const resetScroll = useCallback(() => {
    closeRevealWindows(scrollerRef)
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
  }, [])
  const scrollToTop = useCallback(() => {
    endLanding()
    resetScroll()
  }, [endLanding, resetScroll])
  const glideToTop = useCallback(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    see(unseen)
    if (prefersReducedMotion()) {
      scrollToTop()
      return
    }
    closeRevealWindows(scrollerRef)
    scroller.scrollTop = Math.min(scroller.scrollTop, BUFFER_SIZE_PX)
    requestAnimationFrame(() => listRef.current?.scrollToIndex(0, { smooth: true }))
  }, [see, unseen, scrollToTop])
  const cardRevealRef = useRef<CardReveal | null>(null)
  const [cardRevealVersion, setCardRevealVersion] = useState(0)
  const revealCard = useCallback(
    (conversationId: string) =>
      new Promise<JumpResult>((resolve) => {
        cardRevealRef.current?.resolve("superseded")
        cardRevealRef.current = { conversationId, pagesRequested: 0, resolve }
        setCardRevealVersion((version) => version + 1)
      }),
    []
  )
  const cancelReveal = useCallback(() => {
    const pending = cardRevealRef.current
    cardRevealRef.current = null
    pending?.resolve("superseded")
  }, [])
  useEffect(() => cancelReveal, [cancelReveal])
  const scrollToRow = useCallback((index: number) => {
    closeRevealWindows(scrollerRef)
    listRef.current?.scrollToIndex(index, { align: "center" })
  }, [])
  const scrollFeedByScreen = useCallback((direction: -1 | 1) => scrollByScreen(scrollerRef.current, direction), [])
  const readViewport = useCallback(() => readVirtualViewport(listRef.current, scrollerRef.current), [])
  const subscribeViewport = useCallback((onChange: () => void) => {
    const scroller = scrollerRef.current
    if (!scroller) return () => {}
    scroller.addEventListener("scroll", onChange, { passive: true })
    return () => scroller.removeEventListener("scroll", onChange)
  }, [])
  useImperativeHandle(ref, () => ({ scrollToTop, revealCard, cancelReveal }), [scrollToTop, revealCard, cancelReveal])

  useLayoutEffect(() => {
    resetScroll()
  }, [viewKey, resetScroll])

  const labelsFor = useCallback(
    (
      conversation: ConversationWithStaleness
    ): { contextLabel: string; streamType: string | undefined; dmPeerUserId: string | null } => {
      const streamName = resolveStreamName(conversation.streamId, { streams, users, dmPeers }, "generic")
      return {
        contextLabel: streamName ?? "Unknown stream",
        streamType: streamById.get(conversation.streamId)?.type,
        dmPeerUserId: dmPeerByStreamId.get(conversation.streamId) ?? null,
      }
    },
    [streams, users, dmPeers, streamById, dmPeerByStreamId]
  )

  const showFeed = posts.length > 0 && revealReady
  const [rowShownIn, setRowShownIn] = useState<string | null>(null)
  const rowShown = rowShownIn === viewKey
  const markRowShown = useCallback(() => setRowShownIn(viewKey), [viewKey])
  const feedRows = useMemo<FeedRow[]>(() => {
    if (!showFeed) return []
    const rows: FeedRow[] = []
    for (const section of sections) {
      rows.push({ kind: "header", key: `h:${section.label}`, label: section.label })
      for (const post of section.posts) rows.push({ kind: "card", key: post.conversation.id, post })
    }
    if (showFeed) rows.push({ kind: "older", key: "older" })
    return rows
  }, [showFeed, sections])

  const offersStrip = renderStrip !== undefined
  const stripRows = useMemo<FeedStripRow[] | null>(() => {
    if (!offersStrip) return null
    const dayOf = (post: BoardViewPost) =>
      formatISODate(new Date(activityById.get(post.conversation.id) ?? Date.parse(post.conversation.lastActivityAt)))
    return feedRows.map((row, index): FeedStripRow => {
      if (row.kind === "card") return { kind: "card", conversationId: row.post.conversation.id, day: dayOf(row.post) }
      const next = feedRows[index + 1]
      if (row.kind === "header" && next?.kind === "card")
        return { kind: "heading", label: row.label, day: dayOf(next.post) }
      return { kind: "other" }
    })
  }, [offersStrip, feedRows, activityById])
  const strip = useMemo<FeedStripSource | null>(
    () =>
      stripRows && {
        rows: stripRows,
        readViewport,
        subscribeViewport,
        scrollToItem: scrollToRow,
        scrollByScreen: scrollFeedByScreen,
        goToEnd: () => scrollToRow(Math.max(0, stripRows.length - 1)),
        describeItem: () => null,
      },
    [stripRows, readViewport, subscribeViewport, scrollToRow, scrollFeedByScreen]
  )

  const rowPlaces = useMemo<FeedRowPlace[]>(
    () =>
      feedRows.map((row) => ({
        key: row.key,
        place: row.kind === "card" ? `${row.key}@${activityById.get(row.key)}` : null,
      })),
    [feedRows, activityById]
  )
  const readAheadMs = useCallback(
    () =>
      rowShown && !pendingLanding
        ? readActivityAhead(listRef.current, scrollerRef.current, rowPlaces, activityById)
        : Infinity,
    [rowShown, pendingLanding, rowPlaces, activityById]
  )
  const { stopped: pagingStopped, resume: resumePaging } = useBoardPaging({
    pages: conversations,
    cachedIds: rawIds,
    view: viewKey,
    placeMs: leftAt ? Math.min(...leftAt.cards.map(({ placedMs }) => placedMs)) : Infinity,
    scrollerRef,
    readAheadMs,
  })

  let olderState: "none" | "loading" | "failed" | "stopped" = "none"
  if (hasNextPage) {
    olderState = "loading"
    if (isFetchNextPageError && !isFetchingNextPage) olderState = "failed"
    else if (pagingStopped) olderState = "stopped"
  }
  const renderedRows = useMemo<ReactNode[]>(
    () =>
      feedRows.map((row) => {
        if (row.kind === "header") {
          return (
            <h2
              key={row.key}
              className="flex items-center gap-3 px-1 pb-1.5 pt-5 text-xs font-medium text-muted-foreground"
            >
              <span className="shrink-0">{row.label}</span>
              <span className="h-px flex-1 bg-border" aria-hidden />
            </h2>
          )
        }
        if (row.kind === "older") {
          return (
            <div
              key={row.key}
              className="flex h-12 items-center justify-center gap-2 pb-3 text-xs text-muted-foreground"
              role="status"
            >
              {olderState === "failed" && (
                <>
                  <span className="text-destructive">Couldn't load more.</span>
                  <Button size="sm" variant="ghost" onClick={() => fetchNextPage()}>
                    Retry
                  </Button>
                </>
              )}
              {olderState === "stopped" && (
                <Button size="sm" variant="ghost" onClick={resumePaging}>
                  Load more
                </Button>
              )}
              {olderState === "loading" && "Loading older conversations…"}
            </div>
          )
        }
        const { contextLabel, streamType, dmPeerUserId } = labelsFor(row.post.conversation)
        if (removedIds.has(row.post.conversation.id)) {
          return (
            <div key={row.key} className="pb-3">
              <BoardRemovedCard
                workspaceId={workspaceId}
                post={row.post}
                contextLabel={contextLabel}
                streamType={streamType}
                dmPeerUserId={dmPeerUserId}
                successor={removedSuccessorById.get(row.post.conversation.id) ?? null}
                emptyLabel={draftResolvedIds.has(row.post.conversation.id) ? "No longer a draft." : undefined}
              />
            </div>
          )
        }
        const conversationId = row.post.conversation.id
        return (
          <FeedRowKeyContext.Provider key={row.key} value={row.key}>
            <div
              className="pb-3"
              ref={observeCard ? (element: HTMLDivElement) => observeCard(element, conversationId) : undefined}
            >
              <BoardCard
                workspaceId={workspaceId}
                post={row.post}
                contextLabel={contextLabel}
                streamType={streamType}
                dmPeerUserId={dmPeerUserId}
                scrollerRef={scrollerRef}
                listRef={listRef}
                onClearUnread={unreadOnly ? () => clearUnreadCard(row.post.conversation.id) : undefined}
              />
            </div>
          </FeedRowKeyContext.Provider>
        )
      }),
    [
      feedRows,
      labelsFor,
      removedIds,
      removedSuccessorById,
      draftResolvedIds,
      olderState,
      fetchNextPage,
      resumePaging,
      workspaceId,
      unreadOnly,
      clearUnreadCard,
      observeCard,
    ]
  )

  const { held: heldRows, hold: holdFeedRow } = useFeedRowHolds()
  const readCardsInUse = useCallback(() => {
    const { ids, first } = readCardsOnScreen(listRef.current, scrollerRef.current, rowPlaces)
    return { ids: new Set([...ids, ...heldRows]), first }
  }, [rowPlaces, heldRows])
  useBoardArrivals({
    workspaceId,
    viewerId,
    view: { arrivals, settle, place, restoredAtMs },
    ready: readyIds,
    active: showFeed && pendingLanding === null,
    scrollerRef,
    readCardsInUse,
  })

  const readPlace = useCallback((): BoardPlace | null => {
    const cards = readBoardPlace(listRef.current, scrollerRef.current, rowPlaces, activityById)
    if (cards.length === 0) return null
    const waiting = arrivals.filter(({ kind, activityMs }) => kind !== "gap" && activityMs <= settledMs)
    return {
      cards,
      settledMs,
      unseen: [...unseen, ...waiting.map(({ post }) => post.conversation.id)],
      unseenDismissed,
    }
  }, [rowPlaces, activityById, arrivals, settledMs, unseen, unseenDismissed])
  useKeepBoardPlace({
    workspaceId,
    view: viewKey,
    active: showFeed && pendingLanding === null,
    scrollerRef,
    read: readPlace,
  })

  useEffect(() => {
    const pending = cardRevealRef.current
    if (!pending) return
    const finish = (result: JumpResult) => {
      cardRevealRef.current = null
      pending.resolve(result)
    }
    const index = feedRows.findIndex((row) => row.kind === "card" && row.key === pending.conversationId)
    if (index >= 0) {
      endLanding()
      closeRevealWindows(scrollerRef)
      listRef.current?.scrollToIndex(index, { align: "start" })
      finish("shown")
      return
    }
    if (hidden.has(pending.conversationId)) {
      finish("unreachable")
      return
    }
    const waiting = arrivals.find((arrival) => arrival.post.conversation.id === pending.conversationId)
    if (waiting) {
      place([waiting], readCardsInUse())
      return
    }
    if (isLoading || loading || isFetchingNextPage) return
    const fetched = data?.pages.some((page) =>
      page.posts.some((post) => post.conversation.id === pending.conversationId)
    )
    if (!fetched) {
      if (!hasNextPage || isFetchNextPageError || pending.pagesRequested >= REVEAL_MAX_PAGES) {
        finish("unreachable")
        return
      }
      pending.pagesRequested += 1
      void fetchNextPage()
    }
    const settle = setTimeout(() => {
      if (cardRevealRef.current === pending) finish("unreachable")
    }, REVEAL_SETTLE_MS)
    return () => clearTimeout(settle)
  }, [
    cardRevealVersion,
    feedRows,
    hidden,
    arrivals,
    place,
    readCardsInUse,
    endLanding,
    isLoading,
    loading,
    isFetchingNextPage,
    hasNextPage,
    isFetchNextPageError,
    data,
    fetchNextPage,
  ])

  let stateContent: ReactNode = null
  if (!showFeed) {
    if (isError && posts.length === 0) {
      stateContent = (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <CircleAlert className="h-8 w-8 text-destructive" />
          <p className="text-sm font-medium">
            {surface === "stream" ? "Couldn't load conversations" : "Couldn't load the board"}
          </p>
          <p className="max-w-sm text-sm text-muted-foreground">Something went wrong fetching your conversations.</p>
          <Button size="lg" variant="outline" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      )
    } else if (loading) {
      stateContent = skeletonVisible ? (
        <div className="flex flex-col gap-3 pt-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <BoardCardSkeleton key={i} />
          ))}
        </div>
      ) : null
    } else {
      const isFiltered = isBoardFiltered(selection) || unreadOnly || draftsOnly
      let copy = narrowsBoardFeed(selection) ? SCOPED_EMPTY_COPY : LENS_EMPTY_COPY[lens]
      if (surface === "stream") copy = STREAM_EMPTY_COPY
      stateContent = (
        <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <div className="flex size-14 items-center justify-center rounded-surface bg-primary/10 text-primary dark:bg-primary/15">
            <BoardIcon className="h-6 w-6" />
          </div>
          <p className="text-sm font-medium">{copy.title}</p>
          <p className="max-w-sm text-sm text-muted-foreground">{copy.body}</p>
          {isFiltered && clearFiltersTo && (
            <Link to={clearFiltersTo} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "mt-1")}>
              Show everything
            </Link>
          )}
        </div>
      )
    }
  }

  const [floatingAnchorEl, setFloatingAnchorEl] = useState<HTMLElement | null>(null)

  useRevealReady(!loading && (!showFeed || (rowShown && pendingLanding === null)))
  const Content = surface === "page" ? "main" : "div"
  const composerHeight =
    surface === "page"
      ? `var(${FLOATING_COMPOSER_HEIGHT_VAR}, 0px)`
      : `var(${FLOATING_COMPOSER_HEIGHT_VAR}, var(${STREAM_COMPOSER_HEIGHT_VAR}, 0px))`
  return (
    <BoardUnreadLatchContext.Provider value={unreadLatchStorage}>
      <div ref={setFloatingAnchorEl} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <FloatingComposerAnchorProvider el={floatingAnchorEl}>
          <div
            ref={registerScroller}
            data-board-scroll-viewport
            data-pane-landing
            tabIndex={-1}
            className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain outline-none"
            style={{ overflowAnchor: "none", opacity: pendingLanding ? 0 : undefined }}
          >
            <Content
              data-editor-zone={surface === "page" ? "main" : undefined}
              className="mx-auto w-full max-w-[800px] px-2 sm:px-4"
              style={{ paddingBottom: composerHeight }}
            >
              {showFeed ? (
                <FeedRowHoldContext.Provider value={holdFeedRow}>
                  <BoardFeedList
                    key={viewKey}
                    scrollRef={scrollerRef}
                    listRef={listRef}
                    rows={rowPlaces}
                    held={heldRows}
                    ownTopKey={ownNewest}
                    landing={pendingLanding}
                    landingReady={firstPostsReady}
                    onLanded={endLanding}
                    onRowShown={markRowShown}
                  >
                    {renderedRows}
                  </BoardFeedList>
                </FeedRowHoldContext.Provider>
              ) : (
                stateContent
              )}
            </Content>
          </div>
          {children}
        </FloatingComposerAnchorProvider>
        {showFeed && pendingLanding === null && (
          <BoardNewAbove
            unseen={unseen}
            dismissed={unseenDismissed}
            rows={rowPlaces}
            listRef={listRef}
            scrollerRef={scrollerRef}
            onSeen={see}
            onJump={glideToTop}
            onDismiss={dismissUnseen}
          />
        )}
      </div>
      {strip && renderStrip?.(strip)}
    </BoardUnreadLatchContext.Provider>
  )
}
