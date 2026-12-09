import { RollingNumber } from "@/components/rolling-number"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { ActiveAgentSession } from "@threahq/types"
import { useSearchParams } from "react-router-dom"
import {
  ChevronDown,
  Hash,
  FileEdit,
  User,
  MessageSquareText,
  CircleCheck,
  ArrowDown,
  ArrowUp,
  MoreHorizontal,
  X,
  type LucideIcon,
} from "lucide-react"
import { SidePanel, SidePanelTitle, SidePanelContent } from "@/components/ui/side-panel"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { MessageItem, type RenderableMessage } from "@/components/message/message-item"
import {
  buildBranchedBoardRows,
  findBoardRowIndex,
  injectBoardDayDividers,
  injectUnreadDivider,
} from "@/components/board/board-row-item"
import {
  renderBranchedBoardRow,
  BranchProvenanceRow,
  type BranchedBoardRowProps,
  BRANCH_SETTLING_RAIL_CLASS,
  BRANCH_ACCENTED_SETTLING_RAIL_CLASS,
} from "@/components/board/branch-rows"
import { resolveBoardEventRows } from "@/lib/board/board-event-rows"
import { AgentRunningChip } from "@/components/timeline/agent-activity-header-chip"
import { useConversationRunningChip } from "@/hooks/use-conversation-running-chip"
import { groupBranches, type BranchConversationView } from "@/lib/board/branch-grouping"
import {
  useConversationGraph,
  useConversationGraphReady,
  useStreamStructuralIndex,
  deriveBranchConversations,
  collectBranchThreadStreamIds,
  deriveBranchProvenance,
} from "@/hooks/use-conversation-graph"
import { useInlineBranchComposer, type ArmBranchTarget } from "@/components/board/use-inline-branch-composer"
import { useMoveToSubtopic } from "@/components/board/use-move-to-subtopic"
import { ConversationActionsMenu } from "@/components/conversations/conversation-actions-menu"
import { useBoardHiddenConversations } from "@/stores/board-exclusions-store"
import { useWorkspaceStreamReadStates, useWorkspaceUnreadState } from "@/stores/workspace-store"
import { cn } from "@/lib/utils"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import { ConversationReadProvider, useConversationReadController } from "@/components/message/conversation-read-context"
import { useConversationAutoRead } from "@/components/message/use-conversation-auto-read"
import { DeletedMessageEvent } from "@/components/timeline/deleted-message-event"
import { MessageRowSkeleton, type MessageRowSkeletonShape } from "@/components/message/message-row-skeleton"
import { useConversationUnreadMarker } from "@/components/conversations/use-conversation-unread-marker"
import { RelativeTime } from "@/components/relative-time"
import { BoardReplyComposer, type ArmedReply } from "@/components/board/board-reply-composer"
import {
  FloatingComposerAnchorProvider,
  FloatingComposerShell,
  useFloatingComposerAnchor,
  useFloatingComposerHeight,
  FLOATING_COMPOSER_HEIGHT_VAR,
  conversationArchivedReason,
} from "@/components/composer"
import { QuoteReplyProvider } from "@/components/timeline/quote-reply-context"
import { TextSelectionQuote } from "@/components/timeline/text-selection-quote"
import { StreamTitlePreview } from "@/components/layout"
import { useActors, useVisibleStreams, useEffectiveArchived } from "@/hooks"
import { useArchivedAsideIds } from "@/hooks/use-archived-aside-ids"
import { useStashParamDraftRow } from "@/hooks/use-stash-composer"
import { boardReplyDraftKey, boardBranchReplyDraftKey } from "@/lib/board/draft-keys"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useStreamName } from "@/hooks/use-stream-name"
import { useConversationTitle } from "@/hooks/use-conversation-title"
import {
  usePanel,
  parseConversationPanel,
  useSidebar,
  useCoordinatedPhase,
  useRevealReady,
  type CoordinatedPhase,
} from "@/contexts"
import { useStreamFromStore } from "@/stores/stream-store"
import { consumeConversationReplyOpen, subscribeConversationReplyOpen } from "@/stores/conversation-reply-open-store"
import { useConversationBoardPost, useSplitThread } from "@/hooks/use-conversations"
import { applySettlingAll, useBoardCardMessages } from "@/hooks/use-board-card-messages"
import { useConversationBackfill } from "@/hooks/use-conversation-backfill"
import { useTimelineScroll } from "@/hooks/use-timeline-scroll"
import { useScrollToMessage } from "@/hooks/use-scroll-to-message"
import { VirtualizedScroller, useRenderedContentLatch } from "@/components/timeline/virtualized-scroller"
import { usePanelStreamSubscriptions } from "@/hooks/use-panel-stream-subscriptions"
import type { BoardViewPost } from "@/hooks/use-stable-board-view"
import { PaneHeader, usePaneSplitActions, usePaneCovered } from "@/components/panes"

const TYPE_GLYPH: Record<string, LucideIcon> = {
  channel: Hash,
  scratchpad: FileEdit,
  dm: User,
}

interface ConversationPanelProps {
  workspaceId: string
  className?: string
}

const REVEAL_TIMEOUT_MS = 1500

const SKELETON_ROWS: MessageRowSkeletonShape[] = [
  { continuation: false, width: "w-11/12" },
  { continuation: true, width: "w-4/5" },
  { continuation: false, width: "w-3/4" },
  { continuation: true, width: "w-10/12" },
  { continuation: true, width: "w-2/3" },
]

const PANEL_ROW_WIDTH_CLASS = "mx-auto w-full min-w-0 max-w-[800px] px-timeline-gutter"

const PANEL_TOP_SPACER_PX = 16

const PANEL_PROVENANCE_ROW_PX = 28

function ConversationRowsSkeleton() {
  return (
    <div aria-hidden>
      {SKELETON_ROWS.map((row, i) => (
        <MessageRowSkeleton key={i} {...row} />
      ))}
    </div>
  )
}

interface ConversationPanelHeaderProps {
  workspaceId: string
  post: BoardViewPost | null
  phase: CoordinatedPhase
  isMobile: boolean
  hostStreamType: string | undefined
  locator: string
  isHidden: boolean
  runningChipEntries: readonly ActiveAgentSession[]
}

function ConversationPanelHeader({
  workspaceId,
  post,
  phase,
  isMobile,
  hostStreamType,
  locator,
  isHidden,
  runningChipEntries,
}: ConversationPanelHeaderProps) {
  const ContextGlyph = (hostStreamType && TYPE_GLYPH[hostStreamType]) || MessageSquareText
  const effectiveTitle = useConversationTitle(workspaceId, post?.conversation ?? { streamId: "", topicSummary: null })
  const revealed = phase === "ready" && post !== null
  const [menuOpen, setMenuOpen] = useState(false)
  const title = effectiveTitle ?? "Untitled conversation"
  const resolved = post?.conversation.status === "resolved"
  const { tabbed } = usePanel()
  const splitActions = usePaneSplitActions()
  const identity = (
    <>
      <ContextGlyph className="h-4 w-4 shrink-0 text-muted-foreground" />
      {resolved && <CircleCheck className="h-4 w-4 shrink-0 text-muted-foreground" aria-label="Resolved" />}
      <SidePanelTitle className={cn("min-w-0 truncate", resolved && "text-muted-foreground")}>{title}</SidePanelTitle>
      {post && (
        <RelativeTime
          date={post.conversation.lastActivityAt}
          terse
          className="ml-1 shrink-0 text-xs font-normal text-muted-foreground"
        />
      )}
    </>
  )
  let titleArea: React.ReactNode
  if (revealed && isMobile) {
    titleArea = (
      <StreamTitlePreview name={title}>
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label={`${resolved ? "Resolved — " : ""}${title} — conversation details and actions`}
          aria-haspopup="dialog"
          className="-ml-2 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors active:bg-accent/50"
        >
          {identity}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </StreamTitlePreview>
    )
  } else if (revealed) {
    titleArea = (
      <StreamTitlePreview name={title}>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">{identity}</span>
      </StreamTitlePreview>
    )
  } else {
    titleArea = (
      <>
        <div className="h-4 w-4 shrink-0" />
        {phase === "skeleton" && <Skeleton className="h-4 w-40 max-w-full" />}
      </>
    )
  }
  return (
    <PaneHeader
      workspaceId={workspaceId}
      name={title}
      splitsInPaneMenu
      title={titleArea}
      menu={
        revealed ? (
          <ConversationActionsMenu
            workspaceId={workspaceId}
            conversationId={post.conversation.id}
            streamId={post.conversation.streamId}
            topicSummary={effectiveTitle}
            topicSummarySource={post.conversation.topicSummarySource}
            status={post.conversation.status}
            isHidden={isHidden}
            contextLabel={locator}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            leadingActions={splitActions}
            trigger={
              <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Conversation actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            }
          />
        ) : (
          <div className="h-8 w-8 shrink-0" />
        )
      }
    >
      {runningChipEntries.length > 0 && <AgentRunningChip entries={runningChipEntries} compact={isMobile || tabbed} />}
    </PaneHeader>
  )
}

export function ConversationPanel({ workspaceId, className }: ConversationPanelProps) {
  const { isMobile } = useSidebar()
  const [floatingAnchorEl, setFloatingAnchorEl] = useState<HTMLElement | null>(null)
  const { panelId, closePanel } = usePanel()
  const covered = usePaneCovered()
  const conversationId = panelId ? parseConversationPanel(panelId) : null
  const { post, notFound, loadFailed, refetch } = useConversationBoardPost(workspaceId, conversationId)
  const unopenable = notFound || loadFailed
  const hiddenConversations = useBoardHiddenConversations(workspaceId)

  const [openReplySignal, setOpenReplySignal] = useState(0)
  useEffect(() => {
    if (!conversationId) return
    const bump = () => {
      if (consumeConversationReplyOpen(workspaceId, conversationId)) setOpenReplySignal((n) => n + 1)
    }
    bump()
    return subscribeConversationReplyOpen(workspaceId, conversationId, bump)
  }, [workspaceId, conversationId])

  const stashParamRow = useStashParamDraftRow(workspaceId)
  const stashParam = stashParamRow?.draftId ?? null
  const replyScope = conversationId ? boardReplyDraftKey(conversationId) : undefined
  const stashOpenedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!stashParam || stashOpenedRef.current === stashParam) return
    if (!replyScope || stashParamRow?.scope !== replyScope) return
    if (stashParamRow.isLoadedForScope) return
    stashOpenedRef.current = stashParam
    setOpenReplySignal((n) => n + 1)
  }, [stashParam, stashParamRow?.scope, stashParamRow?.isLoadedForScope, replyScope])

  const conversationGraph = useConversationGraph(workspaceId)
  const structuralIndex = useStreamStructuralIndex(workspaceId)
  const panelStreamIds = useMemo(() => {
    if (!post) return []
    const branchIds = collectBranchThreadStreamIds({
      conversationId: post.conversation.id,
      memberMessageIds: post.conversation.messageIds,
      index: structuralIndex,
      graph: conversationGraph,
    })
    return [...new Set([post.conversation.streamId, ...(post.streamIds ?? []), ...branchIds])]
  }, [post, structuralIndex, conversationGraph])
  usePanelStreamSubscriptions(panelStreamIds)
  useVisibleStreams(workspaceId, covered ? [] : panelStreamIds)

  useEffect(() => {
    if (covered) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('[contenteditable="true"], input, textarea')) return
      closePanel()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [covered, closePanel])

  const anchorStreamId = post?.conversation.streamId
  const hostStream = useStreamFromStore(workspaceId, anchorStreamId)
  const hostStreamType = hostStream?.type
  const locator = useStreamName(workspaceId, anchorStreamId ?? "", "generic") ?? "Conversation"
  const archived = useEffectiveArchived({
    workspaceId,
    stream: hostStream,
    fallbackArchived: post?.rootArchived === true,
  })
  const archivedReason = conversationArchivedReason(archived)

  const shellPhase = useCoordinatedPhase({ isLoading: !post && !unopenable, isReady: !!post || unopenable })
  useRevealReady(unopenable)
  const skeletonShownRef = useRef<{ conversationId: string | null; shown: boolean }>({ conversationId, shown: false })
  if (skeletonShownRef.current.conversationId !== conversationId) {
    skeletonShownRef.current = { conversationId, shown: false }
  }
  if (shellPhase === "skeleton") skeletonShownRef.current.shown = true

  const headerProps = {
    workspaceId,
    hostStreamType,
    locator,
    isMobile,
  }

  if (post) {
    return (
      <SidePanel className={className} data-editor-zone="panel">
        <FloatingComposerAnchorProvider el={floatingAnchorEl}>
          <ConversationPanelBody
            workspaceId={workspaceId}
            post={post}
            hostStreamType={hostStreamType}
            archivedReason={archivedReason}
            openReplySignal={openReplySignal}
            contentRef={setFloatingAnchorEl}
            skeletonAlreadyVisible={skeletonShownRef.current.shown}
            header={{ ...headerProps, post, isHidden: hiddenConversations.has(post.conversation.id) }}
          />
        </FloatingComposerAnchorProvider>
      </SidePanel>
    )
  }

  let body: React.ReactNode = shellPhase === "skeleton" ? <ConversationRowsSkeleton /> : null
  if (unopenable) {
    body = (
      <Empty className="min-h-[16rem] border-0">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageSquareText />
          </EmptyMedia>
          <EmptyTitle>Couldn't open this conversation</EmptyTitle>
          <EmptyDescription>
            It may have moved or been merged, you may have lost access, or there was a problem loading it.
          </EmptyDescription>
        </EmptyHeader>
        <Button variant="outline" size="sm" onClick={() => refetch()} className="mt-2">
          Try again
        </Button>
      </Empty>
    )
  }

  return (
    <SidePanel className={className} data-editor-zone="panel">
      <ConversationPanelHeader
        {...headerProps}
        post={null}
        isHidden={false}
        runningChipEntries={[]}
        phase={shellPhase}
      />
      <SidePanelContent className="relative flex flex-col">
        <div className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto pt-4">
          <div className={PANEL_ROW_WIDTH_CLASS}>{body}</div>
        </div>
      </SidePanelContent>
    </SidePanel>
  )
}

interface ConversationPanelBodyProps {
  workspaceId: string
  post: BoardViewPost
  hostStreamType: string | undefined
  archivedReason: string | undefined
  openReplySignal: number
  header: Omit<ConversationPanelHeaderProps, "phase" | "runningChipEntries">
  contentRef: (el: HTMLElement | null) => void
  skeletonAlreadyVisible: boolean
}

function ConversationPanelBody({
  workspaceId,
  post,
  hostStreamType,
  archivedReason,
  openReplySignal,
  header,
  contentRef,
  skeletonAlreadyVisible,
}: ConversationPanelBodyProps) {
  const { getActorName } = useActors(workspaceId)
  const currentUserId = useWorkspaceUserId(workspaceId)
  const splitThread = useSplitThread(workspaceId)
  const { conversation } = post
  const {
    value: conversationReadValue,
    markReadSilently,
    setExplicitUnreadListener,
    getReadTruth,
  } = useConversationReadController(workspaceId, conversation.id, conversation.streamId, currentUserId)
  const [searchParams] = useSearchParams()
  const covered = usePaneCovered()
  const { ownsCover } = usePanel()
  const highlightMessageId = ownsCover && !covered ? searchParams.get("m") : null

  const [armed, setArmed] = useState<{ target: ArmBranchTarget; restoreStashedId: string | null; seq: number } | null>(
    null
  )
  const armSeqRef = useRef(0)
  const [focusSeq, setFocusSeq] = useState(0)
  const armBranch = useCallback((target: ArmBranchTarget, restoreStashedId: string | null) => {
    armSeqRef.current += 1
    setArmed({ target, restoreStashedId, seq: armSeqRef.current })
    setFocusSeq((n) => n + 1)
  }, [])
  const prevOpenReplyRef = useRef(openReplySignal)
  useEffect(() => {
    if (openReplySignal === prevOpenReplyRef.current) return
    prevOpenReplyRef.current = openReplySignal
    setFocusSeq((n) => n + 1)
  }, [openReplySignal])

  const conversationGraph = useConversationGraph(workspaceId)
  const graphReady = useConversationGraphReady(workspaceId)
  const structuralIndex = useStreamStructuralIndex(workspaceId)
  const inlineComposer = useInlineBranchComposer({
    workspaceId,
    conversationId: conversation.id,
    memberMessageIds: conversation.messageIds,
    index: structuralIndex,
    graph: conversationGraph,
    onArmBranchReply: armBranch,
    archived: !!archivedReason,
  })
  const { derivePendingBranches, queueExistingBranchReply } = inlineComposer

  const armedReply: ArmedReply | undefined = armed
    ? {
        draftKey: boardBranchReplyDraftKey(armed.target.conversationId),
        title: armed.target.title,
        scheduleTarget: { streamId: armed.target.threadStreamId, conversationId: armed.target.conversationId },
        restoreStashedId: armed.restoreStashedId,
        restoreSignal: armed.seq,
        onSubmit: (input) => queueExistingBranchReply(armed.target.conversationId, armed.target.threadStreamId, input),
        onCancel: () => {
          setArmed(null)
          setFocusSeq((n) => n + 1)
        },
      }
    : undefined

  const {
    openingMessage,
    replies: railReplies,
    totalReplies,
    pendingReplies,
    source,
    events: railEvents,
    messagesById,
    taggedByConversation,
    settlingIds,
    knownMessageIds,
    railCoversMembership,
  } = useBoardCardMessages(post, hostStreamType, {
    branchStreamIds: inlineComposer.branchStreamIds,
    extraDraftPanelIds: inlineComposer.extraDraftPanelIds,
  })

  const incompleteLocally = source === "projection" || railReplies.length < totalReplies
  const {
    data: allMessages,
    isError: backfillFailed,
    refetch: refetchMessages,
  } = useConversationBackfill(workspaceId, conversation.id, {
    enabled: true,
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
  const loadingMore = incompleteLocally && !allMessages && !backfillFailed

  const all = openingMessage ? [openingMessage, ...displayedReplies] : displayedReplies
  const readableRows = all.filter((m) => !m.deletedAt)

  const memberMessageIds = useMemo(() => {
    const set = new Set<string>(conversation.messageIds)
    for (const message of all) set.add(message.id)
    return set
  }, [conversation.messageIds, all])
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

  const { getPanelUrl } = usePanel()
  const occupiedStreamIds = useMemo(() => {
    const set = new Set<string>([conversation.streamId])
    for (const message of all) if (message.streamId) set.add(message.streamId)
    return set
  }, [conversation.streamId, all])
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
      const knownTotal = Math.max(branchMemberIds.length, rows.length)
      return { messages: rows, hiddenCount: Math.max(0, knownTotal - rows.length) }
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
  const provenance = useMemo(
    () =>
      deriveBranchProvenance({
        conversationId: conversation.id,
        anchorStreamId: conversation.streamId,
        index: structuralIndex,
        graph: conversationGraph,
      }),
    [conversation.id, conversation.streamId, structuralIndex, conversationGraph]
  )
  const unreadState = useWorkspaceUnreadState(workspaceId)
  const streamReadStates = useWorkspaceStreamReadStates(workspaceId)
  const readStateResolved = useMemo(() => {
    if (unreadState === undefined) return false
    const decidable = new Set(streamReadStates.map((row) => row.streamId))
    for (const [streamId, count] of Object.entries(unreadState.unreadCounts ?? {})) {
      if (count === 0) decidable.add(streamId)
    }
    for (const message of readableRows) {
      if (!decidable.has(message.streamId ?? conversation.streamId)) return false
    }
    return true
  }, [unreadState, streamReadStates, readableRows, conversation.streamId])
  const panelLoading = (loadingMore && all.length === 0) || !readStateResolved || !graphReady
  const [revealTimedOut, setRevealTimedOut] = useState(false)
  useEffect(() => {
    setRevealTimedOut(false)
    if (!panelLoading) return
    const timer = setTimeout(() => setRevealTimedOut(true), REVEAL_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [conversation.id, panelLoading])
  const revealedRef = useRef<{ conversationId: string; revealed: boolean }>({
    conversationId: conversation.id,
    revealed: false,
  })
  if (revealedRef.current.conversationId !== conversation.id) {
    revealedRef.current = { conversationId: conversation.id, revealed: false }
  }
  if (!panelLoading || revealTimedOut) revealedRef.current.revealed = true
  const revealed = revealedRef.current.revealed
  const ownPhase = useCoordinatedPhase({ isLoading: !revealed, isReady: revealed })
  const stillLoadingPhase: CoordinatedPhase = ownPhase === "skeleton" || skeletonAlreadyVisible ? "skeleton" : "loading"
  const phase: CoordinatedPhase = revealed ? "ready" : stillLoadingPhase

  const baseRows = injectBoardDayDividers(
    buildBranchedBoardRows(
      groupBranches(all, { streams: structuralIndex.streamsById, conversation: { streamId: conversation.streamId } }),
      eventRows,
      branchesByForkMessageId,
      openingMessage?.id
    )
  )
  const renderedMessageIds = new Set<string>()
  for (const row of baseRows) if (row.kind === "message") renderedMessageIds.add(row.message.id)
  const { markerMessageId, unreadCount, isDimmed, dismiss } = useConversationUnreadMarker({
    conversationId: conversation.id,
    rows: readableRows,
    rootStreamId: conversation.streamId,
    rowState: conversationReadValue.state,
    currentUserId,
    readStateResolved,
    renderedMessageIds,
  })
  const markerHeldRef = useRef(false)
  const landingPendingRef = useRef(true)
  const landingTargetMissingRef = useRef(false)
  const rows = injectUnreadDivider(baseRows, markerMessageId, isDimmed)
  const moveToSubtopic = useMoveToSubtopic({
    workspaceId,
    conversation,
    branchesByForkMessageId,
    hasSettlingRows: settlingIds.size > 0,
  })
  const renderMessage = (message: RenderableMessage, continuation: boolean) => {
    const rowStreamId = message.streamId ?? conversation.streamId
    if (message.deletedAt) return <DeletedMessageEvent key={message.id} />
    const canBranch = !structuralIndex.threadsByAnchorId.has(message.id)
    return (
      <MessageItem
        key={message.id}
        workspaceId={workspaceId}
        streamId={rowStreamId}
        message={message}
        authorName={getActorName(message.authorId, message.authorType)}
        currentUserId={currentUserId}
        continuation={continuation}
        conversationId={conversation.id}
        conversationRootStreamId={conversation.streamId}
        isHighlighted={message.id === highlightMessageId}
        surfaceClassName="bg-background px-timeline-gutter"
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
          surfaceClassName={rail ? cn("bg-background border-l-2 px-2 sm:px-3", rail) : "bg-background"}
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
  const lastActiveStreamId = displayedReplies.at(-1)?.streamId ?? conversation.streamId

  const anchor = useFloatingComposerAnchor()
  const anchorEl = anchor?.el ?? null
  const floatingComposerOpen = anchor?.claimantId != null

  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const findRowIndex = useCallback((targetId: string) => findBoardRowIndex(rows, targetId), [rows])
  const findLiveRowIndex = useCallback((targetId: string) => findBoardRowIndex(rowsRef.current, targetId), [])

  const userInteractedAtRef = useRef(0)
  const programmaticScrollAtRef = useRef(0)
  const rowKeys = revealed ? rows.map((row) => row.key) : []

  const {
    listRef,
    scrollerRef,
    registerScroller,
    contentRef: listContentRef,
    shift,
    isScrolledFarFromBottom,
    isInitialSettling,
    isFollowingTailRef,
    scrollToBottom,
    disableAutoScroll,
    handleScroll,
    holdSettleForRestore,
    revealSettle,
    releaseDeferredReveal,
  } = useTimelineScroll({
    rowKeys,
    resetKey: conversation.id,
    landingPendingRef,
    landingTargetMissingRef,
    userInteractedAtRef,
    programmaticScrollAtRef,
    composerHeightVar: FLOATING_COMPOSER_HEIGHT_VAR,
  })
  useRevealReady(revealed && (!isInitialSettling || rows.length === 0))

  const { scrollToMessage, scrollAbortRef } = useScrollToMessage({
    findIndex: findRowIndex,
    findLiveIndex: findLiveRowIndex,
    scrollerRef,
    listRef,
    disableAutoScroll,
    isFollowingTailRef,
    userInteractedAtRef,
    programmaticScrollAtRef,
  })

  const scrollToBottomRef = useRef(scrollToBottom)
  scrollToBottomRef.current = scrollToBottom
  const handleComposerHeightChange = useCallback(
    (_px: number, opts: { initial: boolean }) => {
      if (opts.initial) {
        if (highlightMessageId != null || markerHeldRef.current) return
        scrollToBottomRef.current({ force: true })
      } else {
        requestAnimationFrame(() => scrollToBottomRef.current())
      }
    },
    [highlightMessageId]
  )
  const shellRef = useFloatingComposerHeight({
    anchorEl,
    ownerId: "panel-root",
    active: !floatingComposerOpen && anchorEl != null,
    onHeightChange: handleComposerHeightChange,
  })

  const autoReadRows = readableRows
  useConversationAutoRead({
    containerRef: scrollerRef,
    messages: autoReadRows,
    rootStreamId: conversation.streamId,
    rowState: conversationReadValue.state,
    markRead: markReadSilently,
    registerExplicitUnread: setExplicitUnreadListener,
    getReadTruth,
  })

  const landingTargetId = highlightMessageId ?? markerMessageId
  const landedRef = useRef<{ conversationId: string; key: string | null }>({
    conversationId: conversation.id,
    key: null,
  })
  const landingIntentRef = useRef(highlightMessageId)
  if (landedRef.current.conversationId !== conversation.id) {
    landedRef.current = { conversationId: conversation.id, key: null }
    landingPendingRef.current = true
    userInteractedAtRef.current = 0
    programmaticScrollAtRef.current = 0
  } else if (highlightMessageId != null && highlightMessageId !== landingIntentRef.current) {
    landedRef.current.key = null
    userInteractedAtRef.current = 0
    programmaticScrollAtRef.current = 0
  } else if (highlightMessageId == null && landingIntentRef.current != null && landedRef.current.key != null) {
    landedRef.current.key = landingTargetId
  }
  landingIntentRef.current = highlightMessageId
  markerHeldRef.current = markerMessageId != null
  landingTargetMissingRef.current =
    landingTargetId != null &&
    !backfillFailed &&
    conversation.messageIds.includes(landingTargetId) &&
    findRowIndex(landingTargetId) < 0

  useEffect(() => {
    if (!revealed) return
    if (landingTargetId == null) {
      if (!readStateResolved) return
      landingPendingRef.current = false
      releaseDeferredReveal()
      return
    }
    if (landedRef.current.key === landingTargetId) return
    if (
      !scrollToMessage(landingTargetId, {
        align: highlightMessageId != null ? "center" : "start",
        onFirstSettle: () => {
          landingPendingRef.current = false
          revealSettle()
        },
      })
    ) {
      return
    }
    holdSettleForRestore()
    landedRef.current.key = landingTargetId
  })

  const [markerAboveViewport, setMarkerAboveViewport] = useState(false)
  const syncMarkerPosition = useCallback(() => {
    const container = scrollerRef.current
    if (container == null || markerMessageId == null) {
      setMarkerAboveViewport(false)
      return
    }
    const row = container.querySelector<HTMLElement>(`[data-message-id="${markerMessageId}"]`)
    if (row != null) {
      setMarkerAboveViewport(row.getBoundingClientRect().top < container.getBoundingClientRect().top)
      return
    }
    const list = listRef.current
    if (list == null) {
      setMarkerAboveViewport(false)
      return
    }
    const markerIndex = findRowIndex(markerMessageId)
    let topIndex: number
    try {
      topIndex = list.findItemIndex(list.scrollOffset)
    } catch {
      setMarkerAboveViewport(false)
      return
    }
    setMarkerAboveViewport(markerIndex >= 0 && markerIndex < topIndex)
  }, [markerMessageId, findRowIndex, scrollerRef, listRef])
  useEffect(syncMarkerPosition)
  const handleListScroll = useCallback(() => {
    handleScroll()
    syncMarkerPosition()
  }, [handleScroll, syncMarkerPosition])

  const scrollToMarker = useCallback(() => {
    if (markerMessageId == null) return
    userInteractedAtRef.current = 0
    scrollToMessage(markerMessageId, { align: "start" })
  }, [markerMessageId, scrollToMessage])

  const rowRenderProps: BranchedBoardRowProps = {
    workspaceId,
    renderMessage,
    continueThreadTo: (streamId) => getPanelUrl(streamId),
    onSplitThread: (threadStreamId) => splitThread.mutate({ conversationId: conversation.id, threadStreamId }),
    renderBranchMessage,
    renderBranchTail: archivedReason ? undefined : inlineComposer.renderBranchTail,
    renderAfterMessage: archivedReason ? undefined : inlineComposer.renderAfterMessage,
    onRedirectSession: () => setFocusSeq((n) => n + 1),
  }
  const scrollerItems = revealed
    ? rows.map((row) => ({ key: row.key, node: renderBranchedBoardRow(row, rowRenderProps) }))
    : []
  const hasRenderedContent = useRenderedContentLatch(scrollerItems.length)
  const backfillRetry = backfillFailed ? (
    <button
      type="button"
      onClick={() => void refetchMessages()}
      className="mt-3 block w-fit text-xs text-destructive underline underline-offset-2"
    >
      Couldn't load the full conversation. Retry.
    </button>
  ) : null

  return (
    <ConversationReadProvider value={conversationReadValue}>
      <ConversationPanelHeader {...header} runningChipEntries={runningChipEntries} phase={phase} />
      <SidePanelContent ref={contentRef} className="relative flex flex-col">
        <QuoteReplyProvider disabled={!!archivedReason}>
          {!archivedReason && <TextSelectionQuote streamId={conversation.streamId} containerRef={scrollerRef} />}
          {moveToSubtopic.moveDialog}
          <div className="relative min-h-0 flex-1">
            <VirtualizedScroller
              scrollKey={conversation.id}
              items={scrollerItems}
              registerScroller={registerScroller}
              scrollerRef={scrollerRef}
              listRef={listRef}
              contentRef={listContentRef}
              shift={shift}
              isInitialSettling={isInitialSettling}
              onScroll={handleListScroll}
              startMargin={{
                heightPx: PANEL_TOP_SPACER_PX + (provenance ? PANEL_PROVENANCE_ROW_PX : 0),
                content: provenance ? (
                  <div className={PANEL_ROW_WIDTH_CLASS}>
                    <BranchProvenanceRow conversationId={provenance.parentConversationId} title={provenance.title} />
                  </div>
                ) : undefined,
              }}
              hasRenderedContent={hasRenderedContent}
              style={{ paddingBottom: `calc(var(${FLOATING_COMPOSER_HEIGHT_VAR}, 0px) + 0.75rem)` }}
              itemClassName={PANEL_ROW_WIDTH_CLASS}
              footer={
                <div className={PANEL_ROW_WIDTH_CLASS}>
                  {loadingMore && <span className="mt-3 block text-xs text-muted-foreground">Loading messages…</span>}
                  {backfillRetry}
                </div>
              }
              skeleton={
                <div className="h-full [scrollbar-gutter:stable] overflow-y-auto pt-4">
                  <div className={PANEL_ROW_WIDTH_CLASS}>
                    {phase === "skeleton" && <ConversationRowsSkeleton />}
                    {backfillRetry}
                  </div>
                </div>
              }
            />
          </div>
          {markerMessageId != null && markerAboveViewport && unreadCount > 0 && (
            <div
              className="pointer-events-none absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5"
              style={{ top: "3.5rem" }}
            >
              <Button
                variant="secondary"
                size="sm"
                className="pointer-events-auto gap-1.5 shadow-lg"
                onClick={() => scrollToMarker()}
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>
                  <RollingNumber value={unreadCount} /> new message{unreadCount === 1 ? "" : "s"}
                </span>
              </Button>
              <Button
                variant="secondary"
                size="icon"
                className="pointer-events-auto h-9 w-9 shadow-lg"
                onClick={() => {
                  scrollAbortRef.current?.()
                  dismiss()
                  scrollToBottom({ force: true })
                }}
                aria-label="Dismiss unread marker"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}
          {isScrolledFarFromBottom && (
            <div
              className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2"
              style={{ bottom: `calc(var(${FLOATING_COMPOSER_HEIGHT_VAR}, 0px) + 0.5rem)` }}
            >
              <Button
                variant="secondary"
                size="sm"
                className="pointer-events-auto gap-1.5 shadow-lg"
                onClick={() => scrollToBottom({ force: true })}
              >
                <ArrowDown className="h-3.5 w-3.5" />
                Jump to latest
              </Button>
            </div>
          )}
          <FloatingComposerShell ref={shellRef} hidden={floatingComposerOpen}>
            <BoardReplyComposer
              workspaceId={workspaceId}
              post={post}
              hostStreamType={hostStreamType}
              lastActiveStreamId={lastActiveStreamId}
              openReplySignal={focusSeq}
              alwaysDocked
              armedReply={armedReply}
              disabled={!!archivedReason}
              disabledReason={archivedReason}
            />
          </FloatingComposerShell>
        </QuoteReplyProvider>
      </SidePanelContent>
    </ConversationReadProvider>
  )
}
