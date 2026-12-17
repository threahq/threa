import { RollingNumber } from "@/components/rolling-number"
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { RefObject } from "react"
import { Link } from "react-router-dom"
import type { VirtualizerHandle } from "virtua"
import { Check, ChevronDown, ChevronRight, CircleCheck, PanelRight } from "lucide-react"
import {
  DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT,
  DEFAULT_BOARD_CARD_COLLAPSE_TO_HEIGHT,
  DEFAULT_BOARD_FULL_TAIL_COUNT,
  DEFAULT_BOARD_LEDGER_ROWS,
  DEFAULT_BOARD_LEAD_LINE_LENGTH,
  normalizeBoardMassBadge,
} from "@threahq/types"
import { RelativeTime } from "@/components/relative-time"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { MessageItem, type RenderableMessage } from "@/components/message/message-item"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import { SettingsGearLink } from "@/components/in-context-settings/settings-gear-link"
import { buildBranchedBoardRows, foldLedgerEventRows, injectUnreadDivider } from "@/components/board/board-row-item"
import {
  BranchedBoardRows,
  BranchProvenanceRow,
  BRANCH_SETTLING_RAIL_CLASS,
  BRANCH_ACCENTED_SETTLING_RAIL_CLASS,
  type BranchExpansion,
} from "@/components/board/branch-rows"
import { resolveBoardEventRows } from "@/lib/board/board-event-rows"
import { AgentRunningChip } from "@/components/timeline/agent-activity-header-chip"
import { useConversationRunningChip } from "@/hooks/use-conversation-running-chip"
import { useIsMobile } from "@/hooks/use-mobile"
import { groupBranches, type BranchConversationView } from "@/lib/board/branch-grouping"
import {
  useConversationGraph,
  useStreamStructuralIndex,
  deriveBranchConversations,
  deriveBranchProvenance,
} from "@/hooks/use-conversation-graph"
import { ConversationActionsMenu } from "@/components/conversations/conversation-actions-menu"
import { cn } from "@/lib/utils"
import { streamTypeVisual } from "@/lib/stream-visuals"
import { ConversationReadProvider, useConversationReadController } from "@/components/message/conversation-read-context"
import { useConversationAutoRead } from "@/components/message/use-conversation-auto-read"
import { BoardReplyComposer } from "@/components/board/board-reply-composer"
import { useMoveToSubtopic } from "@/components/board/use-move-to-subtopic"
import {
  useConversationReadStateDecidable,
  useConversationUnreadMarker,
} from "@/components/conversations/use-conversation-unread-marker"
import { DeletedMessageEvent } from "@/components/timeline/deleted-message-event"
import { QuoteReplyProvider } from "@/components/timeline/quote-reply-context"
import { TextSelectionQuote } from "@/components/timeline/text-selection-quote"
import { useActors, useVisibleStreams, useEffectiveArchived } from "@/hooks"
import { useArchivedAsideIds } from "@/hooks/use-archived-aside-ids"
import { useStreamFromStore } from "@/stores/stream-store"
import { conversationArchivedReason } from "@/components/composer/composer-disabled-notice"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useBoardFlash } from "@/stores/board-flash-store"
import { BoardUnreadLatchContext } from "@/stores/board-unread-latch-store"
import { usePanel, createConversationPanelId, usePreferences } from "@/contexts"
import { useBoardCardCollapse } from "@/hooks/use-board-card-collapse"
import { useSplitThread } from "@/hooks/use-conversations"
import { applySettlingAll, useBoardCardMessages } from "@/hooks/use-board-card-messages"
import { useConversationBackfill } from "@/hooks/use-conversation-backfill"
import { useConversationTitle } from "@/hooks/use-conversation-title"
import { useInlineBranchComposer } from "@/components/board/use-inline-branch-composer"
import { useBoardCardRevealAnchor } from "@/hooks/use-board-card-reveal-anchor"
import { LedgerRow } from "@/components/board/ledger-row"
import { isEffectivelyUnread, unreadMass, type EffectiveUnreadCtx } from "@/lib/board/ledger"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { localStartOfDayMs } from "@/lib/dates"
import type { BoardViewPost } from "@/hooks/use-stable-board-view"
import { Skeleton } from "@/components/ui/skeleton"
import { MessageRowSkeleton, type MessageRowSkeletonShape } from "@/components/message/message-row-skeleton"

interface BoardCardProps {
  workspaceId: string
  post: BoardViewPost
  contextLabel: string
  streamType: string | undefined
  dmPeerUserId?: string | null
  scrollerRef?: RefObject<HTMLDivElement | null>
  listRef?: RefObject<VirtualizerHandle | null>
  removed?: boolean
  onClearUnread?: () => void
}

const BRANCH_PREVIEW_CAP = 2

const EMPTY_EXPANDED: Set<string> = new Set()

const COLLAPSED_FADE_MASK = "linear-gradient(to bottom, black calc(100% - 2rem), transparent)"

export function BoardCard({
  workspaceId,
  post,
  contextLabel,
  streamType,
  dmPeerUserId,
  scrollerRef,
  listRef,
  removed = false,
  onClearUnread,
}: BoardCardProps) {
  const { conversation } = post
  const conversationTitle = useConversationTitle(workspaceId, conversation)
  const flash = useBoardFlash(conversation.id)
  const unreadLatchStorage = useContext(BoardUnreadLatchContext)
  const { getActorName, getActorAvatar } = useActors(workspaceId)
  const currentUserId = useWorkspaceUserId(workspaceId)
  const { getPanelUrl } = usePanel()
  const [openReplySignal, setOpenReplySignal] = useState(0)
  const openReplyComposer = useCallback(() => setOpenReplySignal((n) => n + 1), [])
  const cardRef = useRef<HTMLDivElement>(null)
  const loadingMoreRef = useRef(false)
  const { beginReveal, closeReveal } = useBoardCardRevealAnchor({
    cardRef,
    scrollerRef,
    listRef,
    shouldHoldOpen: useCallback(() => loadingMoreRef.current, []),
  })
  const [ledgerExpansion, setLedgerExpansion] = useState<{ conversationId: string; expanded: Set<string> }>({
    conversationId: conversation.id,
    expanded: EMPTY_EXPANDED,
  })
  if (ledgerExpansion.conversationId !== conversation.id)
    setLedgerExpansion({ conversationId: conversation.id, expanded: EMPTY_EXPANDED })
  const expandedRowIds = ledgerExpansion.conversationId === conversation.id ? ledgerExpansion.expanded : EMPTY_EXPANDED
  const [fullTailAnchor, setFullTailAnchor] = useState<{ conversationId: string; messageId: string | null }>({
    conversationId: conversation.id,
    messageId: null,
  })
  if (fullTailAnchor.conversationId !== conversation.id)
    setFullTailAnchor({ conversationId: conversation.id, messageId: null })
  const toggleLedgerRow = useCallback(
    (messageId: string) =>
      setLedgerExpansion((current) => {
        const base = current.conversationId === conversation.id ? current.expanded : EMPTY_EXPANDED
        const expanded = new Set(base)
        if (!expanded.delete(messageId)) expanded.add(messageId)
        return { conversationId: conversation.id, expanded }
      }),
    [conversation.id]
  )

  const conversationGraph = useConversationGraph(workspaceId)
  const structuralIndex = useStreamStructuralIndex(workspaceId)
  const streamId = conversation.streamId
  const cardStream = useStreamFromStore(workspaceId, streamId)
  const archived = useEffectiveArchived({
    workspaceId,
    stream: cardStream,
    fallbackArchived: post.rootArchived === true,
  })
  const archivedReason = conversationArchivedReason(archived)
  const inlineComposer = useInlineBranchComposer({
    workspaceId,
    conversationId: conversation.id,
    memberMessageIds: conversation.messageIds,
    index: structuralIndex,
    graph: conversationGraph,
    archived: !!archivedReason,
  })
  const { derivePendingBranches } = inlineComposer

  const {
    openingMessage,
    replies: railReplies,
    totalReplies,
    trailingUnseen,
    pendingReplies,
    source,
    events: railEvents,
    messagesById,
    taggedByConversation,
    settlingIds,
    knownMessageIds,
    railCoversMembership,
  } = useBoardCardMessages(post, streamType, {
    branchStreamIds: inlineComposer.branchStreamIds,
    extraDraftPanelIds: inlineComposer.extraDraftPanelIds,
  })

  const { Icon: TypeIcon, tileClassName } = streamTypeVisual(streamType)
  const dmAvatarUrl = dmPeerUserId ? getActorAvatar(dmPeerUserId, "user").avatarUrl : undefined

  const { preferences } = usePreferences()
  const boardCardCollapseEnabled = preferences?.boardCardCollapseEnabled ?? false
  const collapseAtHeight = preferences?.boardCardCollapseAtHeight ?? DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT
  const collapseToHeight = Math.min(
    preferences?.boardCardCollapseToHeight ?? DEFAULT_BOARD_CARD_COLLAPSE_TO_HEIGHT,
    collapseAtHeight
  )
  const fullTailCount = Math.max(0, preferences?.boardFullTailCount ?? DEFAULT_BOARD_FULL_TAIL_COUNT)
  const ledgerRowLimit = Math.max(0, preferences?.boardLedgerRows ?? DEFAULT_BOARD_LEDGER_ROWS)
  const leadLineLength = preferences?.boardLeadLineLength ?? DEFAULT_BOARD_LEAD_LINE_LENGTH
  const messageCount = totalReplies + (openingMessage ? 1 : 0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  const tallDecidedRef = useRef(false)
  const preferencesLoaded = preferences != null
  useLayoutEffect(() => {
    tallDecidedRef.current = false
    if (!preferencesLoaded) return
    const measure = () => {
      if (tallDecidedRef.current) return
      const el = bodyRef.current
      if (!el) return
      const height = el.scrollHeight
      if (height <= 0) return
      tallDecidedRef.current = true
      setTall(height > collapseAtHeight)
    }
    measure()
    const el = bodyRef.current
    if (!el) return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [collapseAtHeight, preferencesLoaded])
  const { collapsed: bodyCollapsed, toggle: toggleBodyCollapsed } = useBoardCardCollapse(
    conversation.id,
    boardCardCollapseEnabled && tall
  )

  const {
    value: conversationReadValue,
    hasUnread,
    markReadSilently,
    setExplicitUnreadListener,
    getReadTruth,
  } = useConversationReadController(workspaceId, conversation.id, streamId, currentUserId)
  const knownMessages = useMemo(
    () => (openingMessage ? [openingMessage, ...railReplies] : railReplies).filter((m) => !m.deletedAt),
    [openingMessage, railReplies]
  )
  const cardHasUnread = hasUnread(knownMessages)

  const memberMessageIds = useMemo(() => {
    const set = new Set<string>(conversation.messageIds)
    for (const message of knownMessages) set.add(message.id)
    return set
  }, [conversation.messageIds, knownMessages])
  const archivedAsideIds = useArchivedAsideIds(workspaceId)
  const eventRows = useMemo(
    () =>
      resolveBoardEventRows(railEvents, {
        conversationId: conversation.id,
        memberMessageIds,
        currentUserId,
        archivedAsideIds,
      }),
    [railEvents, conversation.id, memberMessageIds, currentUserId, archivedAsideIds]
  )

  const runningChipEntries = useConversationRunningChip(workspaceId, eventRows)
  const isMobile = useIsMobile()

  const occupiedStreamIds = useMemo(() => {
    const set = new Set<string>([streamId])
    for (const message of knownMessages) if (message.streamId) set.add(message.streamId)
    return set
  }, [streamId, knownMessages])
  const resolveBranchMessages = useCallback(
    (branchConversationId: string, branchMemberIds: string[]) => {
      const rows: RenderableMessage[] = []
      const seen = new Set<string>()
      for (const id of branchMemberIds) {
        const message = messagesById.get(id)
        if (!message) continue
        rows.push(message)
        seen.add(id)
      }
      for (const tagged of taggedByConversation.get(branchConversationId) ?? []) {
        if (!seen.has(tagged.id)) rows.push(tagged)
      }
      rows.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      const shown = rows.slice(-BRANCH_PREVIEW_CAP)
      const knownTotal = Math.max(branchMemberIds.length, rows.length)
      return { messages: shown, hiddenCount: Math.max(0, knownTotal - shown.length) }
    },
    [messagesById, taggedByConversation]
  )
  const branchesByForkMessageId = useMemo(() => {
    const branches = deriveBranchConversations({
      conversationId: conversation.id,
      memberMessageIds: conversation.messageIds,
      index: structuralIndex,
      graph: conversationGraph,
      resolveMessages: resolveBranchMessages,
      excludeThreadStreamIds: occupiedStreamIds,
    })
    const byFork = new Map<string, BranchConversationView[]>()
    for (const branch of branches) {
      const list = byFork.get(branch.forkMessageId)
      if (list) list.push(branch)
      else byFork.set(branch.forkMessageId, [branch])
    }
    for (const branch of derivePendingBranches(messagesById)) {
      if (!byFork.has(branch.forkMessageId)) byFork.set(branch.forkMessageId, [branch])
    }
    return byFork
  }, [
    conversation.id,
    conversation.messageIds,
    structuralIndex,
    conversationGraph,
    resolveBranchMessages,
    occupiedStreamIds,
    derivePendingBranches,
    messagesById,
  ])
  const handoffForkIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const handoff = handoffForkIdsRef.current
    const byFork = new Map<string, BranchConversationView[]>()
    const walk = (branches: BranchConversationView[]) => {
      for (const branch of branches) {
        const list = byFork.get(branch.forkMessageId)
        if (list) list.push(branch)
        else byFork.set(branch.forkMessageId, [branch])
        walk(branch.children)
      }
    }
    for (const branches of branchesByForkMessageId.values()) walk(branches)
    const adopt: string[] = []
    for (const [forkMessageId, branches] of byFork) {
      if (branches.some((b) => b.pending)) {
        handoff.add(forkMessageId)
        continue
      }
      if (!handoff.delete(forkMessageId)) continue
      for (const branch of branches) adopt.push(branch.conversationId)
    }
    if (adopt.length === 0) return
    setLedgerExpansion((current) => {
      const base = current.conversationId === conversation.id ? current.expanded : EMPTY_EXPANDED
      if (adopt.every((id) => base.has(id))) return current
      const expanded = new Set(base)
      for (const id of adopt) expanded.add(id)
      return { conversationId: conversation.id, expanded }
    })
  }, [branchesByForkMessageId, conversation.id])
  const subtopicCount = useMemo(() => {
    let n = 0
    for (const list of branchesByForkMessageId.values()) n += list.length
    return n
  }, [branchesByForkMessageId])
  const provenance = useMemo(
    () =>
      deriveBranchProvenance({
        conversationId: conversation.id,
        anchorStreamId: streamId,
        index: structuralIndex,
        graph: conversationGraph,
      }),
    [conversation.id, streamId, structuralIndex, conversationGraph]
  )
  const branchRows = (messages: RenderableMessage[]) =>
    buildBranchedBoardRows(
      groupBranches(messages, { streams: structuralIndex.streamsById, conversation: { streamId } }),
      eventRows,
      branchesByForkMessageId,
      openingMessage?.id
    )
  const moveToSubtopic = useMoveToSubtopic({
    workspaceId,
    conversation,
    branchesByForkMessageId,
    hasSettlingRows: settlingIds.size > 0,
  })
  const continueThreadTo = () => getPanelUrl(createConversationPanelId(conversation.id))
  const splitThread = useSplitThread(workspaceId)
  const onSplitThread = (threadStreamId: string) =>
    splitThread.mutate({ conversationId: conversation.id, threadStreamId })

  const incompleteLocally = source === "projection" || railReplies.length < totalReplies
  const [cardInViewport, setCardInViewport] = useState(false)
  useEffect(() => {
    const el = cardRef.current
    if (!el || typeof IntersectionObserver === "undefined") return
    const observer = new IntersectionObserver(([entry]) => {
      setCardInViewport(entry.isIntersecting)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const viewportUnknown = typeof IntersectionObserver === "undefined"
  const backfillEnabled =
    !removed && source !== "projection" && incompleteLocally && (cardInViewport || viewportUnknown)
  const {
    data: allMessages,
    isError: expandFailed,
    refetch: refetchMessages,
  } = useConversationBackfill(workspaceId, conversation.id, {
    enabled: backfillEnabled,
    railCoversMembership,
    memberIds: conversation.messageIds,
    knownMessageIds,
  })

  const replies: RenderableMessage[] = railReplies
  const seenReplyIds = new Set(replies.map((m) => m.id))
  const displayedReplies = applySettlingAll(
    [...replies, ...pendingReplies.filter((m) => !seenReplyIds.has(m.id))].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    ),
    settlingIds
  )
  const readableRows = (openingMessage ? [openingMessage, ...displayedReplies] : displayedReplies).filter(
    (m) => !m.deletedAt
  )
  const readStateResolved = useConversationReadStateDecidable(workspaceId, readableRows, streamId)
  const unreadCtx: EffectiveUnreadCtx = {
    currentUserId,
    fallbackStreamId: streamId,
    state: conversationReadValue.state,
  }
  const unread = unreadMass(readableRows, unreadCtx)
  const massBadgeMode = normalizeBoardMassBadge(preferences?.boardMassBadge)
  const anchorId = fullTailAnchor.conversationId === conversation.id ? fullTailAnchor.messageId : null
  const anchorIndex = anchorId === null ? -1 : displayedReplies.findIndex((m) => m.id === anchorId)
  const tailStart = anchorIndex >= 0 ? anchorIndex : Math.max(0, displayedReplies.length - fullTailCount)
  const ledgerCandidates = displayedReplies.slice(0, tailStart)
  const fullTailReplies = displayedReplies.slice(tailStart)
  const ledgerReplies =
    ledgerCandidates.length > ledgerRowLimit ? ledgerCandidates.slice(-ledgerRowLimit) : ledgerCandidates
  const hiddenOlder = ledgerCandidates.slice(0, ledgerCandidates.length - ledgerReplies.length)
  const ledgerIds = new Set(ledgerReplies.map((m) => m.id))
  const visibleReplies = [...ledgerReplies, ...fullTailReplies]
  const firstFullTailId = fullTailReplies[0]?.id ?? null
  const foldedBranchRows = (messages: RenderableMessage[]) => {
    const rows = branchRows(messages)
    return ledgerReplies.length > 0 ? foldLedgerEventRows(rows, firstFullTailId) : rows
  }
  const renderedMessageIds = new Set<string>(hiddenOlder.map((m) => m.id))
  for (const row of foldedBranchRows(openingMessage ? [openingMessage, ...visibleReplies] : visibleReplies)) {
    if (row.kind === "message") renderedMessageIds.add(row.message.id)
  }
  const { markerMessageId, isDimmed } = useConversationUnreadMarker({
    conversationId: conversation.id,
    rows: readableRows,
    rootStreamId: streamId,
    rowState: conversationReadValue.state,
    currentUserId,
    readStateResolved,
    renderedMessageIds,
    latchStorage: unreadLatchStorage,
  })
  const ledgerBranchRows = (messages: RenderableMessage[]) =>
    injectUnreadDivider(foldedBranchRows(messages), markerMessageId, isDimmed)
  const openingLeadRows =
    openingMessage && markerMessageId === openingMessage.id
      ? ledgerBranchRows([openingMessage]).filter((row) => row.kind === "unread")
      : []
  useEffect(() => {
    if (firstFullTailId === null) return
    setFullTailAnchor((current) =>
      current.conversationId === conversation.id && current.messageId === firstFullTailId
        ? current
        : { conversationId: conversation.id, messageId: firstFullTailId }
    )
  }, [conversation.id, firstFullTailId])
  const unsyncedOlder = Math.max(0, totalReplies - trailingUnseen - displayedReplies.filter((m) => !m.deletedAt).length)
  const earlierCount = hiddenOlder.filter((m) => !m.deletedAt).length + unsyncedOlder
  const loadingMore = unsyncedOlder > 0 && backfillEnabled && !allMessages && !expandFailed
  loadingMoreRef.current = loadingMore
  const revealArmedRef = useRef(false)
  useEffect(() => {
    if (!loadingMore) {
      revealArmedRef.current = false
      return
    }
    if (revealArmedRef.current) return
    revealArmedRef.current = true
    const landmark =
      firstFullTailId === null
        ? null
        : (cardRef.current?.querySelector<HTMLElement>(`[data-message-row][data-message-id="${firstFullTailId}"]`) ??
          null)
    beginReveal({ mode: "scroll", landmark })
  }, [loadingMore, firstFullTailId, beginReveal])
  const failedOlder = unsyncedOlder > 0 && expandFailed
  const contiguous = earlierCount === 0 && !loadingMore && !failedOlder
  const { formatTime, formatDate } = useFormattedDate()
  let earlierLabel = `${earlierCount} earlier`
  if (hiddenOlder.length > 0) {
    const first = new Date(hiddenOlder[0].createdAt)
    const last = new Date(hiddenOlder[hiddenOlder.length - 1].createdAt)
    const sameDay = localStartOfDayMs(first) === localStartOfDayMs(last)
    const render = (date: Date) => (sameDay ? formatTime(date) : formatDate(date))
    earlierLabel = `${earlierCount} earlier · ${render(first)} → ${render(last)}`
  }

  useConversationAutoRead({
    containerRef: cardRef,
    messages: readableRows,
    rootStreamId: streamId,
    rowState: conversationReadValue.state,
    markRead: markReadSilently,
    registerExplicitUnread: setExplicitUnreadListener,
    getReadTruth,
    disabled: removed,
  })

  useEffect(() => {
    if (!cardInViewport) closeReveal()
  }, [cardInViewport, closeReveal])

  const cardVisibleStreamIds = useMemo(
    () =>
      cardInViewport ? [...new Set([streamId, ...(post.streamIds ?? []), ...inlineComposer.branchStreamIds])] : [],
    [cardInViewport, streamId, post.streamIds, inlineComposer.branchStreamIds]
  )
  useVisibleStreams(workspaceId, cardVisibleStreamIds)

  const stuckSentinelRef = useRef<HTMLDivElement>(null)
  const [headerStuck, setHeaderStuck] = useState(false)
  useEffect(() => {
    const sentinel = stuckSentinelRef.current
    if (!sentinel || typeof IntersectionObserver === "undefined") return
    const root = sentinel.closest("[data-board-scroll-viewport],[data-radix-scroll-area-viewport]")
    const observer = new IntersectionObserver(
      ([entry]) => {
        const rootTop = entry.rootBounds?.top ?? root?.getBoundingClientRect().top ?? 0
        setHeaderStuck(!entry.isIntersecting && entry.boundingClientRect.top < rootTop)
      },
      { root }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [])

  let ledgerHeadRow = (
    <Link
      to={continueThreadTo()}
      className="mt-3 block w-fit text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      {earlierLabel}
    </Link>
  )
  if (loadingMore)
    ledgerHeadRow = <span className="mt-3 block text-xs text-muted-foreground">Loading older messages…</span>
  if (failedOlder)
    ledgerHeadRow = (
      <button
        type="button"
        onClick={() => void refetchMessages()}
        className="mt-3 block w-fit text-xs text-destructive underline underline-offset-2"
      >
        Couldn't load older messages. Retry.
      </button>
    )

  const renderMessage = (message: RenderableMessage, continuation: boolean) => {
    if (ledgerIds.has(message.id))
      return (
        <LedgerRow
          key={message.id}
          workspaceId={workspaceId}
          streamId={message.streamId ?? streamId}
          message={message}
          authorName={getActorName(message.authorId, message.authorType)}
          currentUserId={currentUserId}
          expanded={expandedRowIds.has(message.id)}
          onToggle={() => toggleLedgerRow(message.id)}
          unread={isEffectivelyUnread(message, unreadCtx)}
          leadLineLength={leadLineLength}
          conversationId={conversation.id}
          conversationRootStreamId={conversation.streamId}
          onNewSubtopic={
            structuralIndex.threadsByAnchorId.has(message.id) || archivedReason
              ? undefined
              : () => inlineComposer.openNewSubtopic(message.streamId ?? streamId, message.id)
          }
          onMoveToSubtopic={
            archivedReason ? undefined : moveToSubtopic.moveHandlerFor(message.id, conversation.id, message.settling)
          }
        />
      )
    if (message.deletedAt)
      return (
        <div key={message.id} data-message-row data-message-id={message.id}>
          <DeletedMessageEvent />
        </div>
      )
    const rowStreamId = message.streamId ?? streamId
    const canBranch = !structuralIndex.threadsByAnchorId.has(message.id)
    const isTailHead = message.id === firstFullTailId && ledgerReplies.length > 0
    return (
      <MessageItem
        key={message.id}
        workspaceId={workspaceId}
        streamId={rowStreamId}
        message={message}
        authorName={getActorName(message.authorId, message.authorType)}
        currentUserId={currentUserId}
        continuation={continuation && !isTailHead}
        conversationId={conversation.id}
        conversationRootStreamId={conversation.streamId}
        surfaceClassName="bg-card px-timeline-gutter"
        rowInsetClassName="-mx-timeline-gutter"
        onNewSubtopic={
          canBranch && !archivedReason ? () => inlineComposer.openNewSubtopic(rowStreamId, message.id) : undefined
        }
        onMoveToSubtopic={
          archivedReason ? undefined : moveToSubtopic.moveHandlerFor(message.id, conversation.id, message.settling)
        }
      />
    )
  }

  const renderBranchMessage = (branch: BranchConversationView, message: RenderableMessage, continuation: boolean) => {
    const canBranch = !structuralIndex.threadsByAnchorId.has(message.id)
    const rail = actorRowTheme(message.authorType).railClassName
    return (
      <ConversationReadProvider value={null}>
        <MessageItem
          workspaceId={workspaceId}
          streamId={message.streamId ?? branch.threadStreamId}
          message={message}
          authorName={getActorName(message.authorId, message.authorType)}
          currentUserId={currentUserId}
          continuation={continuation}
          conversationId={branch.conversationId}
          conversationRootStreamId={branch.threadStreamId}
          surfaceClassName={rail ? cn("bg-card border-l-2 px-2 sm:px-3", rail) : "bg-card"}
          rowInsetClassName={rail ? "-mx-2.5 sm:-mx-3.5" : undefined}
          settlingRailClassName={rail ? BRANCH_ACCENTED_SETTLING_RAIL_CLASS : BRANCH_SETTLING_RAIL_CLASS}
          suppressRowAccent
          onNewSubtopic={
            canBranch && !archivedReason
              ? () => inlineComposer.openNewSubtopic(message.streamId ?? branch.threadStreamId, message.id)
              : undefined
          }
          onMoveToSubtopic={
            branch.pending || archivedReason
              ? undefined
              : moveToSubtopic.moveHandlerFor(message.id, branch.conversationId, message.settling)
          }
        />
      </ConversationReadProvider>
    )
  }

  const openComposer = inlineComposer.openComposer
  const branchSelfPinned = (branch: BranchConversationView) => {
    if (branch.pending) return true
    if (openComposer?.kind === "branch-reply") return openComposer.conversationId === branch.conversationId
    if (openComposer?.kind === "new-subtopic") return branch.messages.some((m) => m.id === openComposer.messageId)
    return false
  }
  const branchPinnedOpen = (branch: BranchConversationView): boolean =>
    branchSelfPinned(branch) || branch.children.some(branchPinnedOpen)
  const ledgerEventExpansion = {
    isExpanded: (key: string) => expandedRowIds.has(key),
    toggle: toggleLedgerRow,
  }
  const branchExpansion: BranchExpansion = {
    workspaceId,
    leadLineLength,
    isExpanded: (branch) => branchPinnedOpen(branch) || expandedRowIds.has(branch.conversationId),
    canCollapse: (branch) => !branchPinnedOpen(branch),
    toggle: (branch) => toggleLedgerRow(branch.conversationId),
  }

  const chevronToggle = (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={toggleBodyCollapsed}
          aria-expanded={!bodyCollapsed}
          aria-label={bodyCollapsed ? "Expand conversation" : "Collapse conversation"}
          className="-ml-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 transition-colors hover:text-foreground"
        >
          {bodyCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{bodyCollapsed ? "Expand" : "Collapse"}</TooltipContent>
    </Tooltip>
  )
  const unreadDot = (
    <span
      className="flex h-2 w-2 shrink-0 items-center justify-center"
      aria-label={cardHasUnread ? "Unread" : undefined}
    >
      {cardHasUnread && <span className="h-2 w-2 rounded-full bg-primary" />}
    </span>
  )
  const runningChip = (
    <span data-running-chip-slot className="flex shrink-0 items-center">
      {runningChipEntries.length > 0 && <AgentRunningChip entries={runningChipEntries} compact={isMobile} />}
    </span>
  )
  const massBadge = (
    <span data-mass-badge-slot className="flex shrink-0 items-center">
      {massBadgeMode !== "off" && unread.count > 0 && (
        <span className="inline-flex h-4 items-center rounded-full bg-destructive px-1.5 text-[10px] font-medium whitespace-nowrap text-destructive-foreground">
          <span>
            <RollingNumber value={unread.count} /> new
          </span>
        </span>
      )}
    </span>
  )
  const headerActions = (
    <>
      {onClearUnread && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label="Clear from unread"
              onClick={onClearUnread}
            >
              <Check className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Clear from unread</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label="Open conversation"
            asChild
          >
            <Link to={getPanelUrl(createConversationPanelId(conversation.id))}>
              <PanelRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Open conversation</TooltipContent>
      </Tooltip>
      <ConversationActionsMenu
        workspaceId={workspaceId}
        conversationId={conversation.id}
        streamId={conversation.streamId}
        topicSummary={conversationTitle}
        topicSummarySource={conversation.topicSummarySource}
        status={conversation.status}
        contextLabel={contextLabel}
        triggerClassName="shrink-0"
      />
    </>
  )
  const locatorLink = (size: "sm" | "xs") => {
    const tileSize = size === "sm" ? "h-6 w-6" : "h-5 w-5"
    const glyph = <TypeIcon className={size === "sm" ? "h-3.5 w-3.5" : "h-3 w-3"} />
    return (
      <Link
        to={`/w/${workspaceId}/s/${streamId}`}
        className="flex min-w-0 items-center gap-1.5 transition-colors hover:text-foreground"
      >
        {dmAvatarUrl ? (
          <Avatar className={cn("shrink-0 rounded-md", tileSize)}>
            <AvatarImage src={dmAvatarUrl} alt={contextLabel} />
            <AvatarFallback className={cn("rounded-md", tileClassName)}>{glyph}</AvatarFallback>
          </Avatar>
        ) : (
          <span className={cn("flex shrink-0 items-center justify-center rounded-md", tileSize, tileClassName)}>
            {glyph}
          </span>
        )}
        <span className={cn("truncate", size === "sm" ? "text-sm font-medium text-foreground" : "font-medium")}>
          {contextLabel}
        </span>
      </Link>
    )
  }
  const subtopicLabel = subtopicCount > 0 && (
    <>
      <span className="shrink-0 opacity-50">·</span>
      <span className="shrink-0">
        {subtopicCount} {subtopicCount === 1 ? "sub-topic" : "sub-topics"}
      </span>
    </>
  )

  return (
    <ConversationReadProvider value={conversationReadValue}>
      <QuoteReplyProvider disabled={!!archivedReason}>
        {!archivedReason && <TextSelectionQuote streamId={streamId} containerRef={cardRef} />}
        {moveToSubtopic.moveDialog}
        <div
          ref={cardRef}
          data-type-capture-scope=""
          className={cn(
            "board-card-hover rounded-xl border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04),0_4px_14px_-8px_rgb(0_0_0/0.10)] dark:shadow-[0_1px_2px_rgb(0_0_0/0.4),0_6px_16px_-8px_rgb(0_0_0/0.5)]",
            BOARD_CARD_PADDING_CLASS,
            flash && "board-post-flash",
            removed && "opacity-60"
          )}
          inert={removed || undefined}
        >
          <div ref={stuckSentinelRef} aria-hidden className="h-0" />
          <div
            data-board-card-header
            className={cn(
              "sticky top-0 z-10 -mx-3 -mt-3 rounded-t-xl border-b border-transparent bg-card px-3 pt-3 pb-2 transition-[box-shadow,border-color,padding,margin] duration-200 sm:-mx-4 sm:-mt-4 sm:px-4 sm:pt-4",
              headerStuck &&
                "mb-1.5 border-border/60 pt-2 pb-1.5 shadow-[0_4px_12px_-6px_rgb(0_0_0/0.4)] sm:mb-0 sm:pt-4 sm:pb-2"
            )}
          >
            {conversationTitle ? (
              <>
                <div className="flex items-center gap-1.5">
                  {chevronToggle}
                  {conversation.status === "resolved" && (
                    <CircleCheck className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Resolved" />
                  )}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-[15px] leading-tight tracking-tight",
                      conversation.status === "resolved" ? "font-medium text-muted-foreground" : "font-semibold"
                    )}
                  >
                    {conversationTitle}
                  </span>
                  {runningChip}
                  {massBadge}
                  {unreadDot}
                  {headerActions}
                </div>
                <div
                  className={cn(
                    "mt-1 flex items-center gap-1.5 text-xs text-muted-foreground",
                    headerStuck && "hidden sm:flex"
                  )}
                >
                  {locatorLink("xs")}
                  <span className="shrink-0 opacity-50">·</span>
                  <RelativeTime date={conversation.lastActivityAt} terse className="shrink-0" />
                  {subtopicLabel}
                </div>
              </>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {chevronToggle}
                {locatorLink("sm")}
                {subtopicLabel}
                <div className="ml-auto flex items-center gap-1.5">
                  {runningChip}
                  {massBadge}
                  {unreadDot}
                  <RelativeTime date={conversation.lastActivityAt} terse className="shrink-0" />
                  {headerActions}
                </div>
              </div>
            )}

            {bodyCollapsed && (
              <div className="mt-2 flex items-center gap-1">
                <button
                  type="button"
                  onClick={toggleBodyCollapsed}
                  className="flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <span>
                    <RollingNumber value={messageCount} /> {messageCount === 1 ? "message" : "messages"}
                    {subtopicCount > 0 && (
                      <>
                        {" · "}
                        <RollingNumber value={subtopicCount} /> {subtopicCount === 1 ? "sub-topic" : "sub-topics"}
                      </>
                    )}
                  </span>
                </button>
                <SettingsGearLink
                  setting={boardCardCollapseEnabled && tall ? "board-card-collapse" : "board-card-collapse-to"}
                  label="Collapsed card settings"
                />
              </div>
            )}
          </div>
          {conversationTitle && (
            <div data-board-card-context-spacer aria-hidden className={cn("h-0 sm:hidden", headerStuck && "h-6")} />
          )}

          <div
            className={cn(bodyCollapsed && "overflow-hidden")}
            style={
              bodyCollapsed
                ? { maxHeight: collapseToHeight, maskImage: COLLAPSED_FADE_MASK, WebkitMaskImage: COLLAPSED_FADE_MASK }
                : undefined
            }
          >
            <div ref={bodyRef}>
              {provenance && (
                <BranchProvenanceRow conversationId={provenance.parentConversationId} title={provenance.title} />
              )}
              {contiguous ? (
                <BranchedBoardRows
                  rows={ledgerBranchRows(openingMessage ? [openingMessage, ...visibleReplies] : visibleReplies)}
                  workspaceId={workspaceId}
                  renderMessage={renderMessage}
                  continueThreadTo={continueThreadTo}
                  onSplitThread={onSplitThread}
                  renderBranchMessage={renderBranchMessage}
                  renderBranchTail={archivedReason ? undefined : inlineComposer.renderBranchTail}
                  branchExpansion={branchExpansion}
                  renderAfterMessage={archivedReason ? undefined : inlineComposer.renderAfterMessage}
                  onRedirectSession={openReplyComposer}
                  ledgerEventExpansion={ledgerEventExpansion}
                />
              ) : (
                <>
                  <BranchedBoardRows
                    rows={openingLeadRows}
                    workspaceId={workspaceId}
                    renderMessage={renderMessage}
                    continueThreadTo={continueThreadTo}
                    onSplitThread={onSplitThread}
                    renderBranchMessage={renderBranchMessage}
                    renderBranchTail={archivedReason ? undefined : inlineComposer.renderBranchTail}
                    branchExpansion={branchExpansion}
                    renderAfterMessage={archivedReason ? undefined : inlineComposer.renderAfterMessage}
                    onRedirectSession={openReplyComposer}
                    ledgerEventExpansion={ledgerEventExpansion}
                  />
                  {openingMessage && renderMessage(openingMessage, false)}
                  {openingMessage && !archivedReason && inlineComposer.renderAfterMessage(openingMessage.id)}
                  {ledgerHeadRow}
                  <BranchedBoardRows
                    rows={ledgerBranchRows(visibleReplies)}
                    workspaceId={workspaceId}
                    renderMessage={renderMessage}
                    continueThreadTo={continueThreadTo}
                    onSplitThread={onSplitThread}
                    renderBranchMessage={renderBranchMessage}
                    renderBranchTail={archivedReason ? undefined : inlineComposer.renderBranchTail}
                    branchExpansion={branchExpansion}
                    renderAfterMessage={archivedReason ? undefined : inlineComposer.renderAfterMessage}
                    onRedirectSession={openReplyComposer}
                    ledgerEventExpansion={ledgerEventExpansion}
                  />
                </>
              )}
            </div>

            {!bodyCollapsed && (
              <BoardReplyComposer
                workspaceId={workspaceId}
                post={post}
                hostStreamType={streamType}
                openReplySignal={openReplySignal}
                contextChip={conversationTitle ?? contextLabel}
                lastActiveStreamId={displayedReplies.at(-1)?.streamId ?? streamId}
                disabled={!!archivedReason}
                disabledReason={archivedReason}
              />
            )}
          </div>
        </div>
      </QuoteReplyProvider>
    </ConversationReadProvider>
  )
}

const BOARD_CARD_PADDING_CLASS = "p-3 [--timeline-gutter:0.75rem] sm:p-4 sm:[--timeline-gutter:1rem]"

const CARD_SKELETON_ROWS: MessageRowSkeletonShape[] = [
  { continuation: false, width: "w-11/12" },
  { continuation: true, width: "w-3/4" },
]

export function BoardCardSkeleton() {
  return (
    <div aria-hidden className={cn("rounded-xl border bg-card", BOARD_CARD_PADDING_CLASS)}>
      <div className="-mx-3 -mt-3 px-3 pt-3 pb-2 sm:-mx-4 sm:-mt-4 sm:px-4 sm:pt-4">
        <div className="flex items-center gap-1.5">
          <div className="h-4 w-4 shrink-0" />
          <Skeleton className="h-[18px] w-3/5" />
        </div>
        <div className="mt-1 flex items-center gap-1.5">
          <Skeleton className="h-4 w-24" />
        </div>
      </div>
      {CARD_SKELETON_ROWS.map((row, i) => (
        <MessageRowSkeleton key={i} {...row} />
      ))}
    </div>
  )
}
