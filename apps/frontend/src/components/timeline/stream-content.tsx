import { matchesDeepLinkTarget, splitThreadAnchor } from "@/lib/stream-links"
import { getDraftPromotionEvents } from "@/lib/draft-promotions"
import { memo, useMemo, useEffect, useLayoutEffect, useCallback, useRef, useState, useSyncExternalStore } from "react"
import { createPortal } from "react-dom"
import { useLocation, useNavigationType, useParams, useSearchParams } from "react-router-dom"
import { type VirtualizerHandle } from "virtua"
import { ArrowDown, X, Move, Loader2, Check, Plus } from "lucide-react"
import { cn } from "@/lib/utils"
import { isServerStreamId } from "@/lib/stream-ids"
import { resolveSubagentThreadRun, type SubagentThreadRun } from "@/lib/subagent-display"
import { useQueryClient } from "@tanstack/react-query"
import {
  useEvents,
  useThreadAnchorEvent,
  useStreamSocket,
  useTimelineScroll,
  STREAM_COMPOSER_HEIGHT_VAR,
  readVirtualViewport,
  scrollByScreen,
  useScrollBehavior,
  useStreamBootstrap,
  useWorkspaceUserId,
  useAutoReadAttention,
  useUnreadDivider,
  isDividerReadPast,
  useIsMobile,
  useNewMessageIndicator,
  type NewMessageFlash,
  useStopAgentSession,
  useEditLastMessageTrigger,
  useKeyboardShortcuts,
  useEffectiveArchived,
  streamKeys,
  workspaceKeys,
} from "@/hooks"
import { useSubagentRun } from "@/hooks/use-subagent-run"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { panelIdsOf } from "@/lib/panel-tabs"
import {
  useSocket,
  useCoordinatedLoading,
  useCoordinatedPhase,
  useRevealReady,
  usePreferencesOptional,
  usePanel,
  useCurrentPane,
  isPaneSwitch,
} from "@/contexts"
import { useMessageService } from "@/contexts"
import { orderStreamEvents, useStreamEvents } from "@/stores/stream-store"
import { getAsideState } from "@/stores/aside-store"
import {
  useWorkspaceStreams,
  useWorkspaceStreamsSelect,
  useWorkspaceStreamMembership,
  useWorkspaceStreamReadState,
  useWorkspaceUnreadState,
  type CachedStream,
  type CachedUnreadState,
} from "@/stores/workspace-store"
import { streamHydrationFallback, type CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { createStableSelect } from "@/lib/structural-sharing"
import { resolveFrontierEventId, resolveFrontierSequence } from "@/lib/read-frontier"
import { useReadCommitQueue } from "@/sync/read-commit-queue"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { useUser } from "@/auth"
import { Button } from "@/components/ui/button"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { DraftEmptyState } from "./draft-empty-state"
import { ErrorView } from "@/components/error-view"
import {
  StreamTypes,
  type Stream,
  type StreamEvent,
  type StreamMember,
  type WorkspaceBootstrap,
  type StreamBootstrap,
  type ConversationWithStaleness,
  type DelegationStatusChangedEventPayload,
  type SubagentCreatedEventPayload,
  type SubagentStatusChangedEventPayload,
  type BotAccessStatusChangedEventPayload,
  type DecisionResolvedEventPayload,
  type CallEndedEventPayload,
  type UnreadOpenPosition,
} from "@threahq/types"
import {
  EventList,
  TimelineItemContent,
  timelineRowPropsEqual,
  groupTimelineItems,
  annotateAuthorGroups,
  annotateConversationRows,
  annotateConversationRevivals,
  injectGapItems,
  injectDayDividers,
  itemDayStartMs,
  findFirstMessageId,
  collectCancelledFollowUpIds,
  collectDelegationStatusPatches,
  collectSubagentStatusPatches,
  collectBotAccessStatusPatches,
  collectDecisionStatusPatches,
  collectCallEndedPatches,
  findMessageItemIndex,
  findEventItemIndex,
  findTimelineTargetIndex,
  getTimelineItemKey,
  filterVisibleItems,
  asRenderedTimelineRows,
  mergeDocActivityRuns,
  mergeAgentRunGroups,
  collectDividerAnchorIds,
  OLDER_SKELETON_ITEMS,
  type TimelineItem,
  type TimelineItemRenderContext,
  type TimelineItemContentProps,
  type BatchTimelineState,
} from "./event-list"
import { ConversationOverlayPanel } from "./conversation-overlay/conversation-overlay"
import type { StripItemDetail, TimelineStripSource } from "./conversation-overlay/conversation-strip"
import {
  localDayDate,
  mentionMessageKey,
  stripItemsFromTimeline,
  type StripItem,
  type StripMarkSources,
} from "./conversation-overlay/strip-model"
import {
  useConversationOverlay,
  useConversationOverlayParam,
  type LoadedTimelineMessage,
} from "./conversation-overlay/use-conversation-overlay"
import { useOlderSkeletons } from "./use-older-skeletons"
import { TimelineSkeleton } from "./timeline-skeleton"
import { buildMessageConversationMap } from "./conversation-overlay/model"
import type { ConversationOverlayContext } from "./conversation-overlay/model"
import { MessageConversationProvider } from "./conversation-overlay/message-conversation-context"
import { useConversationMembershipHeal } from "./conversation-overlay/use-conversation-membership-heal"
import {
  conversationMembershipStreamId,
  useConversations,
  useReassignMessagesToConversation,
} from "@/hooks/use-conversations"
import { conversationColor } from "./conversation-overlay/model"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { StreamComposer } from "./stream-composer"
import { StreamDateHeader } from "./stream-date-header"
import { ThreadParentEvent } from "../thread/thread-parent-event"
import { DocBlockQuote } from "../docs/doc-block-quote"
import { EditLastMessageContext } from "./edit-last-message-context"
import { QuoteReplyProvider } from "./quote-reply-context"
import { ConversationReplyProvider } from "./conversation-reply-context"
import { SlotsProvider } from "@/components/slots/context"
import { HostArchivedProvider } from "./host-archived-context"
import { useStreamSlots } from "@/hooks/use-stream-slots"
import { usePaneCovered } from "@/components/panes"
import { TextSelectionQuote } from "./text-selection-quote"
import { StreamSearchBar } from "./stream-search-bar"
import { useStreamSearch } from "@/hooks/use-stream-search"
import { useSearchHighlight } from "@/hooks/use-search-highlight"
import { stripMarkdownToInline } from "@/lib/markdown"
import { getBlockCollapse, useBlockCollapseVersion } from "@/lib/markdown/collapse-cache"
import { useMessageCollapseSettings } from "@/lib/markdown/collapsible-body"
import { createRunFoldStore, foldAuthorRuns, type RunFoldStore } from "./run-fold"
import { localStartOfDayMs } from "@/lib/dates"
import { getPerfCapture } from "@/lib/perf/capture"
import { addStartBatchSelectListener, type BatchSelectIntent } from "@/lib/batch-selection-events"
import { addMarkReadUpToHereListener, addMarkUnreadListener } from "@/lib/mark-read-events"
import { clearTimelineAnchor, loadTimelineAnchor, saveTimelineAnchor } from "@/lib/timeline-anchor-storage"
import { overlayOwnsEscape } from "@/lib/overlay-escape"
import { ReadFrontierContext, type ReadFrontier } from "./read-frontier-context"
import { StreamReadTracker } from "./stream-read-tracker"
import { useReadMessageIds, useStreamInInbox, useUnreadActions } from "@/hooks/use-unread-counts"
import { deepLinkDebug } from "./deep-link-debug"
import { AudioScope } from "@/components/media-player/audio-session"
import { VirtualizedScroller, useRenderedContentLatch } from "./virtualized-scroller"
import {
  useScrollToMessage,
  snapshotTopVisibleRow,
  isHoldCurrent,
  readHold,
  isReflowScroll,
  takeHold,
  UNREAD_MARKER_TOP_GAP_PX,
} from "@/hooks/use-scroll-to-message"
import type { JumpResult } from "@/components/timeline/conversation-overlay/jump"

const THREAD_HIDDEN_EVENT_TYPES = new Set<StreamEvent["eventType"]>(["member_joined", "member_added", "member_left"])

export function isThreadConfirmedEmpty(args: {
  isConfirmedEmpty: boolean
  isResolved: boolean
  serverWindowHiddenOnly: boolean | undefined
}): boolean {
  if (args.isConfirmedEmpty) return true
  if (!args.isResolved) return false
  return args.serverWindowHiddenOnly === true
}

export function holdsOnlyThreadHiddenEvents(events: ReadonlyArray<Pick<StreamEvent, "eventType">>): boolean {
  return events.every((event) => THREAD_HIDDEN_EVENT_TYPES.has(event.eventType))
}

function pickTimelineStream(stream: Stream & { parentMessageId?: string | null }) {
  return {
    id: stream.id,
    type: stream.type,
    slug: stream.slug,
    displayName: stream.displayName,
    visibility: stream.visibility,
    originWorkspaceId: stream.originWorkspaceId,
    disconnectedAt: stream.disconnectedAt,
    parentStreamId: stream.parentStreamId,
    rootStreamId: stream.rootStreamId,
    parentAnchorId: stream.parentAnchorId,
    parentMessageId: stream.parentMessageId,
    archivedAt: stream.archivedAt,
    e2eEnabled: stream.e2eEnabled,
  }
}

function pickTimelineBootstrap(
  bootstrap: CacheReadableStreamBootstrap<"membership" | "readState" | "stream" | "events">,
  includeReadState: boolean
) {
  return {
    membership: bootstrap.membership,
    readState: includeReadState ? bootstrap.readState : undefined,
    archivedAncestor: bootstrap.archivedAncestor,
    stream: pickTimelineStream(bootstrap.stream),
    serverWindowHiddenOnly: holdsOnlyThreadHiddenEvents(bootstrap.events),
  }
}

export type DeepLinkScrollTick = "superseded" | "user-abort" | "deadline" | "active"

export function classifyDeepLinkScrollTick(args: {
  pendingTarget: string | null
  target: string
  userInteractedAt: number
  elapsedMs: number
  deadlineMs: number
}): DeepLinkScrollTick {
  if (args.pendingTarget !== args.target) return "superseded"
  if (args.userInteractedAt > 0) return "user-abort"
  if (args.elapsedMs >= args.deadlineMs) return "deadline"
  return "active"
}

export function shouldStartHighlightClear(args: {
  highlightMessageId: string | null | undefined
  deepLinkTargetLoaded: boolean
  deepLinkGaveUp: boolean
}): boolean {
  if (!args.highlightMessageId) return false
  return args.deepLinkTargetLoaded || args.deepLinkGaveUp
}

export const DEEP_LINK_HOLD_MAX_MS = 600

export const CONVERSATION_LIST_HOLD_MAX_MS = 1000

export function useConversationListHold(args: {
  streamId: string
  enabled: boolean
  streamKnown: boolean
  listPending: boolean
  eventsLoading: boolean
}): boolean {
  const { streamId, eventsLoading } = args
  const [releasedFor, setReleasedFor] = useState<string | null>(null)
  const pending = !args.streamKnown || args.listPending
  if (args.enabled && !pending && releasedFor !== streamId) setReleasedFor(streamId)
  const holding = args.enabled && pending && releasedFor !== streamId
  useEffect(() => {
    if (!holding || eventsLoading) return
    const timer = setTimeout(() => setReleasedFor(streamId), CONVERSATION_LIST_HOLD_MAX_MS)
    return () => clearTimeout(timer)
  }, [holding, eventsLoading, streamId])
  return holding
}

export function useOwnedNavigationCancel(readMark: () => number | string, abandon: () => void) {
  const ownedRef = useRef<{ mark: number | string; supersede: () => void } | null>(null)
  const own = useStableCallback((start: () => Promise<JumpResult>): Promise<JumpResult> => {
    const started = start()
    let supersede = () => {}
    const superseded = new Promise<JumpResult>((resolve) => (supersede = () => resolve("superseded")))
    const owned = { mark: readMark(), supersede }
    ownedRef.current = owned
    const settle = () => {
      if (ownedRef.current === owned) ownedRef.current = null
    }
    started.then(settle, settle)
    return Promise.race([started, superseded])
  })
  const cancel = useStableCallback(() => {
    const owned = ownedRef.current
    ownedRef.current = null
    if (!owned || owned.mark !== readMark()) return
    abandon()
    owned.supersede()
  })
  return { own, cancel }
}

const STREAM_HEADER_SPACER_PX = 12
const STREAM_HEADER_SPACER_SM_PX = 24
const BAR_TOP_SPACER_PX = 44

export function shouldHoldForDeepLink(args: {
  highlightMessageId: string | null | undefined
  deepLinkTargetLoaded: boolean
  deepLinkGaveUp: boolean
  holdExpired: boolean
  isLoading: boolean
  isConfirmedEmpty: boolean
  hasEvents: boolean
}): boolean {
  if (!args.highlightMessageId || args.deepLinkTargetLoaded || args.deepLinkGaveUp || args.holdExpired) {
    return false
  }
  return !args.isLoading && !args.isConfirmedEmpty && args.hasEvents
}

export function canActOnDeepLinkNavigation<T extends string>(args: {
  highlightMessageId: T | null | undefined
  isLoading: boolean
  isDraft: boolean
  hasEvents: boolean
}): args is { highlightMessageId: T; isLoading: boolean; isDraft: boolean; hasEvents: boolean } {
  if (!args.highlightMessageId || args.isLoading || args.isDraft) return false
  return args.hasEvents
}

export const EDGE_PREFETCH_PX = 1500

const NO_STRIP_ITEMS: readonly StripItem[] = []

function describeTimelineRow(item: TimelineItem | undefined): StripItemDetail | null {
  if (item?.type !== "event") return null
  const payload = item.event.payload as { contentMarkdown?: string } | undefined
  return {
    actorId: item.event.actorId,
    actorType: item.event.actorType,
    markdown: payload?.contentMarkdown ?? "",
    createdAt: item.event.createdAt,
  }
}

export function computeScrollEdges(args: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  prefetchPx: number
}): { reachedStart: boolean; reachedEnd: boolean } {
  const { scrollTop, scrollHeight, clientHeight, prefetchPx } = args
  return {
    reachedStart: scrollTop <= prefetchPx,
    reachedEnd: scrollHeight - scrollTop - clientHeight <= prefetchPx,
  }
}

export function shouldPrefetchOlderHistory(args: {
  followingLiveTail: boolean
  scrollerScrollable: boolean
  hasOlderEvents: boolean
  isFetchingOlder: boolean
}): boolean {
  if (!args.hasOlderEvents || args.isFetchingOlder) return false
  return !(args.followingLiveTail && args.scrollerScrollable)
}

export function shouldRunEdgePagination(args: {
  scrollRefineActive: boolean
  isJumpMode: boolean
  userInteractedAt: number
}): boolean {
  if (args.scrollRefineActive) return false
  if (args.isJumpMode && args.userInteractedAt <= 0) return false
  return true
}

export function resolveDateJumpAnchor(args: {
  events: Array<Pick<StreamEvent, "eventType" | "createdAt" | "payload">>
  targetDayMs: number
  hasOlderEvents: boolean
  hasNewerEvents: boolean
}): string | null {
  const { events, targetDayMs, hasOlderEvents, hasNewerEvents } = args
  let lastMessage: Pick<StreamEvent, "payload"> | null = null
  for (const event of events) {
    if (event.eventType !== "message_created" && event.eventType !== "companion_response") continue
    if (localStartOfDayMs(new Date(event.createdAt)) >= targetDayMs) {
      if (!lastMessage && hasOlderEvents) return null
      return (event.payload as { messageId?: string })?.messageId ?? null
    }
    lastMessage = event
  }
  if (!lastMessage || hasNewerEvents) return null
  return (lastMessage.payload as { messageId?: string })?.messageId ?? null
}

export const CHROME_MIN_STRIP_PX = 160

export function isChromeStripCollapsed(scrollerClientHeightPx: number, composerHeightPx: number): boolean {
  return scrollerClientHeightPx - composerHeightPx < CHROME_MIN_STRIP_PX
}

export function isTypingChromeHidden(stripCollapsed: boolean, mobileComposerTyping: boolean): boolean {
  return stripCollapsed || mobileComposerTyping
}

export function shouldAutoMarkRead(args: {
  isDraft: boolean
  isLoading: boolean
  isJumpMode: boolean
  settledAtBottom: boolean
  paneCovered: boolean
  revealed: boolean
}): boolean {
  return (
    !args.isDraft && !args.isLoading && !args.isJumpMode && args.settledAtBottom && !args.paneCovered && args.revealed
  )
}

export type StreamLanding =
  | { kind: "deep-link" }
  | { kind: "owned" }
  | { kind: "restore"; targetId: string; offsetPx: number }
  | { kind: "marker"; dividerEventId: string }
  | { kind: "tail" }

export function resolveStreamLanding(args: {
  hasDeepLink: boolean
  isJumpMode: boolean
  userInteractedAt: number
  isLoading: boolean
  hasItems: boolean
  isPushNavigation: boolean
  anchor: { targetId: string; offsetPx: number } | null
  anchorInWindow: boolean
  unreadOpenPosition: UnreadOpenPosition | null
  readStateResolved: boolean
  dividerEventId: string | undefined
}): "wait" | StreamLanding {
  if (args.hasDeepLink || args.isJumpMode) return { kind: "deep-link" }
  if (args.userInteractedAt > 0) return { kind: "owned" }
  if (args.isLoading || !args.hasItems) return "wait"
  if (!args.isPushNavigation && args.anchor !== null && args.anchorInWindow) {
    return { kind: "restore", targetId: args.anchor.targetId, offsetPx: args.anchor.offsetPx }
  }
  if (args.unreadOpenPosition === null) return "wait"
  if (args.unreadOpenPosition === "marker") {
    if (!args.readStateResolved) return "wait"
    if (args.dividerEventId) return { kind: "marker", dividerEventId: args.dividerEventId }
  }
  return { kind: "tail" }
}

function timeDerive<T>(compute: () => T): T {
  const stopDerive = getPerfCapture().time("timeline.derive")
  try {
    return compute()
  } finally {
    stopDerive()
  }
}

interface StreamContentProps {
  workspaceId: string
  streamId: string
  highlightMessageId?: string | null
  isDraft?: boolean
  stream?: Stream
  autoFocus?: boolean
  emptyState?: React.ReactNode
}

export function StreamContent({
  workspaceId,
  streamId,
  highlightMessageId,
  isDraft = false,
  stream: streamFromProps,
  autoFocus,
  emptyState,
}: StreamContentProps) {
  const [, setSearchParams] = useSearchParams()
  const { streamId: routeStreamId } = useParams<{ streamId: string }>()
  const isPageStream = routeStreamId === undefined || routeStreamId === streamId
  const { layout: panelLayout } = usePanel()
  const currentPane = useCurrentPane()
  const isCurrentPane =
    currentPane === null || currentPane === streamId || (isPageStream && !isServerStreamId(currentPane))
  const location = useLocation()
  const navigationType = useNavigationType()
  const messageService = useMessageService()
  const jumpTriggeredKeyRef = useRef<string | null>(null)
  const [deepLinkGaveUp, setDeepLinkGaveUp] = useState(false)
  const [deepLinkHoldExpired, setDeepLinkHoldExpired] = useState(false)
  const user = useUser()
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [mobileComposerTyping, setMobileComposerTyping] = useState(false)
  const [isSearchNavigating, setIsSearchNavigating] = useState(false)
  const searchNavVersionRef = useRef(0)
  const searchNavTargetRef = useRef<string | null>(null)
  const searchNavPhaseRef = useRef<"idle" | "fetching" | "swapped">("idle")
  const searchNavGenRef = useRef(0)
  const [batchMode, setBatchMode] = useState(false)
  const [batchIntent, setBatchIntent] = useState<BatchSelectIntent>("moveToThread")
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set())
  const [hoveredBatchTargetId, setHoveredBatchTargetId] = useState<string | null>(null)
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number } | null>(null)
  const [moveAttempt, setMoveAttempt] = useState<{
    targetMessageId: string
    messageIds: string[]
    leaseKey: string | null
  } | null>(null)
  const [isMoveConfirming, setIsMoveConfirming] = useState(false)
  const moveAttemptTokenRef = useRef(0)
  const suppressNextBatchClickRef = useRef(false)
  const suppressNextBatchClickTimerRef = useRef<number | null>(null)
  const batchPointerRef = useRef<{
    id: number
    messageId: string
    x: number
    y: number
    dragging: boolean
    wasSelected: boolean
  } | null>(null)

  const selectStream = useCallback(
    (streams: CachedStream[]) => {
      const row = streams.find((candidate) => candidate.id === streamId)
      return row ? pickTimelineStream(row) : undefined
    },
    [streamId]
  )
  const idbStream = useWorkspaceStreamsSelect(workspaceId, selectStream)

  const currentWorkspaceUserId = useWorkspaceUserId(workspaceId)
  const idbMembership = useWorkspaceStreamMembership(workspaceId, streamId, currentWorkspaceUserId)
  const idbReadState = useWorkspaceStreamReadState(workspaceId, streamId)
  const hasIdbReadState = idbReadState !== undefined
  const selectBootstrap = useMemo(
    () =>
      streamHydrationFallback(
        ["membership", "readState", "stream", "events"],
        createStableSelect(
          (bootstrap: CacheReadableStreamBootstrap<"membership" | "readState" | "stream" | "events">) =>
            pickTimelineBootstrap(bootstrap, !hasIdbReadState)
        )
      ),
    [workspaceId, streamId, hasIdbReadState]
  )
  const { data: bootstrap } = useStreamBootstrap(workspaceId, streamId, {
    enabled: !isDraft && (!idbStream || !idbMembership),
    select: selectBootstrap,
  })
  const membership = idbMembership ?? bootstrap?.membership
  const bootstrapReadState = useMemo(() => {
    const rs = bootstrap?.readState
    if (rs) return rs
    if (rs === null) return { lastReadEventId: null, lastReadSequence: null, lastReadAt: null }
    return undefined
  }, [bootstrap?.readState])
  const lastReadEventId = resolveFrontierEventId(idbReadState ?? bootstrapReadState)
  const frontierSequence = resolveFrontierSequence(idbReadState ?? bootstrapReadState)

  const stream = streamFromProps ?? idbStream ?? bootstrap?.stream
  const isThread = stream?.type === StreamTypes.THREAD
  const isSharedCopy = !!stream?.originWorkspaceId
  const { ancestorArchived, isArchived } = useEffectiveArchived({
    workspaceId,
    stream,
    fallbackArchived: bootstrap?.archivedAncestor,
  })

  const supportsConversationOverlay =
    !isDraft && (stream?.type === StreamTypes.CHANNEL || stream?.type === StreamTypes.DM)
  const { on: conversationOverlayRequested, setOn: setConversationOverlayOn } = useConversationOverlayParam(streamId)
  const conversationOverlayActive = supportsConversationOverlay && conversationOverlayRequested

  const membershipStreamId = isDraft ? null : conversationMembershipStreamId(stream)
  const conversationMembershipEnabled = membershipStreamId !== null
  const {
    conversations: streamConversations,
    listPending: conversationListPending,
    refetch: refetchStreamConversations,
  } = useConversations(workspaceId, membershipStreamId ?? "", { enabled: conversationMembershipEnabled })
  const conversationIdByMessageId = useMemo(
    () => buildMessageConversationMap(streamConversations),
    [streamConversations]
  )
  const settlingMessageIds = useMemo(
    () => new Set(streamConversations.flatMap((conversation) => conversation.settlingMessageIds)),
    [streamConversations]
  )
  const parentStreamId = stream?.parentStreamId
  const threadAnchorId = stream ? (stream.parentAnchorId ?? idbStream?.parentMessageId ?? null) : null
  const { blockId: blockAnchorId, eventAnchorId: anchorId } = splitThreadAnchor(threadAnchorId)
  const parentCachedEvents = useStreamEvents(workspaceId, parentStreamId ?? undefined)
  const cachedAnchorEvent = useMemo(() => {
    if (!isThread || !parentStreamId || !anchorId || !parentCachedEvents) return null
    return parentCachedEvents.find((event) => matchesDeepLinkTarget(event, anchorId))
  }, [isThread, parentStreamId, anchorId, parentCachedEvents])

  const { data: parentEvents } = useStreamBootstrap(workspaceId, parentStreamId!, {
    enabled: !isDraft && isThread && !!parentStreamId && !!anchorId && !cachedAnchorEvent,
    select: streamHydrationFallback(["events"], (bootstrap) => bootstrap.events),
  })

  const localAnchorEvent = useMemo(() => {
    if (!isThread || !parentStreamId || !anchorId) return null
    if (cachedAnchorEvent) return cachedAnchorEvent as unknown as StreamEvent
    return parentEvents?.find((event) => matchesDeepLinkTarget(event, anchorId)) ?? null
  }, [cachedAnchorEvent, isThread, parentStreamId, anchorId, parentEvents])
  const { event: anchorEvent } = useThreadAnchorEvent(
    workspaceId,
    isThread ? parentStreamId : null,
    anchorId,
    localAnchorEvent
  )

  const subagentAnchorPayload = useMemo<SubagentCreatedEventPayload | null>(
    () =>
      isThread && anchorEvent?.eventType === "subagent:created"
        ? (anchorEvent.payload as SubagentCreatedEventPayload)
        : null,
    [isThread, anchorEvent]
  )

  const subagentStatusPatchEvent = useMemo(() => {
    if (!subagentAnchorPayload) return undefined
    const matching = (parentCachedEvents ?? []).filter(
      (event) =>
        event.eventType === "subagent:status_changed" &&
        (event.payload as SubagentStatusChangedEventPayload).subagentId === subagentAnchorPayload.subagentId
    )
    return orderStreamEvents(matching).at(-1)
  }, [subagentAnchorPayload, parentCachedEvents])

  const { data: subagentRunFallback } = useSubagentRun(workspaceId, subagentAnchorPayload?.subagentId ?? null, {
    enabled: !!subagentAnchorPayload && !subagentStatusPatchEvent,
  })

  const subagentSettledStatus =
    (subagentStatusPatchEvent?.payload as SubagentStatusChangedEventPayload | undefined)?.status ??
    subagentRunFallback?.status
  const subagentSettledAt = subagentStatusPatchEvent?.createdAt ?? subagentRunFallback?.statusChangedAt ?? undefined

  const subagentThreadRun = useMemo<SubagentThreadRun | null>(() => {
    if (!subagentAnchorPayload || !anchorEvent) return null
    return resolveSubagentThreadRun({
      card: { createdAt: anchorEvent.createdAt, payload: subagentAnchorPayload },
      orderedPatches:
        subagentSettledStatus && subagentSettledAt ? [{ at: subagentSettledAt, status: subagentSettledStatus }] : [],
    })
  }, [subagentAnchorPayload, anchorEvent, subagentSettledStatus, subagentSettledAt])

  const subagentThreadParentPatches = useMemo(() => {
    const patches = new Map<string, StreamEvent>()
    if (subagentAnchorPayload && subagentStatusPatchEvent) {
      patches.set(subagentAnchorPayload.subagentId, subagentStatusPatchEvent as unknown as StreamEvent)
    }
    return patches
  }, [subagentAnchorPayload, subagentStatusPatchEvent])

  useStreamSocket(workspaceId, streamId, { enabled: !isDraft })
  useStreamSocket(workspaceId, parentStreamId ?? "", {
    enabled: !isDraft && !!subagentAnchorPayload && !!parentStreamId,
  })

  const {
    events,
    holes,
    isLoading: eventsLoading,
    isConfirmedEmpty,
    isResolved,
    error,
    fetchOlderEvents,
    hasOlderEvents,
    hasOlderEventsKnown,
    isFetchingOlder,
    fetchNewerEvents,
    hasNewerEvents,
    isFetchingNewer,
    jumpToEvent,
    jumpToEventByDate,
    exitJumpMode,
    cancelPendingJump,
    currentJumpGeneration,
    isJumpMode,
  } = useEvents(workspaceId, streamId, { enabled: !isDraft, loadAll: isThread })

  const loadedTimelineMessages = useMemo(() => {
    if (!conversationOverlayActive) return undefined
    const loaded: LoadedTimelineMessage[] = []
    for (const event of events) {
      if (event.eventType !== "message_created") continue
      const messageId = (event.payload as { messageId?: string })?.messageId
      if (messageId) loaded.push({ messageId, createdAt: event.createdAt })
    }
    return loaded
  }, [events, conversationOverlayActive])
  const {
    context: conversationOverlay,
    inViewConversations,
    list: conversationOverlayList,
  } = useConversationOverlay({
    workspaceId,
    streamId,
    enabled: conversationOverlayActive,
    loadedMessages: loadedTimelineMessages,
  })
  const activeConversationOverlay = batchMode && batchIntent === "moveToThread" ? undefined : conversationOverlay

  const holdForConversationList = useConversationListHold({
    streamId,
    enabled: !isDraft && !error,
    streamKnown: !!stream,
    listPending: conversationListPending && !isConfirmedEmpty,
    eventsLoading,
  })
  const isLoading = eventsLoading || holdForConversationList

  const ownLatestMessageId = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event.eventType !== "message_created" || event.actorId !== currentWorkspaceUserId) continue
      if (event.id.startsWith("temp_")) continue
      return (event.payload as { messageId?: string })?.messageId ?? null
    }
    return null
  }, [events, currentWorkspaceUserId])
  useConversationMembershipHeal({
    enabled: conversationMembershipEnabled,
    latestOwnMessageId: ownLatestMessageId,
    conversationIdByMessageId,
    refetch: refetchStreamConversations,
  })

  const currentSlots = useStreamSlots(workspaceId, streamId)
  const parentSlots = useStreamSlots(workspaceId, isThread ? parentStreamId : null)
  const mergedSlots = useMemo(() => ({ ...parentSlots, ...currentSlots }), [parentSlots, currentSlots])

  const draftPendingEvents = useStreamEvents(workspaceId, isDraft ? streamId : undefined)
  const hasDraftPendingEvents = isDraft && draftPendingEvents && draftPendingEvents.length > 0

  const editLastMessageCtx = useEditLastMessageTrigger(events, currentWorkspaceUserId)

  const isChannel = stream?.type === StreamTypes.CHANNEL

  const streamSearch = useStreamSearch({
    workspaceId,
    streamId,
    e2eEnabled: stream?.e2eEnabled === true,
    userId: currentWorkspaceUserId,
  })
  const clearSearch = streamSearch.clear
  const openOrFocusSearch = useCallback(() => {
    if (isSearchOpen) {
      streamSearch.focus()
    } else {
      setIsSearchOpen(true)
    }
  }, [isSearchOpen, streamSearch])

  useKeyboardShortcuts(
    {
      searchInStream: openOrFocusSearch,
    },
    !isDraft && isCurrentPane
  )

  useEffect(() => {
    if (isDraft) return

    const onOpenSearch = (event: Event) => {
      const target = (event as CustomEvent<{ streamId?: string } | null>).detail?.streamId
      if (target ? target === streamId : isCurrentPane) openOrFocusSearch()
    }
    document.addEventListener("threa:open-stream-search", onOpenSearch)
    return () => {
      document.removeEventListener("threa:open-stream-search", onOpenSearch)
    }
  }, [isDraft, isCurrentPane, streamId, openOrFocusSearch])

  const handleSearchClose = useCallback(() => {
    setIsSearchOpen(false)
    if (searchNavPhaseRef.current === "fetching") {
      cancelPendingJump(searchNavGenRef.current)
      if (pendingScrollTarget.current && pendingScrollTarget.current === searchNavTargetRef.current) {
        pendingScrollTarget.current = null
      }
    }
    searchNavPhaseRef.current = "idle"
    searchNavVersionRef.current++
    setIsSearchNavigating(false)
    clearSearch()
  }, [clearSearch, cancelPendingJump])

  useEffect(() => {
    if (!isSearchOpen) return

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable

      if (event.key === "Escape" && !isInput) {
        handleSearchClose()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isSearchOpen, handleSearchClose])

  const displayEvents = useMemo(() => {
    if (!isThread) return events
    return orderStreamEvents(
      events.filter((event) => !THREAD_HIDDEN_EVENT_TYPES.has(event.eventType)),
      (a, b) => {
        const timeDelta = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        if (timeDelta !== 0) return timeDelta
        return a.id.localeCompare(b.id)
      }
    )
  }, [events, isThread])

  const threadReplyCount = useMemo(
    () =>
      displayEvents.filter((event) => {
        if (event.eventType !== "message_created") return false
        return !(event.payload as { deletedAt?: string }).deletedAt
      }).length,
    [displayEvents]
  )

  const conversationsById = useMemo(() => {
    const map = new Map<string, ConversationWithStaleness>()
    for (const conversation of streamConversations) map.set(conversation.id, conversation)
    return map
  }, [streamConversations])
  const conversationOverlayModel = conversationOverlay?.model
  const timelineItems = useMemo(
    () =>
      timeDerive(() => {
        let items = annotateAuthorGroups(groupTimelineItems(displayEvents, currentWorkspaceUserId ?? undefined))
        if (conversationOverlayModel && conversationOverlayModel.conversations.length > 0) {
          items = annotateConversationRows(items, conversationOverlayModel)
        }
        if (supportsConversationOverlay) {
          items = annotateConversationRevivals(items, conversationIdByMessageId, conversationsById, settlingMessageIds)
        }
        return injectGapItems(items, holes)
      }),
    [
      displayEvents,
      currentWorkspaceUserId,
      holes,
      conversationOverlayModel,
      supportsConversationOverlay,
      conversationIdByMessageId,
      conversationsById,
      settlingMessageIds,
    ]
  )

  const messageEventMeta = useMemo(
    () =>
      timeDerive(() => {
        const meta = new Map<string, { order: number; content: string }>()
        let order = 0
        for (const event of displayEvents) {
          if (event.eventType !== "message_created") continue
          const payload = event.payload as { messageId?: string; contentMarkdown?: string; deletedAt?: string }
          if (!payload.messageId || payload.deletedAt) continue
          meta.set(payload.messageId, { order: order++, content: payload.contentMarkdown ?? "" })
        }
        return meta
      }),
    [displayEvents]
  )

  const selectedOrderFloor = useMemo(() => {
    let min: number | null = null
    for (const messageId of selectedMessageIds) {
      const order = messageEventMeta.get(messageId)?.order
      if (order === undefined) continue
      min = min === null || order < min ? order : min
    }
    return min
  }, [messageEventMeta, selectedMessageIds])

  const invalidBatchTargetIds = useMemo(() => {
    const invalid = new Set<string>()
    if (!batchMode || !dragGhost || selectedOrderFloor === null) return invalid
    for (const [messageId, meta] of messageEventMeta) {
      if (selectedMessageIds.has(messageId) || meta.order >= selectedOrderFloor) {
        invalid.add(messageId)
      }
    }
    return invalid
  }, [batchMode, dragGhost, messageEventMeta, selectedMessageIds, selectedOrderFloor])

  const isValidBatchTarget = useCallback(
    (messageId: string | null) => {
      if (!messageId || selectedOrderFloor === null) return false
      const meta = messageEventMeta.get(messageId)
      return !!meta && !selectedMessageIds.has(messageId) && meta.order < selectedOrderFloor
    },
    [messageEventMeta, selectedMessageIds, selectedOrderFloor]
  )

  const startBatchSelect = useCallback(
    (intent: BatchSelectIntent, preselectedMessageId?: string) => {
      setBatchMode(true)
      setBatchIntent(intent)
      setSelectedMessageIds(preselectedMessageId ? new Set([preselectedMessageId]) : new Set())
      setHoveredBatchTargetId(null)
      setDragGhost(null)
      handleSearchClose()
    },
    [handleSearchClose]
  )

  const toggleBatchMessage = useCallback((messageId: string) => {
    setSelectedMessageIds((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) {
        next.delete(messageId)
      } else {
        next.add(messageId)
      }
      return next
    })
  }, [])

  const cancelBatchMode = useCallback(() => {
    setBatchMode(false)
    setSelectedMessageIds(new Set())
    setHoveredBatchTargetId(null)
    setDragGhost(null)
    moveAttemptTokenRef.current += 1
    setMoveAttempt(null)
    batchPointerRef.current = null
    suppressNextBatchClickRef.current = false
    if (suppressNextBatchClickTimerRef.current !== null) {
      window.clearTimeout(suppressNextBatchClickTimerRef.current)
      suppressNextBatchClickTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return addStartBatchSelectListener((detail) => {
      if (detail.streamId !== streamId) return
      startBatchSelect(detail.intent, detail.preselectedMessageId)
    })
  }, [startBatchSelect, streamId])

  useEffect(() => {
    cancelBatchMode()
    suppressNextBatchClickRef.current = false
  }, [streamId, cancelBatchMode])

  const batchState = useMemo<BatchTimelineState | undefined>(
    () => ({
      enabled: batchMode,
      dragSelect: batchIntent === "moveToThread",
      selectedMessageIds,
      invalidTargetIds: invalidBatchTargetIds,
      hoveredTargetId: hoveredBatchTargetId,
      onToggleMessage: toggleBatchMessage,
    }),
    [batchMode, batchIntent, selectedMessageIds, invalidBatchTargetIds, hoveredBatchTargetId, toggleBatchMessage]
  )

  const findMessageIdFromPoint = useCallback((x: number, y: number) => {
    const element = document.elementFromPoint(x, y)
    return element?.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ?? null
  }, [])

  const dropBatchOnTarget = useCallback(
    async (targetMessageId: string) => {
      const messageIds = Array.from(selectedMessageIds)
      if (messageIds.length === 0 || moveAttempt) return
      const token = ++moveAttemptTokenRef.current
      setMoveAttempt({ targetMessageId, messageIds, leaseKey: null })
      try {
        const validation = await messageService.validateMoveToThread(workspaceId, {
          sourceStreamId: streamId,
          targetMessageId,
          messageIds,
        })
        if (moveAttemptTokenRef.current !== token) return
        setMoveAttempt((prev) => (prev ? { ...prev, leaseKey: validation.leaseKey } : null))
      } catch (error) {
        if (moveAttemptTokenRef.current !== token) return
        console.error("validateMoveToThread failed", { error, streamId, targetMessageId, messageIds })
        toast.error(error instanceof Error ? error.message : "Could not validate this move")
        setMoveAttempt(null)
      }
    },
    [messageService, moveAttempt, selectedMessageIds, streamId, workspaceId]
  )

  const confirmPendingMove = useCallback(async () => {
    if (!moveAttempt?.leaseKey || isMoveConfirming) return
    const { targetMessageId, messageIds, leaseKey } = moveAttempt
    setIsMoveConfirming(true)
    try {
      await messageService.moveToThread(workspaceId, {
        sourceStreamId: streamId,
        targetMessageId,
        messageIds,
        leaseKey,
      })
      cancelBatchMode()
    } catch (error) {
      console.error("moveToThread failed", { error, streamId, moveAttempt })
      toast.error(error instanceof Error ? error.message : "Could not move messages")
    } finally {
      setIsMoveConfirming(false)
    }
  }, [cancelBatchMode, isMoveConfirming, messageService, moveAttempt, streamId, workspaceId])

  const closePendingMove = useCallback(() => {
    if (isMoveConfirming) return
    moveAttemptTokenRef.current += 1
    setMoveAttempt(null)
  }, [isMoveConfirming])

  const reassignMessages = useReassignMessagesToConversation(workspaceId, streamId)
  const [isSplitting, setIsSplitting] = useState(false)
  const runSplit = useCallback(
    (targetConversationId: string | null) => {
      const messageIds = Array.from(selectedMessageIds)
      if (messageIds.length === 0 || isSplitting) return
      setIsSplitting(true)
      reassignMessages.mutate(
        { messageIds, targetConversationId },
        {
          onSuccess: () => cancelBatchMode(),
          onError: (error) =>
            toast.error(error instanceof Error ? error.message : "Couldn't move the selected messages"),
          onSettled: () => setIsSplitting(false),
        }
      )
    },
    [cancelBatchMode, isSplitting, reassignMessages, selectedMessageIds]
  )

  let movePhase: MovePhase
  if (isMoveConfirming) {
    movePhase = "moving"
  } else if (moveAttempt?.leaseKey) {
    movePhase = "validated"
  } else {
    movePhase = "validating"
  }
  const moveDialogOpen = !!moveAttempt
  const [moveDialogMounted, setMoveDialogMounted] = useState(moveDialogOpen)
  if (moveDialogOpen && !moveDialogMounted) setMoveDialogMounted(true)
  const moveMessageCount = moveAttempt?.messageIds.length ?? 0
  const moveMessageCountLabel = `${moveMessageCount} selected message${moveMessageCount === 1 ? "" : "s"}`

  const batchPointerHandlers =
    batchMode && batchIntent === "moveToThread"
      ? {
          onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
            const target = event.target as HTMLElement
            if (target.closest("[data-batch-control]")) return
            const messageId = target.closest<HTMLElement>("[data-message-id]")?.dataset.messageId
            if (!messageId) return
            event.preventDefault()
            batchPointerRef.current = {
              id: event.pointerId,
              messageId,
              x: event.clientX,
              y: event.clientY,
              dragging: false,
              wasSelected: selectedMessageIds.has(messageId),
            }
            if (!selectedMessageIds.has(messageId)) {
              setSelectedMessageIds((prev) => new Set(prev).add(messageId))
            }
          },
          onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
            const pointer = batchPointerRef.current
            if (!pointer || pointer.id !== event.pointerId) return
            const distance = Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y)
            if (!pointer.dragging && distance < 6) return
            event.preventDefault()
            if (!pointer.dragging && !selectedMessageIds.has(pointer.messageId)) {
              setSelectedMessageIds((prev) => new Set(prev).add(pointer.messageId))
            }
            pointer.dragging = true
            setDragGhost({ x: event.clientX, y: event.clientY })
            const targetId = findMessageIdFromPoint(event.clientX, event.clientY)
            const validTargetId = isValidBatchTarget(targetId) ? targetId : null
            setHoveredBatchTargetId((previous) => {
              if (previous !== validTargetId && validTargetId && "vibrate" in navigator) {
                navigator.vibrate?.(10)
              }
              return validTargetId
            })
          },
          onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
            const pointer = batchPointerRef.current
            if (!pointer || pointer.id !== event.pointerId) return
            event.preventDefault()
            suppressNextBatchClickRef.current = true
            if (suppressNextBatchClickTimerRef.current !== null) {
              window.clearTimeout(suppressNextBatchClickTimerRef.current)
            }
            suppressNextBatchClickTimerRef.current = window.setTimeout(() => {
              suppressNextBatchClickRef.current = false
              suppressNextBatchClickTimerRef.current = null
            }, 350)
            const targetId = hoveredBatchTargetId
            const wasDragging = pointer.dragging
            batchPointerRef.current = null
            setDragGhost(null)
            setHoveredBatchTargetId(null)
            if (!wasDragging) {
              setSelectedMessageIds((prev) => {
                const next = new Set(prev)
                if (pointer.wasSelected) {
                  next.delete(pointer.messageId)
                } else {
                  next.add(pointer.messageId)
                }
                return next
              })
              return
            }
            if (wasDragging && targetId && isValidBatchTarget(targetId)) {
              void dropBatchOnTarget(targetId)
            }
          },
          onPointerCancel: () => {
            batchPointerRef.current = null
            setDragGhost(null)
            setHoveredBatchTargetId(null)
            suppressNextBatchClickRef.current = false
            if (suppressNextBatchClickTimerRef.current !== null) {
              window.clearTimeout(suppressNextBatchClickTimerRef.current)
              suppressNextBatchClickTimerRef.current = null
            }
          },
          onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
            if (!suppressNextBatchClickRef.current) return
            suppressNextBatchClickRef.current = false
            event.preventDefault()
            event.stopPropagation()
          },
        }
      : undefined

  const draftTimelineItems = useMemo(
    () => (hasDraftPendingEvents ? annotateAuthorGroups(groupTimelineItems(draftPendingEvents!, user?.id)) : []),
    [hasDraftPendingEvents, draftPendingEvents, user?.id]
  )

  const useVirtualized = !isThread

  const { showSkeletons: showOlderSkeletons, prependLanded: olderPrependLanded } = useOlderSkeletons({
    oldestEventId: events.length > 0 ? events[0].id : null,
    isFetchingOlder,
    enabled: useVirtualized,
  })

  const runFoldRef = useRef<{ streamId: string; store: RunFoldStore } | null>(null)
  if (runFoldRef.current?.streamId !== streamId) {
    runFoldRef.current = { streamId, store: createRunFoldStore() }
  }
  const runFoldStore = runFoldRef.current.store
  const runFoldVersion = useSyncExternalStore(runFoldStore.subscribe, runFoldStore.getVersion)
  const blockCollapseVersion = useBlockCollapseVersion()
  const messageCollapse = useMessageCollapseSettings()
  const foldRuns = useVirtualized && !batchMode && !activeConversationOverlay
  const revealMessageId = streamSearch.activeMessageId ?? highlightMessageId
  const restoreAnchorId = useMemo(
    () => (useVirtualized ? loadTimelineAnchor(workspaceId, streamId)?.targetId : undefined),
    [workspaceId, streamId, useVirtualized]
  )

  const visibleItems = useMemo(
    () =>
      timeDerive(() => {
        const filtered = mergeAgentRunGroups(
          mergeDocActivityRuns(useVirtualized ? filterVisibleItems(timelineItems, isChannel) : timelineItems),
          { frontierSequence }
        )
        const folded = foldRuns
          ? foldAuthorRuns(filtered, {
              store: runFoldStore,
              collapseAtHeight: messageCollapse.collapseAtHeight,
              frontierSequence,
              viewerId: currentWorkspaceUserId,
              persisted: getBlockCollapse,
              revealMessageIds: [revealMessageId, restoreAnchorId],
            })
          : filtered
        const base = injectDayDividers(folded)
        return asRenderedTimelineRows(showOlderSkeletons ? [...OLDER_SKELETON_ITEMS, ...base] : base)
      }),
    [
      timelineItems,
      useVirtualized,
      isChannel,
      showOlderSkeletons,
      foldRuns,
      runFoldStore,
      runFoldVersion,
      blockCollapseVersion,
      messageCollapse.collapseAtHeight,
      frontierSequence,
      currentWorkspaceUserId,
      revealMessageId,
      restoreAnchorId,
    ]
  )

  const unvirtualizedItems = useMemo(
    () => (useVirtualized ? timelineItems : mergeAgentRunGroups(timelineItems, { frontierSequence })),
    [useVirtualized, timelineItems, frontierSequence]
  )

  const rowKeys = useMemo(
    () => (useVirtualized ? visibleItems.map(getTimelineItemKey) : []),
    [useVirtualized, visibleItems]
  )

  const visibleItemCount = visibleItems.length
  useEffect(() => {
    getPerfCapture().mark("timeline.windowItems", visibleItemCount)
  }, [visibleItemCount])

  const cancelledFollowUpIds = useMemo(
    () => timeDerive(() => collectCancelledFollowUpIds(timelineItems)),
    [timelineItems]
  )
  const delegationStatusPatches = useMemo(
    () => timeDerive(() => collectDelegationStatusPatches(timelineItems)),
    [timelineItems]
  )
  const subagentStatusPatches = useMemo(
    () => timeDerive(() => collectSubagentStatusPatches(timelineItems)),
    [timelineItems]
  )
  const botAccessStatusPatches = useMemo(
    () => timeDerive(() => collectBotAccessStatusPatches(timelineItems)),
    [timelineItems]
  )
  const decisionStatusPatches = useMemo(
    () => timeDerive(() => collectDecisionStatusPatches(timelineItems)),
    [timelineItems]
  )
  const callEndedPatches = useMemo(() => timeDerive(() => collectCallEndedPatches(timelineItems)), [timelineItems])

  const dividerAnchorIds = useMemo(() => timeDerive(() => collectDividerAnchorIds(visibleItems)), [visibleItems])

  const visibleItemsRef = useRef(visibleItems)
  visibleItemsRef.current = visibleItems

  const deepLinkLatchRef = useRef<{ streamId: string; latched: boolean }>({ streamId, latched: false })
  if (deepLinkLatchRef.current.streamId !== streamId) {
    deepLinkLatchRef.current = { streamId, latched: false }
  }
  if (highlightMessageId) {
    deepLinkLatchRef.current.latched = true
  }
  const skipInitialScroll = deepLinkLatchRef.current.latched

  const userInteractedAtRef = useRef(0)
  const gestureStampStreamRef = useRef(streamId)
  if (gestureStampStreamRef.current !== streamId) {
    gestureStampStreamRef.current = streamId
    userInteractedAtRef.current = 0
  }

  const landingPendingRef = useRef(true)

  const programmaticScrollAtRef = useRef(0)
  const sweepOriginRef = useRef<string | null>(null)
  const detachedResizeRef = useRef<(() => void) | null>(null)
  const userInteractRef = useRef<(() => void) | null>(null)

  const {
    listRef,
    scrollerRef: virtualScrollerRef,
    registerScroller: registerVirtualScroller,
    scrollerEl: virtualScrollerEl,
    contentRef: virtualContentRef,
    shift,
    isScrolledFarFromBottom: virtualIsScrolledFar,
    isInitialSettling: virtualIsInitialSettling,
    scrollToBottom: virtualScrollToBottom,
    disableAutoScroll: virtualDisableAutoScroll,
    isFollowingTailRef,
    handleScroll: handleVirtualScroll,
    resetShiftBaseline,
    holdSettleForRestore,
    revealSettle,
    releaseDeferredReveal,
  } = useTimelineScroll({
    rowKeys,
    resetKey: streamId,
    skipInitialScroll,
    isJumpMode,
    userInteractedAtRef,
    landingPendingRef,
    programmaticScrollAtRef,
    onDetachedResizeRef: detachedResizeRef,
    onUserInteractRef: userInteractRef,
    composerHeightVar: STREAM_COMPOSER_HEIGHT_VAR,
  })

  const virtuosoScrollerRef = virtualScrollerRef

  const plainContentRef = useRef<HTMLDivElement>(null)
  const [plainContentEl, setPlainContentEl] = useState<HTMLDivElement | null>(null)
  const registerPlainContent = useCallback((node: HTMLDivElement | null) => {
    plainContentRef.current = node
    setPlainContentEl(node)
  }, [])
  const {
    scrollContainerRef: plainScrollRef,
    handleScroll: plainHandleScroll,
    isScrolledFarFromBottom: plainIsScrolledFar,
    scrollToBottom: plainScrollToBottom,
    disableAutoScroll: plainDisableAutoScroll,
  } = useScrollBehavior({
    isLoading,
    itemCount: !useVirtualized ? displayEvents.length : 0,
    onScrollNearTop: !useVirtualized && hasOlderEvents ? fetchOlderEvents : undefined,
    onScrollNearBottom: !useVirtualized && hasNewerEvents ? fetchNewerEvents : undefined,
    isFetchingOlder,
    isFetchingNewer,
    resetKey: streamId,
    content: plainContentEl,
    firstItemKey: !useVirtualized ? displayEvents[0]?.id : undefined,
    bottomThreshold: 4,
  })

  const scrollContainerRef = useVirtualized ? virtuosoScrollerRef : plainScrollRef
  const isScrolledFarFromBottom = useVirtualized ? virtualIsScrolledFar : plainIsScrolledFar
  const scrollToBottom = useVirtualized ? virtualScrollToBottom : plainScrollToBottom
  const disableAutoScroll = useVirtualized ? virtualDisableAutoScroll : plainDisableAutoScroll

  const virtualScrollToBottomRef = useRef(virtualScrollToBottom)
  virtualScrollToBottomRef.current = virtualScrollToBottom
  const plainScrollToBottomRef = useRef(plainScrollToBottom)
  plainScrollToBottomRef.current = plainScrollToBottom
  const draftScrollRef = useRef<HTMLDivElement | null>(null)
  const quoteScopeRef = useRef<HTMLDivElement>(null)
  const [chromeCollapsed, setChromeCollapsed] = useState(false)
  const recomputeChromeCollapsedRef = useRef<() => void>(() => {})
  useEffect(() => {
    const el = useVirtualized ? virtualScrollerEl : plainScrollRef.current
    if (!el) return
    const recompute = () => {
      const raw = Number.parseFloat(getComputedStyle(el).getPropertyValue("--composer-height"))
      setChromeCollapsed(isChromeStripCollapsed(el.clientHeight, Number.isFinite(raw) ? raw : 0))
    }
    recomputeChromeCollapsedRef.current = recompute
    recompute()
    const ro = new ResizeObserver(recompute)
    ro.observe(el)
    return () => {
      recomputeChromeCollapsedRef.current = () => {}
      ro.disconnect()
    }
  }, [useVirtualized, virtualScrollerEl, plainScrollRef, isLoading, streamId])

  const typingChromeHidden = isTypingChromeHidden(chromeCollapsed, mobileComposerTyping)

  const handleComposerHeightChange = useCallback(
    (_px: number, opts: { initial: boolean }) => {
      recomputeChromeCollapsedRef.current()
      if (skipInitialScroll || isJumpMode) return
      const rePin = () => {
        const draftScroller = draftScrollRef.current
        if (draftScroller) {
          if (opts.initial || draftScroller.scrollTop + draftScroller.clientHeight >= draftScroller.scrollHeight - 10) {
            draftScroller.scrollTop = draftScroller.scrollHeight
          }
          return
        }
        if (
          opts.initial &&
          (scrollAbortRef.current ||
            (!isFollowingTailRef.current && (detachedHoldRef.current || userInteractedAtRef.current > 0)))
        ) {
          return
        }
        if (useVirtualized) {
          virtualScrollToBottomRef.current({ force: opts.initial })
        } else {
          plainScrollToBottomRef.current()
        }
      }
      if (opts.initial) {
        rePin()
      } else {
        requestAnimationFrame(rePin)
      }
    },
    [isJumpMode, skipInitialScroll, useVirtualized]
  )

  const findTargetIndex = useCallback(
    (targetId: string) => findTimelineTargetIndex(visibleItems, targetId),
    [visibleItems]
  )
  const findLiveTargetIndex = useCallback(
    (targetId: string) => findTimelineTargetIndex(visibleItemsRef.current, targetId),
    []
  )
  const edgePaginationRef = useRef<() => void>(() => {})
  const { scrollToMessage, scrollAbortRef, detachedHoldRef } = useScrollToMessage({
    findIndex: findTargetIndex,
    findLiveIndex: findLiveTargetIndex,
    scrollerRef: scrollContainerRef,
    listRef,
    disableAutoScroll,
    isFollowingTailRef,
    userInteractedAtRef,
    programmaticScrollAtRef,
    onLoopEnd: () => edgePaginationRef.current(),
  })

  const pendingScrollTarget = useRef<string | null>(null)
  const pendingScrollRafRef = useRef(0)
  const [pendingScrollRequestVersion, setPendingScrollRequestVersion] = useState(0)

  const abandonPendingNavigation = useCallback(() => {
    cancelPendingJump()
    pendingScrollTarget.current = null
    searchNavPhaseRef.current = "idle"
    searchNavVersionRef.current++
    setIsSearchNavigating(false)
  }, [cancelPendingJump])

  const navigateToMessage = useCallback(
    (messageId: string): Promise<JumpResult> => {
      userInteractedAtRef.current = 0
      const isInCurrentEvents = events.some((e) => matchesDeepLinkTarget(e, messageId))

      if (isInCurrentEvents) {
        if (searchNavPhaseRef.current === "fetching") cancelPendingJump(searchNavGenRef.current)
        if (pendingScrollTarget.current && pendingScrollTarget.current === searchNavTargetRef.current) {
          pendingScrollTarget.current = null
        }
        searchNavPhaseRef.current = "idle"
        searchNavVersionRef.current++
        setIsSearchNavigating(false)
        scrollToMessage(messageId)
        return Promise.resolve("shown")
      }

      disableAutoScroll()
      pendingScrollTarget.current = messageId
      searchNavTargetRef.current = messageId
      searchNavPhaseRef.current = "fetching"
      const version = ++searchNavVersionRef.current
      setIsSearchNavigating(true)
      const navPromise = jumpToEvent(messageId)
      searchNavGenRef.current = currentJumpGeneration()
      const giveUp = (): JumpResult => {
        if (searchNavVersionRef.current !== version) return "superseded"
        searchNavPhaseRef.current = "idle"
        setIsSearchNavigating(false)
        if (pendingScrollTarget.current === messageId) pendingScrollTarget.current = null
        return "unreachable"
      }
      return navPromise.then((result): JumpResult => {
        if (searchNavVersionRef.current !== version) return "superseded"
        if (result === "superseded") {
          searchNavPhaseRef.current = "idle"
          setIsSearchNavigating(false)
          return "superseded"
        }
        if (!result) return giveUp()
        searchNavPhaseRef.current = "swapped"
        return "shown"
      }, giveUp)
    },
    [events, jumpToEvent, cancelPendingJump, currentJumpGeneration, disableAutoScroll, scrollToMessage]
  )
  const handleSearchNavigate = useCallback(
    (messageId: string) =>
      void navigateToMessage(messageId).then((result) => {
        if (result === "unreachable") toast.error("Couldn't load that search result")
      }),
    [navigateToMessage]
  )

  const jumpToDay = useCallback(
    async (date: Date): Promise<JumpResult> => {
      userInteractedAtRef.current = 0
      const targetDayMs = localStartOfDayMs(date)
      disableAutoScroll()
      const inWindowMessageId = resolveDateJumpAnchor({ events, targetDayMs, hasOlderEvents, hasNewerEvents })
      if (inWindowMessageId) {
        abandonPendingNavigation()
        scrollToMessage(inWindowMessageId)
        return "shown"
      }
      resetShiftBaseline()
      const anchorId = await jumpToEventByDate(new Date(targetDayMs).toISOString())
      if (anchorId === "superseded") return "superseded"
      if (anchorId) {
        pendingScrollTarget.current = anchorId
        setPendingScrollRequestVersion((version) => version + 1)
        return "shown"
      }
      pendingScrollTarget.current = null
      return "unreachable"
    },
    [
      events,
      hasOlderEvents,
      hasNewerEvents,
      abandonPendingNavigation,
      disableAutoScroll,
      scrollToMessage,
      jumpToEventByDate,
      resetShiftBaseline,
    ]
  )
  const handleJumpToDate = useCallback(
    async (date: Date) => {
      if ((await jumpToDay(date)) === "unreachable") toast.info("No messages to jump to")
    },
    [jumpToDay]
  )

  useSearchHighlight(
    scrollContainerRef,
    isSearchOpen ? streamSearch.query : "",
    streamSearch.activeMessageId,
    streamSearch.activeOccurrence
  )
  useEffect(() => {
    if (!pendingScrollTarget.current || isLoading) return
    const target = pendingScrollTarget.current

    const started = performance.now()
    const DEADLINE_MS = 4000

    const tick = () => {
      pendingScrollRafRef.current = 0
      const phase = classifyDeepLinkScrollTick({
        pendingTarget: pendingScrollTarget.current,
        target,
        userInteractedAt: userInteractedAtRef.current,
        elapsedMs: performance.now() - started,
        deadlineMs: DEADLINE_MS,
      })

      if (phase === "superseded") return
      if (phase === "user-abort") {
        deepLinkDebug("post-jump: user interacted, abandoning", target)
        pendingScrollTarget.current = null
        searchNavPhaseRef.current = "idle"
        setIsSearchNavigating(false)
        return
      }
      if (phase === "deadline") {
        deepLinkDebug("post-jump: deadline exceeded, giving up", target)
        pendingScrollTarget.current = null
        searchNavPhaseRef.current = "idle"
        setIsSearchNavigating(false)
        setDeepLinkGaveUp(true)
        return
      }

      const inEvents = events.some((e) => matchesDeepLinkTarget(e, target))
      if (inEvents && scrollToMessage(target)) {
        deepLinkDebug("post-jump: scrollToMessage engaged", target)
        pendingScrollTarget.current = null
        searchNavPhaseRef.current = "idle"
        setIsSearchNavigating(false)
        return
      }

      pendingScrollRafRef.current = requestAnimationFrame(tick)
    }

    pendingScrollRafRef.current = requestAnimationFrame(tick)
    return () => {
      if (pendingScrollRafRef.current) {
        cancelAnimationFrame(pendingScrollRafRef.current)
        pendingScrollRafRef.current = 0
      }
    }
  }, [events, isLoading, scrollToMessage, setDeepLinkGaveUp, pendingScrollRequestVersion])

  useEffect(() => {
    jumpTriggeredKeyRef.current = null
    scrollAbortRef.current?.()
    if (pendingScrollRafRef.current) {
      cancelAnimationFrame(pendingScrollRafRef.current)
      pendingScrollRafRef.current = 0
    }
    pendingScrollTarget.current = null
    setDeepLinkGaveUp(false)
    setDeepLinkHoldExpired(false)
    exitJumpMode()
    cancelPendingJump()
    setIsSearchOpen(false)
    searchNavPhaseRef.current = "idle"
    searchNavVersionRef.current++
    setIsSearchNavigating(false)
    clearSearch()
  }, [streamId, exitJumpMode, cancelPendingJump, clearSearch])

  useEffect(() => {
    const nav = { highlightMessageId, isLoading, isDraft, hasEvents: events.length > 0 }
    if (!canActOnDeepLinkNavigation(nav)) return
    if (jumpTriggeredKeyRef.current === location.key) return
    if (jumpTriggeredKeyRef.current !== null && navigationType === "REPLACE" && isPaneSwitch(location.state)) return
    const targetMessageId = nav.highlightMessageId
    const navigationKey = location.key
    jumpTriggeredKeyRef.current = navigationKey
    setDeepLinkGaveUp(false)
    setDeepLinkHoldExpired(false)
    userInteractedAtRef.current = 0

    disableAutoScroll()

    const isVisible = events.some((e) => matchesDeepLinkTarget(e, targetMessageId))

    if (isVisible) {
      deepLinkDebug("highlight: target already in window, scrolling directly", targetMessageId)
      scrollToMessage(targetMessageId)
      return
    }

    deepLinkDebug("highlight: target out of window, jumping", targetMessageId)
    pendingScrollTarget.current = targetMessageId
    jumpToEvent(targetMessageId)
      .then((success) => {
        if (jumpTriggeredKeyRef.current !== navigationKey) return
        deepLinkDebug("highlight: jumpToEvent resolved", targetMessageId, "success=", success)
        if (success === "superseded") {
          if (pendingScrollTarget.current === targetMessageId) pendingScrollTarget.current = null
          setDeepLinkGaveUp(true)
          return
        }
        if (!success) {
          pendingScrollTarget.current = null
          setDeepLinkGaveUp(true)
        }
      })
      .catch(() => {
        if (jumpTriggeredKeyRef.current !== navigationKey) return
        deepLinkDebug("highlight: jumpToEvent rejected", targetMessageId)
        pendingScrollTarget.current = null
        setDeepLinkGaveUp(true)
      })
  }, [
    highlightMessageId,
    location.key,
    location.state,
    navigationType,
    isLoading,
    isDraft,
    events,
    jumpToEvent,
    disableAutoScroll,
    scrollToMessage,
  ])

  const settledAtBottom = !useVirtualized || !virtualIsInitialSettling
  const paneCovered = usePaneCovered()
  const revealed = useCoordinatedLoading((loading) => loading.phase === "ready")
  const autoMarkEnabled = shouldAutoMarkRead({
    isDraft,
    isLoading,
    isJumpMode,
    settledAtBottom,
    paneCovered,
    revealed,
  })
  const canAutoRead = useAutoReadAttention()

  const isMobile = useIsMobile()
  const readCommitQueue = useReadCommitQueue()
  const { markAsRead, markUnread, clearInbox } = useUnreadActions(workspaceId)
  const inInbox = useStreamInInbox(workspaceId, streamId)
  const canSettleOnEscape = isCurrentPane && inInbox
  const aloneOnPage = panelIdsOf(panelLayout).length <= 1

  const readOverlay = useReadMessageIds(workspaceId, streamId)

  const newMessageFlash = useNewMessageIndicator(
    events,
    currentWorkspaceUserId ?? undefined,
    streamId,
    lastReadEventId,
    readOverlay,
    canAutoRead && !paneCovered
  )

  const { dividerEventId, dismiss: dismissUnreadDivider } = useUnreadDivider({
    events: displayEvents,
    lastReadSequence: frontierSequence ?? null,
    currentUserId: currentWorkspaceUserId ?? undefined,
    streamId,
    isLoading,
    highlightMessageId,
    scrollToUnread: false,
    readStateResolved: frontierSequence !== undefined,
    overlayReadIds: readOverlay,
    anchorableEventIds: dividerAnchorIds,
    isAttentive: canAutoRead && !paneCovered,
  })

  const isDividerDimmed = useMemo(
    () => isDividerReadPast(events, dividerEventId, frontierSequence ?? null),
    [events, dividerEventId, frontierSequence]
  )

  const lastLoadedEventIdRef = useRef<string | undefined>(undefined)
  lastLoadedEventIdRef.current = events.length > 0 ? events[events.length - 1].id : undefined

  const markAsReadRef = useRef(markAsRead)
  markAsReadRef.current = markAsRead
  const markUnreadRef = useRef(markUnread)
  markUnreadRef.current = markUnread
  const clearInboxRef = useRef(clearInbox)
  clearInboxRef.current = clearInbox
  useEffect(() => {
    readCommitQueue.observeReadPointer(streamId, lastReadEventId)
  }, [lastReadEventId, readCommitQueue, streamId])

  const escapeUnread = useCallback(() => {
    const lastLoadedEventId = lastLoadedEventIdRef.current
    if (lastLoadedEventId) markAsReadRef.current(streamId, lastLoadedEventId)
    dismissUnreadDivider()
    scrollAbortRef.current?.()
    scrollToBottom({ force: true })
  }, [streamId, dismissUnreadDivider, scrollToBottom])

  useEffect(() => {
    if (isMobile || isDraft || isSearchOpen || paneCovered || (!dividerEventId && !canSettleOnEscape)) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      const isInput = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable
      if (isInput) return
      if (overlayOwnsEscape()) return
      if (dividerEventId) escapeUnread()
      else if (aloneOnPage && getAsideState() === null) clearInboxRef.current([streamId])
      else return
      event.preventDefault()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [
    isMobile,
    isDraft,
    paneCovered,
    dividerEventId,
    canSettleOnEscape,
    isSearchOpen,
    escapeUnread,
    streamId,
    aloneOnPage,
  ])

  useEffect(() => {
    return addMarkReadUpToHereListener((detail) => {
      if (detail.streamId !== streamId) return
      markAsReadRef.current(streamId, detail.eventId, {
        partial: detail.eventId !== lastLoadedEventIdRef.current,
      })
    })
  }, [streamId])

  useEffect(() => {
    return addMarkUnreadListener((detail) => {
      if (detail.streamId !== streamId) return
      void readCommitQueue
        .runExplicitUnread(streamId, lastReadEventId, () => markUnreadRef.current(streamId, detail.messageId))
        .catch(() => undefined)
    })
  }, [lastReadEventId, readCommitQueue, streamId])

  const queryClient = useQueryClient()
  const isMember = !!membership
  const membershipResolved = currentWorkspaceUserId !== null || bootstrap !== undefined

  const handleJoined = useCallback(
    (membership: StreamMember) => {
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        return { ...(old as StreamBootstrap), membership }
      })
      queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const ws = old as WorkspaceBootstrap
        return {
          ...ws,
          streamMemberships: [...ws.streamMemberships, membership],
        }
      })
    },
    [queryClient, workspaceId, streamId]
  )

  const handleJumpToLatest = useCallback(() => {
    sweepOriginRef.current = null
    abandonPendingNavigation()
    scrollAbortRef.current?.()
    if (isJumpMode) {
      exitJumpMode()
      resetShiftBaseline()
      requestAnimationFrame(() => {
        scrollToBottom({ force: true })
      })
    } else {
      scrollToBottom({ force: true })
    }
  }, [isJumpMode, exitJumpMode, abandonPendingNavigation, resetShiftBaseline, scrollToBottom])

  const scrollToFirstUnread = useCallback(() => {
    if (!dividerEventId) return
    disableAutoScroll()
    if (useVirtualized) {
      const idx = findEventItemIndex(visibleItems, dividerEventId)
      if (idx < 0) return
      try {
        programmaticScrollAtRef.current = performance.now()
        listRef.current?.scrollToIndex(idx, { align: "start", offset: -UNREAD_MARKER_TOP_GAP_PX })
      } catch {}
    } else {
      programmaticScrollAtRef.current = performance.now()
      scrollContainerRef.current
        ?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(dividerEventId)}"]`)
        ?.scrollIntoView({ block: "start" })
    }
  }, [dividerEventId, useVirtualized, visibleItems, listRef, disableAutoScroll, scrollContainerRef])
  const stableScrollToFirstUnread = useStableCallback(scrollToFirstUnread)

  const preferencesCtx = usePreferencesOptional()
  const unreadOpenPosition = preferencesCtx?.preferences?.unreadOpenPosition ?? null
  const landingRef = useRef<{ streamId: string; decided: boolean }>({ streamId, decided: false })
  if (landingRef.current.streamId !== streamId) {
    landingRef.current = { streamId, decided: false }
    landingPendingRef.current = true
    detachedHoldRef.current = null
  }

  const applyDetachedHold = useCallback(() => {
    const hold = detachedHoldRef.current
    if (!hold) return
    const el = virtualScrollerEl
    if (!el || isFollowingTailRef.current) return
    if (scrollAbortRef.current) return
    const reading = readHold(el, hold, userInteractedAtRef.current)
    if (reading.state === "void") return
    if (reading.state === "scrolled" && !isReflowScroll(reading, hold, el.scrollTop, el.scrollHeight)) return
    const { row } = reading
    const delta = row.offsetPx - hold.offsetPx
    hold.contentTop = row.offsetPx + el.scrollTop
    hold.scrollHeightPx = el.scrollHeight
    hold.scrollTopPx = el.scrollTop
    if (Math.abs(delta) > 1) el.scrollTop += delta
  }, [virtualScrollerEl, isFollowingTailRef, userInteractedAtRef])
  useLayoutEffect(() => {
    if (landingRef.current.decided) return
    const anchor = useVirtualized ? loadTimelineAnchor(workspaceId, streamId) : null
    const landing = resolveStreamLanding({
      hasDeepLink: skipInitialScroll,
      isJumpMode,
      userInteractedAt: userInteractedAtRef.current,
      isLoading,
      hasItems: visibleItems.length > 0,
      isPushNavigation:
        navigationType === "PUSH" && (location.state as { launchRebuild?: boolean } | null)?.launchRebuild !== true,
      anchor,
      anchorInWindow:
        anchor !== null &&
        !isLoading &&
        visibleItems.length > 0 &&
        findTimelineTargetIndex(visibleItems, anchor.targetId) >= 0,
      unreadOpenPosition,
      readStateResolved: frontierSequence !== undefined,
      dividerEventId,
    })
    if (landing === "wait") return
    const positional = landing.kind === "restore" || landing.kind === "marker"
    if (useVirtualized && positional && !virtualScrollerEl) return
    landingRef.current.decided = true
    landingPendingRef.current = false
    if (landing.kind === "deep-link" || landing.kind === "owned" || landing.kind === "tail") {
      releaseDeferredReveal()
      return
    }
    if (!useVirtualized) {
      if (landing.kind === "marker" && !scrollToMessage(landing.dividerEventId, { align: "start" })) {
        scrollToFirstUnread()
      }
      return
    }
    const decidedFor = landingRef.current
    const revealIfCurrent = () => {
      if (landingRef.current !== decidedFor) return
      revealSettle()
      requestAnimationFrame(applyDetachedHold)
    }
    const target =
      landing.kind === "restore"
        ? { id: landing.targetId, offsetPx: landing.offsetPx }
        : { id: landing.dividerEventId, offsetPx: UNREAD_MARKER_TOP_GAP_PX }
    const engaged = scrollToMessage(target.id, {
      align: "start",
      topOffsetPx: target.offsetPx,
      onFirstSettle: revealIfCurrent,
    })
    if (engaged) {
      holdSettleForRestore()
      sweepOriginRef.current = target.id
      detachedHoldRef.current = virtualScrollerEl
        ? {
            ...target,
            takenAt: performance.now(),
            contentTop: null,
            scrollHeightPx: virtualScrollerEl.scrollHeight,
            scrollTopPx: virtualScrollerEl.scrollTop,
          }
        : null
    } else {
      releaseDeferredReveal()
      if (landing.kind === "marker") scrollToFirstUnread()
    }
  }, [
    useVirtualized,
    virtualScrollerEl,
    workspaceId,
    streamId,
    navigationType,
    location.state,
    isLoading,
    isJumpMode,
    skipInitialScroll,
    visibleItems,
    unreadOpenPosition,
    frontierSequence,
    dividerEventId,
    scrollToMessage,
    scrollToFirstUnread,
    holdSettleForRestore,
    revealSettle,
    releaseDeferredReveal,
    applyDetachedHold,
  ])

  const flushAnchorSnapshotRef = useRef(() => {})
  useLayoutEffect(() => () => flushAnchorSnapshotRef.current(), [])
  useEffect(() => {
    if (!useVirtualized) return
    const el = virtualScrollerEl
    if (!el) return
    let timer = 0
    const snapshot = () => {
      timer = 0
      if (isFollowingTailRef.current) {
        clearTimelineAnchor(workspaceId, streamId)
        detachedHoldRef.current = null
        return
      }
      if (scrollAbortRef.current) return
      const best = snapshotTopVisibleRow(el)
      if (best) {
        saveTimelineAnchor(workspaceId, streamId, { targetId: best.id, offsetPx: best.offsetPx })
        if (!isHoldCurrent(el, detachedHoldRef.current, userInteractedAtRef.current)) {
          detachedHoldRef.current = takeHold(el, best)
        }
      }
    }
    const onScroll = () => {
      const hold = detachedHoldRef.current
      if (hold && !isFollowingTailRef.current) {
        const reading = readHold(el, hold, userInteractedAtRef.current)
        if (reading.state === "held") {
          hold.contentTop = reading.row.offsetPx + el.scrollTop
        } else if (reading.state === "scrolled" && !scrollAbortRef.current) {
          const top = snapshotTopVisibleRow(el)
          detachedHoldRef.current = top ? takeHold(el, top) : null
        }
      }
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(snapshot, 250)
    }
    const onPageHide = () => {
      if (timer) window.clearTimeout(timer)
      snapshot()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") onPageHide()
    }
    flushAnchorSnapshotRef.current = () => {
      if (timer) onPageHide()
    }
    el.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("pagehide", onPageHide)
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      flushAnchorSnapshotRef.current = () => {}
      if (timer) window.clearTimeout(timer)
      el.removeEventListener("scroll", onScroll)
      window.removeEventListener("pagehide", onPageHide)
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [useVirtualized, virtualScrollerEl, workspaceId, streamId, isFollowingTailRef])

  useEffect(() => {
    if (!isFetchingOlder || !useVirtualized) return
    const el = virtualScrollerEl
    if (!el || isFollowingTailRef.current) return
    if (isHoldCurrent(el, detachedHoldRef.current, userInteractedAtRef.current)) return
    const snap = snapshotTopVisibleRow(el)
    if (snap) detachedHoldRef.current = takeHold(el, snap)
  }, [isFetchingOlder, useVirtualized, virtualScrollerEl, isFollowingTailRef])

  useLayoutEffect(() => {
    if (olderPrependLanded) applyDetachedHold()
  }, [olderPrependLanded, applyDetachedHold])

  detachedResizeRef.current = applyDetachedHold

  const stableScrollToMessage = useStableCallback(scrollToMessage)
  const editLastMessageCtxWithScroll = useMemo(
    () => ({ ...editLastMessageCtx, scrollToMessage: stableScrollToMessage }),
    [editLastMessageCtx, stableScrollToMessage]
  )

  const deepLinkTargetLoaded = useMemo(
    () => !highlightMessageId || events.some((e) => matchesDeepLinkTarget(e, highlightMessageId)),
    [events, highlightMessageId]
  )
  const holdForDeepLink = shouldHoldForDeepLink({
    highlightMessageId,
    deepLinkTargetLoaded,
    deepLinkGaveUp,
    holdExpired: deepLinkHoldExpired,
    isLoading,
    isConfirmedEmpty,
    hasEvents: events.length > 0,
  })
  useRevealReady(
    isDraft || !!error || (isResolved && !isLoading && !holdForDeepLink && (settledAtBottom || isConfirmedEmpty))
  )

  useEffect(() => {
    if (!holdForDeepLink || !highlightMessageId) return
    const timer = setTimeout(() => setDeepLinkHoldExpired(true), DEEP_LINK_HOLD_MAX_MS)
    return () => clearTimeout(timer)
  }, [holdForDeepLink, highlightMessageId])

  const prevHoldForDeepLinkRef = useRef(holdForDeepLink)
  if (prevHoldForDeepLinkRef.current !== holdForDeepLink) {
    prevHoldForDeepLinkRef.current = holdForDeepLink
    deepLinkDebug("holdForDeepLink ->", holdForDeepLink, "for", highlightMessageId)
  }

  const canStartHighlightClear = shouldStartHighlightClear({
    highlightMessageId,
    deepLinkTargetLoaded,
    deepLinkGaveUp,
  })
  useEffect(() => {
    if (!canStartHighlightClear) return
    const timer = setTimeout(() => {
      if (window.location.search !== location.search) return
      setSearchParams(
        (prev) => {
          prev.delete("m")
          return prev
        },
        { replace: true }
      )
    }, 3000)
    return () => clearTimeout(timer)
  }, [canStartHighlightClear, location.search, setSearchParams])

  const readFrontierSequence = useMemo<string | null>(() => {
    if (lastReadEventId === undefined) return null
    if (lastReadEventId === null) return "0"
    return events.find((event) => event.id === lastReadEventId)?.sequence ?? null
  }, [events, lastReadEventId])

  const readFrontier = useMemo<ReadFrontier>(
    () => ({ sequence: readFrontierSequence, overlay: readOverlay }),
    [readFrontierSequence, readOverlay]
  )
  const stripActive = !!activeConversationOverlay && useVirtualized
  const pickMentionKey = useCallback((state: CachedUnreadState) => mentionMessageKey(state, streamId), [streamId])
  const mentionKey = useWorkspaceUnreadState(stripActive ? workspaceId : undefined, pickMentionKey) ?? ""
  const unreadBeginsBeforeWindow = readFrontierSequence === "0" && (hasOlderEvents || !hasOlderEventsKnown)
  const stripMarks = useMemo<StripMarkSources>(
    () => ({
      frontier: unreadBeginsBeforeWindow ? { sequence: null, overlay: readOverlay } : readFrontier,
      viewerId: currentWorkspaceUserId ?? null,
      mentionMessageIds: new Set(mentionKey ? mentionKey.split(",") : []),
    }),
    [unreadBeginsBeforeWindow, readOverlay, readFrontier, currentWorkspaceUserId, mentionKey]
  )
  const stripItems = useMemo(
    () => (stripActive ? stripItemsFromTimeline(visibleItems, stripMarks) : NO_STRIP_ITEMS),
    [stripActive, visibleItems, stripMarks]
  )
  const takeOverFromStrip = useStableCallback(() => {
    abandonPendingNavigation()
    scrollAbortRef.current?.()
    userInteractedAtRef.current = performance.now()
    disableAutoScroll()
  })
  const readNavigationMark = useStableCallback(() => `${currentJumpGeneration()}:${searchNavVersionRef.current}`)
  const panelNavigation = useOwnedNavigationCancel(readNavigationMark, abandonPendingNavigation)
  userInteractRef.current = panelNavigation.cancel
  const stripGoToDay = useStableCallback((day: string) => panelNavigation.own(() => jumpToDay(localDayDate(day))))
  const stripGoToEnd = useStableCallback(handleJumpToLatest)
  const jumpToConversationMessage = useStableCallback((messageId: string) =>
    panelNavigation.own(() => navigateToMessage(messageId))
  )
  const conversationOverlayReveal = useMemo(() => {
    const strip: TimelineStripSource | undefined = stripActive
      ? {
          items: stripItems,
          readViewport: () => readVirtualViewport(listRef.current, virtualScrollerRef.current),
          subscribeViewport: (onChange) => {
            if (!virtualScrollerEl) return () => {}
            virtualScrollerEl.addEventListener("scroll", onChange, { passive: true })
            return () => virtualScrollerEl.removeEventListener("scroll", onChange)
          },
          scrollToItem: (index) => {
            takeOverFromStrip()
            try {
              listRef.current?.scrollToIndex(index, { align: "center" })
            } catch {}
          },
          scrollByScreen: (direction) => {
            takeOverFromStrip()
            scrollByScreen(virtualScrollerRef.current, direction)
          },
          goToDay: stripGoToDay,
          goToEnd: stripGoToEnd,
          describeItem: (index) => describeTimelineRow(visibleItemsRef.current[index]),
          navigationMark: readNavigationMark,
        }
      : undefined
    return {
      kind: "timeline" as const,
      jumpToMessage: jumpToConversationMessage,
      cancelJump: panelNavigation.cancel,
      strip,
    }
  }, [
    jumpToConversationMessage,
    panelNavigation.cancel,
    stripActive,
    stripItems,
    listRef,
    virtualScrollerEl,
    virtualScrollerRef,
    takeOverFromStrip,
    stripGoToDay,
    stripGoToEnd,
    readNavigationMark,
  ])

  if (error && !isDraft && events.length === 0 && !idbStream) {
    return (
      <ErrorView
        className="h-full border-0"
        title="Failed to Load Messages"
        description="We couldn't load the messages for this stream. Please refresh the page or try again later."
      />
    )
  }

  const timeline = (
    <ReadFrontierContext.Provider value={readFrontier}>
      <EditLastMessageContext.Provider value={editLastMessageCtxWithScroll}>
        <QuoteReplyProvider disabled={isSharedCopy}>
          <ConversationReplyProvider>
            <SlotsProvider map={mergedSlots}>
              <MessageConversationProvider conversationIdByMessageId={conversationIdByMessageId}>
                <TextSelectionQuote streamId={streamId} containerRef={quoteScopeRef} />
                <div ref={quoteScopeRef} className="relative h-full">
                  <div className="absolute inset-0 overflow-hidden" data-testid="stream-timeline">
                    {isSearchOpen && (
                      <StreamSearchBar
                        search={streamSearch}
                        isNavigating={isSearchNavigating}
                        onClose={handleSearchClose}
                        onNavigate={handleSearchNavigate}
                      />
                    )}
                    {batchMode &&
                      (batchIntent === "splitConversation" ? (
                        <SplitSelectionBar
                          count={selectedMessageIds.size}
                          workspaceId={workspaceId}
                          conversations={conversationOverlay?.model.memberConversations ?? streamConversations}
                          colorIndexById={conversationOverlay?.model.colorIndexById}
                          busy={isSplitting}
                          onMoveToExisting={runSplit}
                          onCreateNew={() => runSplit(null)}
                          onCancel={cancelBatchMode}
                        />
                      ) : (
                        <BatchSelectionBar count={selectedMessageIds.size} onCancel={cancelBatchMode} />
                      ))}
                    {activeConversationOverlay && (
                      <ConversationOverlayPanel
                        overlay={activeConversationOverlay}
                        list={conversationOverlayList}
                        reveal={conversationOverlayReveal}
                        workspaceId={workspaceId}
                        streamId={streamId}
                        inViewConversations={inViewConversations}
                        onClose={() => setConversationOverlayOn(false)}
                        topBarOpen={isSearchOpen || (batchMode && batchIntent === "splitConversation")}
                      />
                    )}
                    {isDraft && (
                      <div
                        ref={draftScrollRef}
                        className="h-full [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain"
                        style={{ paddingBottom: "var(--composer-height, 0px)" }}
                      >
                        {hasDraftPendingEvents ? (
                          <EventList
                            timelineItems={draftTimelineItems}
                            isLoading={false}
                            workspaceId={workspaceId}
                            streamId={streamId}
                            viewerIsMember={isMember}
                            batch={batchState}
                          />
                        ) : (
                          <DraftEmptyState workspaceId={workspaceId} draftId={streamId} />
                        )}
                      </div>
                    )}
                    {!isDraft && useVirtualized && (
                      <>
                        <TimelineMessageList
                          visibleItems={visibleItems}
                          runFoldStore={runFoldStore}
                          cancelledFollowUpIds={cancelledFollowUpIds}
                          delegationStatusPatches={delegationStatusPatches}
                          subagentStatusPatches={subagentStatusPatches}
                          subagentThreadRun={subagentThreadRun}
                          botAccessStatusPatches={botAccessStatusPatches}
                          decisionStatusPatches={decisionStatusPatches}
                          callEndedPatches={callEndedPatches}
                          viewerIsMember={isMember}
                          isLoading={isLoading}
                          holdForDeepLink={holdForDeepLink}
                          isConfirmedEmpty={isConfirmedEmpty}
                          emptyState={emptyState}
                          listRef={listRef}
                          scrollerRef={virtualScrollerRef}
                          registerScroller={registerVirtualScroller}
                          contentRef={virtualContentRef}
                          scrollAbortRef={scrollAbortRef}
                          isJumpMode={isJumpMode}
                          userInteractedAtRef={userInteractedAtRef}
                          shift={shift}
                          isInitialSettling={virtualIsInitialSettling}
                          onTimelineScroll={handleVirtualScroll}
                          isFollowingTailRef={isFollowingTailRef}
                          hasOlderEvents={hasOlderEvents}
                          hasNewerEvents={hasNewerEvents}
                          fetchOlderEvents={fetchOlderEvents}
                          fetchNewerEvents={fetchNewerEvents}
                          isFetchingOlder={isFetchingOlder}
                          isFetchingNewer={isFetchingNewer}
                          workspaceId={workspaceId}
                          streamId={streamId}
                          highlightMessageId={streamSearch.activeMessageId ?? highlightMessageId}
                          firstUnreadEventId={dividerEventId}
                          isDividerDimmed={isDividerDimmed}
                          hideSessionCards={isChannel}
                          newMessageFlash={newMessageFlash}
                          isSearchOpen={isSearchOpen}
                          batch={batchState}
                          batchPointerHandlers={batchPointerHandlers}
                          conversationOverlay={activeConversationOverlay}
                          onJumpToDate={handleJumpToDate}
                          floatingChromeHidden={typingChromeHidden}
                          edgePaginationRef={edgePaginationRef}
                        />
                        <div
                          aria-hidden={!isFetchingOlder}
                          className={cn(
                            "pointer-events-none absolute left-1/2 -translate-x-1/2 z-10 rounded-full bg-background/90 px-3 py-1 shadow-sm border text-xs text-muted-foreground transition-opacity",
                            isSearchOpen ? "top-14" : "top-2",
                            isFetchingOlder ? "opacity-100" : "opacity-0"
                          )}
                        >
                          Loading older messages...
                        </div>
                        <div
                          aria-hidden={!isFetchingNewer}
                          className={cn(
                            "pointer-events-none absolute left-1/2 -translate-x-1/2 z-20 rounded-full bg-background/90 px-3 py-1 shadow-sm border text-xs text-muted-foreground transition-opacity",
                            isFetchingNewer ? "opacity-100" : "opacity-0"
                          )}
                          style={{
                            bottom:
                              (isJumpMode || isScrolledFarFromBottom) && !chromeCollapsed
                                ? "calc(var(--composer-height, 0px) + 3.5rem)"
                                : "calc(var(--composer-height, 0px) + 0.5rem)",
                          }}
                        >
                          Loading newer messages...
                        </div>
                      </>
                    )}
                    {!isDraft && !useVirtualized && (
                      <div
                        ref={plainScrollRef}
                        className={cn(
                          "h-full [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain",
                          (isSearchOpen || batchMode) && "pt-11",
                          batchMode && "select-none"
                        )}
                        style={{ paddingBottom: "var(--composer-height, 0px)" }}
                        onScroll={plainHandleScroll}
                        {...batchPointerHandlers}
                      >
                        <div ref={registerPlainContent}>
                          {isResolved && !isLoading && isThread && anchorEvent && parentStreamId && (
                            <ThreadParentEvent
                              event={anchorEvent}
                              workspaceId={workspaceId}
                              streamId={parentStreamId}
                              replyCount={threadReplyCount}
                              subagentStatusPatches={subagentThreadParentPatches}
                              subagentRunFallback={subagentRunFallback}
                            />
                          )}
                          {isResolved && !isLoading && isThread && blockAnchorId && parentStreamId && (
                            <DocBlockQuote
                              workspaceId={workspaceId}
                              docId={parentStreamId}
                              blockId={blockAnchorId}
                              replyCount={threadReplyCount}
                            />
                          )}
                          {isFetchingOlder && (
                            <div className="flex justify-center py-2">
                              <p className="text-sm text-muted-foreground">Loading older messages...</p>
                            </div>
                          )}
                          <EventList
                            timelineItems={unvirtualizedItems}
                            isLoading={isLoading}
                            isConfirmedEmpty={isThreadConfirmedEmpty({
                              isConfirmedEmpty,
                              isResolved,
                              serverWindowHiddenOnly: bootstrap?.serverWindowHiddenOnly,
                            })}
                            workspaceId={workspaceId}
                            streamId={streamId}
                            highlightMessageId={streamSearch.activeMessageId ?? highlightMessageId}
                            firstUnreadEventId={dividerEventId}
                            isDividerDimmed={isDividerDimmed}
                            hideSessionCards={isChannel}
                            subagentThreadRun={subagentThreadRun}
                            newMessageFlash={newMessageFlash}
                            viewerIsMember={isMember}
                            batch={batchState}
                            conversationOverlay={activeConversationOverlay}
                          />
                          {isFetchingNewer && (
                            <div className="flex justify-center py-2">
                              <p className="text-sm text-muted-foreground">Loading newer messages...</p>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  {(isJumpMode || isScrolledFarFromBottom) && !typingChromeHidden && (
                    <div
                      className="pointer-events-none absolute left-1/2 -translate-x-1/2 z-10"
                      style={{ bottom: "calc(var(--composer-height, 0px) + 0.5rem)" }}
                    >
                      <Button
                        variant="secondary"
                        size="sm"
                        className="pointer-events-auto shadow-lg gap-1.5 [@media(pointer:coarse)]:h-10"
                        onClick={handleJumpToLatest}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                        Jump to latest
                      </Button>
                    </div>
                  )}
                  <StreamReadTracker
                    key={streamId}
                    workspaceId={workspaceId}
                    covered={paneCovered}
                    scrollContainerRef={scrollContainerRef}
                    scrollContainerEl={useVirtualized ? virtualScrollerEl : null}
                    contentRef={useVirtualized ? virtualContentRef : plainContentRef}
                    events={displayEvents}
                    streamId={streamId}
                    lastReadEventId={lastReadEventId}
                    lastReadSequence={frontierSequence}
                    hasOlderEvents={hasOlderEventsKnown ? hasOlderEvents : null}
                    enabled={autoMarkEnabled}
                    programmaticScrollAtRef={programmaticScrollAtRef}
                    sweepOriginRef={sweepOriginRef}
                    bannerAllowed={!batchMode && !isSearchOpen && !chromeCollapsed}
                    onJumpToFirstUnread={stableScrollToFirstUnread}
                    onMarkAllRead={escapeUnread}
                  />
                  {dragGhost &&
                    createPortal(
                      <div
                        className="pointer-events-none fixed z-50 max-w-[280px] rounded-md border bg-popover/95 px-3 py-2 text-sm shadow-lg"
                        style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
                      >
                        <div className="font-medium">{selectedMessageIds.size} selected</div>
                        <div className="line-clamp-1 text-xs text-muted-foreground">
                          {Array.from(selectedMessageIds)
                            .map((messageId) => {
                              const content = messageEventMeta.get(messageId)?.content
                              return content ? stripMarkdownToInline(content) : null
                            })
                            .filter(Boolean)
                            .slice(0, 1)
                            .join("")}
                        </div>
                      </div>,
                      document.body
                    )}
                  {moveDialogMounted && (
                    <AlertDialog
                      open={moveDialogOpen}
                      onOpenChange={(open) => {
                        if (open) return
                        if (isMoveConfirming) return
                        closePendingMove()
                      }}
                    >
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Move messages?</AlertDialogTitle>
                          <AlertDialogDescription>{`Move ${moveMessageCountLabel} into this thread?`}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                          <MoveStatusRow phase={movePhase} />
                          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:gap-2">
                            <AlertDialogCancel disabled={movePhase === "moving"}>Cancel</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={(event) => {
                                event.preventDefault()
                                void confirmPendingMove()
                              }}
                              disabled={movePhase !== "validated"}
                              aria-busy={movePhase === "moving"}
                            >
                              Move
                            </AlertDialogAction>
                          </div>
                        </div>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                  <StreamComposer
                    workspaceId={workspaceId}
                    streamId={streamId}
                    stream={stream}
                    isMember={isMember}
                    membershipResolved={membershipResolved}
                    ancestorArchived={ancestorArchived}
                    onJoined={handleJoined}
                    autoFocus={autoFocus}
                    onComposerHeightChange={handleComposerHeightChange}
                    onMobileTypingChange={setMobileComposerTyping}
                  />
                </div>
              </MessageConversationProvider>
            </SlotsProvider>
          </ConversationReplyProvider>
        </QuoteReplyProvider>
      </EditLastMessageContext.Provider>
    </ReadFrontierContext.Provider>
  )
  return (
    <HostArchivedProvider value={isArchived}>
      <AudioScope scope={streamId}>{timeline}</AudioScope>
    </HostArchivedProvider>
  )
}

interface RowCacheEntry {
  props: TimelineItemContentProps
  node: React.ReactElement
}

const TimelineMessageList = memo(function TimelineMessageList({
  emptyState,
  visibleItems,
  runFoldStore,
  cancelledFollowUpIds,
  delegationStatusPatches,
  subagentStatusPatches,
  subagentThreadRun,
  botAccessStatusPatches,
  decisionStatusPatches,
  callEndedPatches,
  viewerIsMember,
  isLoading,
  holdForDeepLink,
  isConfirmedEmpty,
  listRef,
  scrollerRef,
  registerScroller,
  contentRef,
  scrollAbortRef,
  isJumpMode,
  userInteractedAtRef,
  shift,
  isInitialSettling,
  onTimelineScroll,
  isFollowingTailRef,
  hasOlderEvents,
  hasNewerEvents,
  fetchOlderEvents,
  fetchNewerEvents,
  isFetchingOlder,
  isFetchingNewer,
  workspaceId,
  streamId,
  highlightMessageId,
  firstUnreadEventId,
  isDividerDimmed,
  hideSessionCards,
  newMessageFlash,
  isSearchOpen,
  batch,
  batchPointerHandlers,
  conversationOverlay,
  onJumpToDate,
  floatingChromeHidden,
  edgePaginationRef,
}: {
  visibleItems: TimelineItem[]
  cancelledFollowUpIds: Set<string>
  delegationStatusPatches: Map<string, DelegationStatusChangedEventPayload>
  subagentStatusPatches: Map<string, StreamEvent>
  subagentThreadRun: SubagentThreadRun | null
  botAccessStatusPatches: Map<string, BotAccessStatusChangedEventPayload>
  decisionStatusPatches: Map<string, DecisionResolvedEventPayload>
  callEndedPatches: Map<string, CallEndedEventPayload>
  viewerIsMember?: boolean
  isLoading: boolean
  holdForDeepLink: boolean
  isConfirmedEmpty: boolean
  emptyState?: React.ReactNode
  listRef: React.RefObject<VirtualizerHandle | null>
  scrollerRef: React.RefObject<HTMLDivElement | null>
  registerScroller: (node: HTMLDivElement | null) => void
  contentRef: React.RefObject<HTMLDivElement | null>
  scrollAbortRef: React.MutableRefObject<(() => void) | null>
  isJumpMode: boolean
  userInteractedAtRef: React.MutableRefObject<number>
  shift: boolean
  isInitialSettling: boolean
  onTimelineScroll: () => void
  isFollowingTailRef: React.MutableRefObject<boolean>
  hasOlderEvents: boolean
  hasNewerEvents: boolean
  fetchOlderEvents: () => boolean
  fetchNewerEvents: () => boolean
  isFetchingOlder: boolean
  isFetchingNewer: boolean
  workspaceId: string
  streamId: string
  highlightMessageId?: string | null
  firstUnreadEventId?: string
  isDividerDimmed?: boolean
  hideSessionCards?: boolean
  newMessageFlash?: NewMessageFlash
  isSearchOpen: boolean
  batch?: BatchTimelineState
  batchPointerHandlers?: React.HTMLAttributes<HTMLElement>
  conversationOverlay?: ConversationOverlayContext
  runFoldStore: RunFoldStore
  onJumpToDate: (date: Date) => void
  floatingChromeHidden: boolean
  edgePaginationRef: React.MutableRefObject<() => void>
}) {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const socket = useSocket()
  const stopAgentSession = useStopAgentSession(socket, workspaceId, streamId)

  const promotedMountRef = useRef<{ streamId: string; promoted: boolean } | null>(null)
  if (promotedMountRef.current?.streamId !== streamId) {
    promotedMountRef.current = { streamId, promoted: getDraftPromotionEvents(workspaceId, streamId) !== null }
  }
  const continuesDraft = promotedMountRef.current.promoted

  const [topDayMs, setTopDayMs] = useState<number | null>(null)
  const [datePillVisible, setDatePillVisible] = useState(false)
  const visibleItemsRef = useRef(visibleItems)
  visibleItemsRef.current = visibleItems

  const handleStopSession = useCallback((sessionId: string) => stopAgentSession(sessionId), [stopAgentSession])

  const firstMessageId = useMemo(() => findFirstMessageId(visibleItems), [visibleItems])

  const renderCtx = useMemo<TimelineItemRenderContext>(
    () => ({
      workspaceId,
      streamId,
      runFoldStore,
      highlightMessageId,
      firstUnreadEventId,
      isDividerDimmed,
      hideSessionCards,
      newMessageFlash,
      firstMessageId,
      onStopSession: handleStopSession,
      cancelledFollowUpIds,
      delegationStatusPatches,
      subagentStatusPatches,
      subagentThreadRun,
      botAccessStatusPatches,
      decisionStatusPatches,
      callEndedPatches,
      viewerIsMember,
      batch,
      conversationOverlay,
    }),
    [
      workspaceId,
      streamId,
      runFoldStore,
      highlightMessageId,
      firstUnreadEventId,
      isDividerDimmed,
      hideSessionCards,
      newMessageFlash,
      firstMessageId,
      handleStopSession,
      cancelledFollowUpIds,
      delegationStatusPatches,
      subagentStatusPatches,
      subagentThreadRun,
      botAccessStatusPatches,
      decisionStatusPatches,
      callEndedPatches,
      viewerIsMember,
      batch,
      conversationOverlay,
    ]
  )

  const HYDRATION_RELEASE_BATCH = 8
  const [hydrationWave, setHydrationWave] = useState(0)
  const fullyHydratedRef = useRef(false)
  const lastHydrationStreamRef = useRef(streamId)
  if (lastHydrationStreamRef.current !== streamId) {
    lastHydrationStreamRef.current = streamId
    fullyHydratedRef.current = false
    setHydrationWave(0)
  }
  const itemCount = visibleItems.length
  useEffect(() => {
    if (phase !== "ready" || fullyHydratedRef.current) return
    if (hydrationWave * HYDRATION_RELEASE_BATCH >= itemCount) {
      fullyHydratedRef.current = true
      return
    }
    const id = requestAnimationFrame(() => setHydrationWave((wave) => wave + 1))
    return () => cancelAnimationFrame(id)
  }, [phase, hydrationWave, itemCount])
  const releasedFromBottom = hydrationWave * HYDRATION_RELEASE_BATCH

  const olderFetchCooldownRef = useRef(0)
  const newerFetchCooldownRef = useRef(0)
  const olderFetchRecheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const FETCH_COOLDOWN_MS = 500

  const handleStartReached = useCallback(() => {
    const followingLiveTail = isFollowingTailRef.current
    const el = scrollerRef.current
    const scrollerScrollable = followingLiveTail && el ? el.scrollHeight > el.clientHeight + 1 : false
    if (!shouldPrefetchOlderHistory({ followingLiveTail, scrollerScrollable, hasOlderEvents, isFetchingOlder })) return
    const now = performance.now()
    if (now < olderFetchCooldownRef.current) {
      if (olderFetchRecheckTimerRef.current === null) {
        olderFetchRecheckTimerRef.current = setTimeout(() => {
          olderFetchRecheckTimerRef.current = null
          edgePaginationRef.current()
        }, olderFetchCooldownRef.current - now)
      }
      return
    }
    const started = fetchOlderEvents()
    if (started !== false) {
      olderFetchCooldownRef.current = now + FETCH_COOLDOWN_MS
    }
  }, [hasOlderEvents, isFetchingOlder, fetchOlderEvents, isFollowingTailRef, scrollerRef])

  const handleEndReached = useCallback(() => {
    if (!hasNewerEvents || isFetchingNewer) return
    const now = performance.now()
    if (now < newerFetchCooldownRef.current) return
    const started = fetchNewerEvents()
    if (started !== false) {
      newerFetchCooldownRef.current = now + FETCH_COOLDOWN_MS
    }
  }, [hasNewerEvents, isFetchingNewer, fetchNewerEvents])

  const updateDatePill = useCallback(() => {
    const list = listRef.current
    const el = scrollerRef.current
    if (!list || !el) return
    let idx: number
    try {
      idx = list.findItemIndex(list.scrollOffset)
    } catch {
      return
    }
    const items = visibleItemsRef.current
    let day: number | null = null
    for (let i = Math.max(0, idx); i < items.length && day == null; i++) day = itemDayStartMs(items[i])
    if (day == null)
      for (let i = Math.min(idx, items.length - 1); i >= 0 && day == null; i--) day = itemDayStartMs(items[i])
    setTopDayMs((prev) => (prev === day ? prev : day))
    const show = el.scrollTop > 40 && !isSearchOpen && !batch?.enabled && !isFetchingOlder && !isInitialSettling
    setDatePillVisible((prev) => (prev === show ? prev : show))
  }, [listRef, scrollerRef, isSearchOpen, batch?.enabled, isFetchingOlder, isInitialSettling])

  const handleScroll = useCallback(() => {
    onTimelineScroll()
    updateDatePill()
    if (
      !shouldRunEdgePagination({
        scrollRefineActive: scrollAbortRef.current !== null,
        isJumpMode,
        userInteractedAt: userInteractedAtRef.current,
      })
    ) {
      return
    }
    const el = scrollerRef.current
    if (!el) return
    const { reachedStart, reachedEnd } = computeScrollEdges({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      prefetchPx: EDGE_PREFETCH_PX,
    })
    if (reachedStart) handleStartReached()
    if (reachedEnd) handleEndReached()
  }, [
    onTimelineScroll,
    updateDatePill,
    scrollAbortRef,
    isJumpMode,
    userInteractedAtRef,
    scrollerRef,
    handleStartReached,
    handleEndReached,
  ])
  edgePaginationRef.current = handleScroll

  useEffect(() => {
    return () => {
      if (olderFetchRecheckTimerRef.current !== null) clearTimeout(olderFetchRecheckTimerRef.current)
      olderFetchRecheckTimerRef.current = null
    }
  }, [streamId])

  useEffect(() => {
    const id = requestAnimationFrame(() => handleScroll())
    return () => cancelAnimationFrame(id)
  }, [visibleItems.length, handleScroll])

  const didInitialJumpRef = useRef(false)
  const lastJumpStreamRef = useRef(streamId)
  if (lastJumpStreamRef.current !== streamId) {
    lastJumpStreamRef.current = streamId
    didInitialJumpRef.current = false
  }
  useLayoutEffect(() => {
    if (didInitialJumpRef.current || !highlightMessageId) return
    const idx = findMessageItemIndex(visibleItems, highlightMessageId)
    if (idx < 0) return
    try {
      listRef.current?.scrollToIndex(idx, { align: "center" })
    } catch {}
    didInitialJumpRef.current = true
  }, [highlightMessageId, visibleItems, listRef])

  useLayoutEffect(() => {
    const toggled = runFoldStore.toggledRun
    if (!toggled) return
    runFoldStore.toggledRun = null
    const idx = findMessageItemIndex(visibleItems, toggled.headMessageId)
    if (idx < 0) return
    const scroller = scrollerRef.current
    const rowOf = (messageId: string) =>
      scroller?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)
    const focusOnceShown = (find: () => HTMLElement | null | undefined, framesLeft = 5) => {
      if (document.activeElement !== document.body && document.activeElement !== null) return
      const target = find()
      target?.focus({ preventScroll: true })
      if (document.activeElement !== target && framesLeft > 0) {
        requestAnimationFrame(() => focusOnceShown(find, framesLeft - 1))
      }
    }

    if (!toggled.collapsed) {
      const next = visibleItems[idx + 1]
      const firstRevealedId =
        next?.type === "event" ? (next.event.payload as { messageId?: string })?.messageId : undefined
      if (!firstRevealedId) return
      focusOnceShown(() => {
        const row = rowOf(firstRevealedId)
        if (row && !row.hasAttribute("tabindex")) {
          row.tabIndex = -1
          row.addEventListener("blur", () => row.removeAttribute("tabindex"), { once: true })
        }
        return row
      })
      return
    }

    const head = rowOf(toggled.headMessageId)
    if (!scroller || !head || head.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
      try {
        listRef.current?.scrollToIndex(idx, { align: "start" })
      } catch {}
    }
    focusOnceShown(() => rowOf(toggled.headMessageId)?.querySelector<HTMLElement>("[data-run-fold-toggle]"))
  }, [visibleItems, runFoldStore, listRef, scrollerRef])

  const reservedTopSpacer = isSearchOpen || batch?.enabled
  const isNarrowViewport = useIsMobile()
  const headerSpacerPx = isNarrowViewport ? STREAM_HEADER_SPACER_PX : STREAM_HEADER_SPACER_SM_PX
  const startMargin = reservedTopSpacer ? BAR_TOP_SPACER_PX : headerSpacerPx

  const isReady =
    !isLoading && !holdForDeepLink && (isConfirmedEmpty || (visibleItems.length > 0 && !isInitialSettling))
  const loadingPhase = useCoordinatedPhase({ isLoading: !isReady, isReady })
  const skeleton = phase === "skeleton" || loadingPhase === "skeleton" ? <TimelineSkeleton /> : null

  const hasRenderedContent = useRenderedContentLatch(visibleItems.length)
  const rowCacheRef = useRef(new Map<string, RowCacheEntry>())

  if (isLoading || holdForDeepLink) {
    return skeleton
  }

  if (visibleItems.length === 0 && isConfirmedEmpty) {
    return (
      <div className="flex h-full items-center justify-center">
        {emptyState ?? (
          <div className="text-center">
            <p className="text-muted-foreground">No messages yet</p>
            <p className="mt-1 text-sm text-muted-foreground">Start the conversation by sending a message below</p>
          </div>
        )}
      </div>
    )
  }

  const rowCache = new Map<string, RowCacheEntry>()
  const scrollerItems = visibleItems.map((item, index) => {
    const key = getTimelineItemKey(item)
    const props: TimelineItemContentProps = {
      item,
      ctx: renderCtx,
      deferSecondaryHydration:
        !fullyHydratedRef.current && (phase !== "ready" || index < visibleItems.length - releasedFromBottom),
    }
    const cached = rowCacheRef.current.get(key)
    const entry =
      cached && timelineRowPropsEqual(cached.props, props)
        ? cached
        : { props, node: <TimelineItemContent {...props} /> }
    rowCache.set(key, entry)
    return { key, node: entry.node }
  })
  rowCacheRef.current = rowCache

  return (
    <VirtualizedScroller
      scrollKey={streamId}
      items={scrollerItems}
      registerScroller={registerScroller}
      scrollerRef={scrollerRef}
      listRef={listRef}
      contentRef={contentRef}
      shift={shift}
      isInitialSettling={isInitialSettling}
      onScroll={handleScroll}
      startMargin={{ heightPx: startMargin }}
      hasRenderedContent={hasRenderedContent}
      className={cn(batch?.enabled && "select-none")}
      data-suppress-pull-refresh="true"
      data-stream-scroller={streamId}
      scrollerProps={batchPointerHandlers}
      itemClassName="relative mx-auto max-w-[800px]"
      footer={<ComposerFooterSpacer />}
      skeleton={skeleton}
      overlay={
        <StreamDateHeader
          dayStartMs={topDayMs}
          visible={datePillVisible && !floatingChromeHidden}
          onJumpToDate={onJumpToDate}
          scrollerRef={scrollerRef}
        />
      }
      mask={
        continuesDraft ? (
          <EventList
            timelineItems={visibleItems}
            isLoading={false}
            workspaceId={workspaceId}
            streamId={streamId}
            viewerIsMember={viewerIsMember}
            batch={batch}
          />
        ) : undefined
      }
    />
  )
})

const ComposerFooterSpacer = () => <div aria-hidden style={{ height: "var(--composer-height, 0px)" }} />

type MovePhase = "validating" | "validated" | "moving"

function MoveStatusRow({ phase }: { phase: MovePhase }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="flex min-h-[1.75rem] items-center gap-2 text-[13px] leading-none tabular-nums"
    >
      {phase === "validating" && (
        <>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground/80" aria-hidden />
          <span className="text-muted-foreground">Verifying…</span>
        </>
      )}
      {phase === "validated" && (
        <>
          <span
            aria-hidden
            className={cn(
              "grid h-4 w-4 shrink-0 place-content-center rounded-full",
              "bg-emerald-500/15 text-emerald-600",
              "animate-in fade-in zoom-in-50 duration-300"
            )}
          >
            <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
          </span>
          <span className="font-medium text-emerald-600">Verified</span>
        </>
      )}
      {phase === "moving" && (
        <>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" aria-hidden />
          <span className="text-foreground">Moving…</span>
        </>
      )}
    </div>
  )
}

function BatchSelectionBar({ count, onCancel }: { count: number; onCancel: () => void }) {
  const hint = count === 0 ? "Tap messages to select" : "Drag onto a message above to move"

  return (
    <div
      className={cn(
        "absolute top-0 left-0 right-0 z-20",
        "flex items-center gap-2 px-2 py-1.5 sm:px-4 sm:py-2",
        "bg-background/95 backdrop-blur-sm border-b shadow-sm"
      )}
      style={{ userSelect: "none" }}
    >
      <div className="flex items-center gap-2 shrink-0">
        <span
          className={cn(
            "inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-full",
            "text-xs font-medium tabular-nums tracking-tight transition-colors",
            count > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
          )}
          aria-live="polite"
        >
          {count}
        </span>
        <span className="hidden sm:inline text-sm font-medium">
          {count === 1 ? "message selected" : "messages selected"}
        </span>
      </div>

      <div className="ml-auto flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Move className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{hint}</span>
      </div>

      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onCancel} aria-label="Cancel selection">
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}

function SplitSelectionBar({
  count,
  workspaceId,
  conversations,
  colorIndexById,
  busy,
  onMoveToExisting,
  onCreateNew,
  onCancel,
}: {
  count: number
  workspaceId: string
  conversations: ConversationWithStaleness[]
  colorIndexById?: ReadonlyMap<string, number>
  busy: boolean
  onMoveToExisting: (conversationId: string) => void
  onCreateNew: () => void
  onCancel: () => void
}) {
  const disabled = count === 0 || busy
  const streams = useWorkspaceStreams(workspaceId)

  return (
    <div
      className={cn(
        "absolute top-0 left-0 right-0 z-20",
        "flex items-center gap-2 px-2 py-1.5 sm:px-4 sm:py-2",
        "bg-background/95 backdrop-blur-sm border-b shadow-sm"
      )}
      style={{ userSelect: "none" }}
    >
      <div className="flex items-center gap-2 shrink-0">
        <span
          className={cn(
            "inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-full",
            "text-xs font-medium tabular-nums tracking-tight transition-colors",
            count > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
          )}
          aria-live="polite"
        >
          {count}
        </span>
        <span className="hidden sm:inline text-sm font-medium">
          {count === 1 ? "message selected" : "messages selected"}
        </span>
      </div>

      <div className="ml-auto flex items-center gap-1.5 shrink-0">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              className="h-7 gap-1.5"
              disabled={disabled}
              aria-label="Move selected messages to a conversation"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Move className="h-3.5 w-3.5" aria-hidden />
              )}
              <span>Move to…</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[50dvh] w-64 overflow-y-auto">
            <DropdownMenuItem onSelect={() => onCreateNew()} className="gap-2">
              <Plus className="h-4 w-4 shrink-0" aria-hidden />
              <span>New conversation</span>
            </DropdownMenuItem>
            {conversations.length > 0 && <DropdownMenuSeparator />}
            {conversations.map((conversation) => (
              <DropdownMenuItem
                key={conversation.id}
                onSelect={() => onMoveToExisting(conversation.id)}
                className="gap-2"
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: conversationColor(colorIndexById?.get(conversation.id) ?? 0) }}
                />
                <span className="min-w-0 flex-1 truncate">
                  {effectiveConversationTitle(
                    conversation,
                    streams.find((stream) => stream.id === conversation.streamId)
                  ) || "Untitled conversation"}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {conversation.messageIds.length}
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          disabled={busy}
          onClick={onCancel}
          aria-label="Cancel selection"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  )
}
