import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type UIEvent,
} from "react"
import { Check, ChevronRight, ChevronUp, ConversationIcon, LoaderCircle, Plus, Split, X } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConversationSplitDialog } from "@/components/conversations/conversation-split-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useIsMobile } from "@/hooks/use-mobile"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { MentionIndicator } from "@/components/mention-indicator"
import type { ConversationWithStaleness } from "@threahq/types"
import {
  FOLDED_MONTHS,
  conversationColor,
  conversationMatchesQuery,
  foldedMonthOf,
  followMonthFolds,
  groupConversationList,
  keepNewestRows,
  sortConversationsByTemporalProximity,
  toggleMonthFold,
  type ConversationOverlayContext,
  type ConversationOverlayModel,
  type ConversationRowAnnotation,
  type OverlayConversation,
} from "./model"
import type { ConversationListStatus, ConversationOverlayList } from "./use-conversation-overlay"
import { ConversationOverlayRowProvider } from "./row-context"
import {
  ConversationStrip,
  type FeedStripSource,
  type StripSource,
  type TimelineStripSource,
} from "./conversation-strip"
import { buildFeedStripModel, buildStripModel, marksByConversation, type ConversationMarks } from "./strip-model"
import { conversationParts, type ConversationPart } from "./parts-model"
import { PartStepper, usePartStepper } from "./part-stepper"
import { useWorkspaceDmPeers, useWorkspaceStreams, useWorkspaceUsers } from "@/stores/workspace-store"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { resolveStreamName } from "@/lib/streams"
import { formatMonthYear } from "@/lib/dates"
import { foldForSearch } from "@/lib/fuzzy"
import type { JumpResult, JumpState } from "./jump"

export type ConversationReveal =
  | {
      kind: "timeline"
      jumpToMessage: (messageId: string) => Promise<JumpResult>
      cancelJump: () => void
      strip?: TimelineStripSource
    }
  | {
      kind: "board"
      revealCard: (conversationId: string) => Promise<JumpResult>
      cancelJump: () => void
      strip?: FeedStripSource
    }

type PanelJump = { origin: "row" | "strip" | "stepper"; key: string; conversationId: string | null; state: JumpState }

const NO_CONVERSATIONS: ReadonlySet<string> = new Set()
const NO_MARKS: ReadonlyMap<string, ConversationMarks> = new Map()

const FIND_THRESHOLD = 8
const FIND_ROW_LIMIT = 50
const READER_GESTURE_MS = 600
const LIST_IN_USE_MS = 1500
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "])
const READER_GESTURES = ["wheel", "touchmove", "pointerdown", "keydown"] as const

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"))
}

function isScrollInput(event: Event): boolean {
  return !(event instanceof KeyboardEvent) || (SCROLL_KEYS.has(event.key) && !isTyping(event.target))
}

function useReaderScroll(source: StripSource | undefined, onReaderScroll: () => void): () => boolean {
  const gestureAtRef = useRef(-Infinity)
  const notify = useStableCallback(onReaderScroll)
  useEffect(() => {
    const onGesture = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-panel-control]")) {
        gestureAtRef.current = -Infinity
        return
      }
      if (!isTyping(event.target) && isScrollInput(event)) gestureAtRef.current = performance.now()
    }
    for (const type of READER_GESTURES) document.addEventListener(type, onGesture, { capture: true, passive: true })
    const unsubscribe = source?.subscribeViewport(() => {
      const now = performance.now()
      if (now - gestureAtRef.current >= READER_GESTURE_MS) return
      gestureAtRef.current = now
      notify()
    })
    return () => {
      for (const type of READER_GESTURES) document.removeEventListener(type, onGesture, { capture: true })
      unsubscribe?.()
    }
  }, [source, notify])
  return useCallback(() => performance.now() - gestureAtRef.current < READER_GESTURE_MS, [])
}

function useListFollowGate(listRef: RefObject<HTMLElement | null>, readerScrolling: () => boolean) {
  const listUsedAtRef = useRef(-Infinity)
  const hoveredRef = useRef(false)
  const followedTopRef = useRef<number | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const onUse = (event: Event) => {
      if (isScrollInput(event)) listUsedAtRef.current = performance.now()
    }
    for (const type of READER_GESTURES) list.addEventListener(type, onUse, { passive: true })
    return () => {
      for (const type of READER_GESTURES) list.removeEventListener(type, onUse)
    }
  }, [listRef])
  const listHandlers = useMemo(
    () => ({
      onPointerEnter: (event: ReactPointerEvent) => {
        if (event.pointerType !== "touch") hoveredRef.current = true
      },
      onPointerLeave: () => {
        hoveredRef.current = false
      },
      onScroll: (event: UIEvent<HTMLElement>) => {
        if (event.currentTarget.scrollTop === followedTopRef.current) return
        followedTopRef.current = null
        listUsedAtRef.current = performance.now()
      },
    }),
    []
  )
  const mayFollow = useCallback(() => {
    const list = listRef.current
    return (
      list !== null &&
      readerScrolling() &&
      performance.now() - listUsedAtRef.current >= LIST_IN_USE_MS &&
      !hoveredRef.current &&
      !list.contains(document.activeElement)
    )
  }, [listRef, readerScrolling])
  const followedTo = useCallback((top: number) => {
    followedTopRef.current = top
  }, [])
  return { listHandlers, mayFollow, followedTo }
}

function conversationCountLabel(count: number): string {
  return count === 1 ? "1 conversation" : `${count} conversations`
}

function usePanelJump(cancelJump: () => void) {
  const [jump, setJump] = useState<PanelJump | null>(null)
  const tokenRef = useRef(0)
  const pendingRef = useRef(false)
  const stop = useStableCallback(() => {
    tokenRef.current++
    if (!pendingRef.current) return
    pendingRef.current = false
    cancelJump()
  })
  useEffect(() => stop, [stop])
  const track = useCallback(
    (target: Omit<PanelJump, "state">, run: () => Promise<JumpResult>) => {
      stop()
      const token = tokenRef.current
      pendingRef.current = true
      setJump({ ...target, state: "pending" })
      return run()
        .catch(() => "unreachable" as const)
        .then((result) => {
          if (tokenRef.current !== token) return result
          pendingRef.current = false
          setJump(result === "unreachable" ? { ...target, state: "failed" } : null)
          return result
        })
    },
    [stop]
  )
  const clear = useCallback(() => {
    stop()
    setJump(null)
  }, [stop])
  return { jump, track, clear }
}

export function ConversationOverlayPanel({
  overlay,
  list,
  reveal,
  workspaceId,
  streamId,
  inViewConversations,
  onClose,
  topBarOpen = false,
}: {
  overlay: ConversationOverlayContext
  list: ConversationOverlayList
  reveal: ConversationReveal
  workspaceId: string
  streamId: string
  inViewConversations: OverlayConversation[]
  onClose: () => void
  topBarOpen?: boolean
}) {
  const isMobile = useIsMobile()
  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const streamName = resolveStreamName(streamId, { streams, users, dmPeers }, "generic")
  const titleFor = useCallback(
    (conversation: OverlayConversation) =>
      effectiveConversationTitle(
        conversation,
        streams.find((stream) => stream.id === conversation.streamId)
      ) || "Untitled conversation",
    [streams]
  )
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null)
  const collapsed = userCollapsed ?? isMobile
  const [splitConversationId, setSplitConversationId] = useState<string | null>(null)
  const { jump, track, clear: clearJump } = usePanelJump(reveal.cancelJump)
  const [query, setQuery] = useState("")
  const [folds, setFolds] = useState(FOLDED_MONTHS)
  const { model, focusedConversationId, onToggleFocus } = overlay
  const listed = list.status === "ready"
  const { loadedConversationIds, inViewIds } = list

  const selectConversation = useStableCallback((conversationId: string) => {
    const focusing = focusedConversationId !== conversationId
    onToggleFocus(conversationId)
    if (!focusing) {
      clearJump()
      return
    }
    if (reveal.kind === "board") {
      void track({ origin: "row", key: conversationId, conversationId }, () => reveal.revealCard(conversationId))
      return
    }
    const firstMessageId = model.firstMessageIdById.get(conversationId)
    if (loadedConversationIds.has(conversationId) || !firstMessageId) {
      clearJump()
      return
    }
    void track({ origin: "row", key: conversationId, conversationId }, () => reveal.jumpToMessage(firstMessageId))
  })
  const jumpConversationId = jump?.conversationId ?? null
  useEffect(() => {
    if (jumpConversationId !== null && jumpConversationId !== focusedConversationId) clearJump()
  }, [jumpConversationId, focusedConversationId, clearJump])

  const timelineStrip = reveal.kind === "timeline" ? reveal.strip : undefined
  const feedStrip = reveal.kind === "board" ? reveal.strip : undefined
  const strip: StripSource | undefined = timelineStrip ?? feedStrip
  const stripItems = timelineStrip?.items
  const feedRows = feedStrip?.rows
  const stripModel = useMemo(() => {
    if (stripItems) return buildStripModel({ items: stripItems, days: model.days, listed: model.conversationsById })
    return feedRows ? buildFeedStripModel(feedRows) : null
  }, [stripItems, feedRows, model.days, model.conversationsById])
  const marks = useMemo(() => (stripItems ? marksByConversation(stripItems) : NO_MARKS), [stripItems])
  const [stripHotIds, setStripHotIds] = useState<ReadonlySet<string>>(NO_CONVERSATIONS)
  const highlightFromStrip = useCallback(
    (conversationIds: readonly string[]) =>
      setStripHotIds(conversationIds.length === 0 ? NO_CONVERSATIONS : new Set(conversationIds)),
    []
  )
  const stripTitleFor = useCallback(
    (conversationId: string) => {
      const conversation = model.conversationsById.get(conversationId)
      return conversation ? titleFor(conversation) : "Untitled conversation"
    },
    [model, titleFor]
  )
  const goToDay = useStableCallback((day: string) => {
    if (!timelineStrip) return
    releaseStepper()
    void track({ origin: "strip", key: day, conversationId: null }, () => timelineStrip.goToDay(day))
  })
  const dayJump = jump?.origin === "strip" ? { day: jump.key, state: jump.state } : null

  const focusedParts = useMemo(
    () =>
      stripItems && focusedConversationId ? conversationParts(stripItems, model.days, focusedConversationId) : null,
    [stripItems, model.days, focusedConversationId]
  )
  const stepTo = useStableCallback((part: ConversationPart): Promise<JumpResult> => {
    if (part.kind === "loaded") {
      clearJump()
      timelineStrip?.scrollToItem(part.firstIndex)
      return Promise.resolve("shown")
    }
    if (reveal.kind !== "timeline") return Promise.resolve("unreachable")
    return track({ origin: "stepper", key: part.key, conversationId: focusedConversationId }, () =>
      reveal.jumpToMessage(part.key)
    )
  })
  const { stepper, release: releaseStepper } = usePartStepper({
    conversationId: focusedConversationId,
    parts: focusedParts,
    source: timelineStrip,
    onStep: stepTo,
  })
  const stepperJump = jump?.origin === "stepper" ? jump.state : null
  const readerScrolling = useReaderScroll(strip, releaseStepper)
  const focusedConversation = focusedConversationId ? model.conversationsById.get(focusedConversationId) : undefined
  const stepperNode =
    stepper && focusedConversation ? (
      <PartStepper stepper={stepper} jump={stepperJump} title={titleFor(focusedConversation)} />
    ) : null

  const autoMonthsKey = [...inViewIds, ...(focusedConversationId ? [focusedConversationId] : [])]
    .map((id) => foldedMonthOf(model, id))
    .filter((month): month is string => month !== null)
    .sort()
    .join(",")
  const autoMonths = useMemo(() => new Set(autoMonthsKey ? autoMonthsKey.split(",") : []), [autoMonthsKey])
  const followed = followMonthFolds(folds, autoMonths)
  if (followed !== folds) setFolds(followed)
  const toggleMonth = useCallback(
    (month: string) => setFolds((current) => toggleMonthFold(current, month, autoMonths)),
    [autoMonths]
  )

  const sharedRowProps = useMemo<SharedRowProps>(
    () => ({
      colorIndexById: model.colorIndexById,
      isMobile,
      titleFor,
      unreachableLabel: reveal.kind === "board" ? "Not on the Board" : "Couldn't load this conversation",
      seekingLabel: reveal.kind === "board" ? "Finding its card" : "Loading its first message",
      onSelect: selectConversation,
      onSplit: setSplitConversationId,
    }),
    [model.colorIndexById, isMobile, titleFor, reveal.kind, selectConversation]
  )
  const rowJump = jump?.origin === "row" ? jump : null
  const renderRow = (conversation: OverlayConversation) => {
    const focused = focusedConversationId === conversation.id
    const rowMarks = marks.get(conversation.id)
    return (
      <ConversationRow
        key={conversation.id}
        conversation={conversation}
        shared={sharedRowProps}
        focused={focused}
        dimmed={focusedConversationId !== null && !focused}
        inView={inViewIds.has(conversation.id)}
        stripHot={stripHotIds.has(conversation.id)}
        seek={rowJump?.key === conversation.id ? rowJump.state : null}
        newCount={rowMarks?.newCount ?? 0}
        mentions={rowMarks?.mentions ?? 0}
        stepper={focused ? stepperNode : null}
      />
    )
  }

  const showStrip = strip !== undefined && stripModel !== null && stripModel.segments.length > 0

  return (
    <div
      data-testid="conversation-overlay-panel"
      className={cn("absolute right-2 z-20 flex justify-end", !isMobile && (topBarOpen ? "top-14" : "top-2"))}
      style={isMobile ? { bottom: "calc(var(--composer-height, 0px) + 3.5rem)" } : undefined}
    >
      {collapsed ? (
        <div className="flex max-w-[calc(100vw-1rem)] items-center gap-0.5 rounded-control border bg-card shadow-sm">
          <button
            type="button"
            aria-label="Show conversations in view"
            onClick={() => setUserCollapsed(false)}
            className="flex min-w-0 items-center gap-1.5 rounded-control px-2.5 py-1.5 transition-colors hover:bg-accent [@media(pointer:coarse)]:min-h-10"
          >
            {focusedConversation ? (
              <>
                <span
                  aria-hidden
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: conversationColor(model.colorIndexById.get(focusedConversation.id)) }}
                />
                <span className="max-w-[9rem] truncate text-xs font-medium">{titleFor(focusedConversation)}</span>
              </>
            ) : (
              <>
                <ConversationIcon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                {inViewConversations.slice(0, 6).map((conversation) => (
                  <span
                    key={conversation.id}
                    aria-hidden
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: conversationColor(model.colorIndexById.get(conversation.id)) }}
                  />
                ))}
              </>
            )}
          </button>
          {focusedConversation && stepper && (
            <PartStepper stepper={stepper} jump={stepperJump} title={titleFor(focusedConversation)} compact />
          )}
          {focusedConversation && (
            <button
              type="button"
              aria-label={`Clear focus on ${titleFor(focusedConversation)}`}
              onClick={() => onToggleFocus(focusedConversation.id)}
              className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      ) : (
        <section
          aria-label="Conversations"
          className={cn(
            "max-w-[calc(100vw-1rem)] overflow-hidden rounded-surface border border-border/60 bg-popover/95 shadow-lg backdrop-blur-sm",
            showStrip ? "w-[18.5rem]" : "w-64"
          )}
        >
          <div className="flex items-center gap-0.5 border-b border-border/40 py-1 pl-3 pr-1">
            <h2 className="flex-1 truncate text-xs font-medium text-muted-foreground">
              {listed && streamName
                ? `${conversationCountLabel(model.conversations.length)} in ${streamName}`
                : "Conversations in view"}
            </h2>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 rounded-full [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
              onClick={() => setUserCollapsed(true)}
              aria-label="Collapse conversations panel"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 rounded-full [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
              onClick={onClose}
              aria-label="Hide conversations panel"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="relative flex">
            {showStrip && (
              <ConversationStrip
                model={stripModel}
                source={strip}
                workspaceId={workspaceId}
                colorIndexById={model.colorIndexById}
                titleFor={stripTitleFor}
                onHighlight={highlightFromStrip}
                focusedConversationId={focusedConversationId}
                dayJump={dayJump}
                onGoToDay={goToDay}
                onDismissJump={clearJump}
              />
            )}
            <div className="min-w-0 flex-1">
              {list.status === "ready" ? (
                <WholeStreamList
                  model={model}
                  readerScrolling={readerScrolling}
                  inViewIds={inViewIds}
                  stripHotIds={stripHotIds}
                  titleFor={titleFor}
                  renderRow={renderRow}
                  query={query}
                  onQueryChange={setQuery}
                  openMonths={followed.open}
                  onToggleMonth={toggleMonth}
                />
              ) : (
                <InViewList
                  renderRow={renderRow}
                  inViewConversations={inViewConversations}
                  status={list.status}
                  onRetry={list.retry}
                />
              )}
            </div>
          </div>
        </section>
      )}
      <ConversationSplitDialog
        workspaceId={workspaceId}
        streamId={streamId}
        conversationId={splitConversationId}
        open={splitConversationId !== null}
        onOpenChange={(open) => {
          if (!open) setSplitConversationId(null)
        }}
      />
    </div>
  )
}

interface SharedRowProps {
  colorIndexById: ReadonlyMap<string, number>
  isMobile: boolean
  titleFor: (conversation: OverlayConversation) => string
  unreachableLabel: string
  seekingLabel: string
  onSelect: (conversationId: string) => void
  onSplit: (conversationId: string) => void
}

type RenderRow = (conversation: OverlayConversation) => ReactNode

function InViewList({
  renderRow,
  inViewConversations,
  status,
  onRetry,
}: {
  renderRow: RenderRow
  inViewConversations: OverlayConversation[]
  status: Exclude<ConversationListStatus, "ready">
  onRetry: () => void
}) {
  return (
    <div data-panel-control="" className="max-h-64 overflow-y-auto p-1 scrollbar-thin">
      {inViewConversations.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">No conversations in view</p>
      ) : (
        inViewConversations.map(renderRow)
      )}
      {status === "pending" ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">Loading all conversations…</p>
      ) : (
        <div role="alert" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
          <span className="flex-1">Couldn't load all conversations</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs [@media(pointer:coarse)]:h-10"
            onClick={onRetry}
          >
            Retry
          </Button>
        </div>
      )}
    </div>
  )
}

function WholeStreamList({
  model,
  readerScrolling,
  inViewIds,
  stripHotIds,
  titleFor,
  renderRow,
  query,
  onQueryChange,
  openMonths,
  onToggleMonth,
}: {
  model: ConversationOverlayModel
  readerScrolling: () => boolean
  inViewIds: ReadonlySet<string>
  stripHotIds: ReadonlySet<string>
  titleFor: (conversation: OverlayConversation) => string
  renderRow: RenderRow
  query: string
  onQueryChange: (query: string) => void
  openMonths: ReadonlySet<string>
  onToggleMonth: (month: string) => void
}) {
  const deferredQuery = useDeferredValue(query)
  const finding = deferredQuery.trim() !== ""

  const foldedTitles = useMemo(
    () => model.conversations.map((conversation) => foldForSearch(titleFor(conversation))),
    [model, titleFor]
  )
  const { entries, omitted } = useMemo(() => {
    if (!finding) return { entries: groupConversationList(model), omitted: 0 }
    const matching = model.conversations.filter((_, index) =>
      conversationMatchesQuery(foldedTitles[index], deferredQuery)
    )
    return keepNewestRows(groupConversationList(model, matching), FIND_ROW_LIMIT)
  }, [model, finding, deferredQuery, foldedTitles])

  const listRef = useRef<HTMLDivElement | null>(null)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const { listHandlers, mayFollow, followedTo } = useListFollowGate(listRef, readerScrolling)
  const inViewKey = [...inViewIds].sort().join(",")
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || finding || !mayFollow()) return
    const row = scroller.querySelector<HTMLElement>('[data-in-view="true"]')
    if (!row) return
    const rowTop = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    if (rowTop >= scroller.scrollTop && rowTop + row.offsetHeight <= scroller.scrollTop + scroller.clientHeight) return
    scroller.scrollTop = rowTop
    followedTo(scroller.scrollTop)
  }, [inViewKey, finding, mayFollow, followedTo])

  return (
    <div ref={listRef} data-panel-control="">
      {(model.conversations.length > FIND_THRESHOLD || query !== "") && (
        <div className="border-b border-border/40 p-1.5">
          <Input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return
              if (query !== "") {
                event.preventDefault()
                event.stopPropagation()
                onQueryChange("")
              } else {
                event.currentTarget.blur()
              }
            }}
            placeholder="Find a conversation"
            aria-label="Find a conversation"
            className="h-7 px-2 md:text-xs [@media(pointer:coarse)]:h-10"
          />
        </div>
      )}
      <div ref={scrollerRef} {...listHandlers} className="max-h-[min(20rem,45dvh)] overflow-y-auto p-1 scrollbar-thin">
        {model.conversations.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No conversations detected yet</p>
        )}
        {finding && entries.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No conversations match</p>
        )}
        {omitted > 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {omitted === 1 ? "1 older match" : `${omitted} older matches`}, keep typing to narrow
          </p>
        )}
        {entries.map((entry) => {
          if (entry.kind === "conversation") return renderRow(entry.conversation)
          const open = finding || openMonths.has(entry.month)
          const holdsInView = entry.conversations.some((conversation) => inViewIds.has(conversation.id))
          const holdsHot = !open && entry.conversations.some((conversation) => stripHotIds.has(conversation.id))
          return (
            <div key={entry.month} role="group" aria-label={formatMonthYear(entry.month)}>
              <button
                type="button"
                aria-expanded={open}
                disabled={finding}
                onClick={() => onToggleMonth(entry.month)}
                data-strip-hot={holdsHot || undefined}
                className={cn(
                  "flex w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent disabled:hover:bg-transparent [@media(pointer:coarse)]:min-h-10",
                  holdsHot && "bg-accent"
                )}
              >
                <ChevronRight
                  aria-hidden
                  className={cn("h-3 w-3 shrink-0 transition-transform", open && "rotate-90")}
                />
                <span className={cn("min-w-0 flex-1 truncate", holdsInView && "text-foreground")}>
                  {formatMonthYear(entry.month)}
                </span>
                <span className="shrink-0 tabular-nums">{entry.count}</span>
              </button>
              {open && entry.conversations.map(renderRow)}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function newLabel(count: number): string {
  return count === 1 ? "1 new message" : `${count} new messages`
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  shared,
  focused,
  dimmed,
  inView,
  stripHot,
  seek,
  newCount,
  mentions,
  stepper,
}: {
  conversation: OverlayConversation
  shared: SharedRowProps
  focused: boolean
  dimmed: boolean
  inView: boolean
  stripHot: boolean
  seek: JumpState | null
  newCount: number
  mentions: number
  stepper: ReactNode
}) {
  const { colorIndexById, isMobile, titleFor, unreachableLabel, seekingLabel, onSelect, onSplit } = shared
  const colorIndex = colorIndexById.get(conversation.id)
  const title = titleFor(conversation)
  return (
    <div data-in-view={inView} data-strip-hot={stripHot || undefined}>
      <div
        className={cn(
          "group/row flex w-full items-center rounded-control pr-1 transition-colors hover:bg-accent",
          stripHot && "bg-accent",
          dimmed && "opacity-50"
        )}
        style={focused ? { backgroundColor: conversationColor(colorIndex, 0.12) } : undefined}
      >
        <button
          type="button"
          onClick={() => onSelect(conversation.id)}
          aria-pressed={focused}
          aria-busy={seek === "pending"}
          title={title}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs [@media(pointer:coarse)]:min-h-10",
            focused && "font-medium",
            !inView && !focused && "text-muted-foreground"
          )}
        >
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: conversationColor(colorIndex, inView || focused ? undefined : 0.45) }}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{title}</span>
            {inView && <span className="sr-only">On screen</span>}
            {newCount > 0 && <span className="sr-only">{newLabel(newCount)}</span>}
            {mentions > 0 && <span className="sr-only">Mentions you</span>}
            {seek === "failed" && (
              <span role="status" className="block truncate text-[11px] font-normal text-muted-foreground">
                {unreachableLabel}
              </span>
            )}
          </span>
          <MentionIndicator count={mentions} />
          {seek === "pending" ? (
            <LoaderCircle aria-label={seekingLabel} className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
          ) : (
            <span
              aria-hidden={newCount > 0}
              className={cn("shrink-0 tabular-nums", newCount > 0 ? "text-primary" : "text-muted-foreground")}
            >
              {newCount > 0 ? `${newCount} new` : conversation.messageCount}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => onSplit(conversation.id)}
          title="Split with AI"
          aria-label="Split this conversation with AI"
          className={cn(
            "ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10",
            isMobile ? "opacity-100" : "opacity-0 group-hover/row:opacity-100"
          )}
        >
          <Split className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
      {stepper}
    </div>
  )
})

function RowTint({ colorIndex }: { colorIndex: number | undefined }) {
  if (colorIndex === undefined) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{
        backgroundColor: conversationColor(colorIndex, 0.045),
        boxShadow: `inset 3px 0 0 ${conversationColor(colorIndex, 0.7)}`,
      }}
    />
  )
}

export function ConversationOverlayRow({
  overlay,
  annotation,
  messageId,
  messageCreatedAt,
  workspaceId = "",
  selectionActive = false,
  children,
}: {
  overlay: ConversationOverlayContext
  annotation: ConversationRowAnnotation
  messageId: string
  messageCreatedAt: string
  workspaceId?: string
  selectionActive?: boolean
  children: ReactNode
}) {
  const { model, focusedConversationId, onReassignMessage, pendingMessageIds, observeRow } = overlay
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = (item: Pick<ConversationWithStaleness, "streamId" | "topicSummary">) =>
    effectiveConversationTitle(
      item,
      streams.find((stream) => stream.id === item.streamId)
    )
  const conversation = annotation.conversationId ? model.conversationsById.get(annotation.conversationId) : undefined
  const conversationId = conversation?.id ?? null
  const colorIndex = conversation ? model.colorIndexById.get(conversation.id) : undefined
  const isDimmed = focusedConversationId != null && annotation.conversationId !== focusedConversationId
  const isPending = pendingMessageIds.has(messageId)
  const [correctionMenuOpen, setCorrectionMenuOpen] = useState(false)
  const conversationCandidates = useMemo(
    () =>
      correctionMenuOpen
        ? sortConversationsByTemporalProximity(model.memberConversations, messageCreatedAt)
        : model.memberConversations,
    [correctionMenuOpen, model.memberConversations, messageCreatedAt]
  )

  const registerRow = useCallback(
    (element: HTMLElement | null) => {
      if (!element || !conversationId) return
      return observeRow(element, conversationId)
    },
    [observeRow, conversationId]
  )

  return (
    <div className={cn("transition-opacity duration-200", isDimmed && "opacity-40 saturate-50")}>
      <div data-testid="conversation-overlay-row" className="group/convrow reveal-host relative" ref={registerRow}>
        <ConversationOverlayRowProvider overlay={overlay} annotation={annotation}>
          {children}
        </ConversationOverlayRowProvider>
        <RowTint colorIndex={colorIndex} />
        {annotation.blockStart && conversation && colorIndex !== undefined && (
          <span
            data-testid="conversation-block-chip"
            title={titleFor(conversation) ?? undefined}
            className={cn(
              "pointer-events-none absolute right-4 top-1.5 z-[5]",
              "hidden max-w-[40%] items-center gap-1.5 rounded-inline border px-2 py-0.5 min-[1120px]:inline-flex",
              "bg-background/85 text-[10px] font-medium leading-4 shadow-sm backdrop-blur-sm",
              "transition-opacity group-hover/convrow:opacity-0"
            )}
            style={{
              borderColor: conversationColor(colorIndex, 0.35),
              color: conversationColor(colorIndex),
            }}
          >
            <span
              aria-hidden
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: conversationColor(colorIndex) }}
            />
            <span className="truncate">{titleFor(conversation) || "Untitled conversation"}</span>
          </span>
        )}
        {!selectionActive && (
          <DropdownMenu open={correctionMenuOpen} onOpenChange={setCorrectionMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Correct conversation for this message"
                title="Correct conversation"
                className={cn(
                  "reveal-actions absolute left-1 top-1/2 z-10 hidden h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full",
                  "border border-border/60 bg-popover shadow-sm sm:flex",
                  isPending && "opacity-100"
                )}
              >
                {isPending ? (
                  <LoaderCircle className="h-3 w-3 animate-spin text-muted-foreground" />
                ) : (
                  <span
                    aria-hidden
                    className="h-2 w-2 rounded-full"
                    style={{
                      backgroundColor: conversationColor(colorIndex, colorIndex === undefined ? 0.5 : undefined),
                    }}
                  />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="w-64">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                This message belongs to…
              </DropdownMenuLabel>
              {conversationCandidates.map((candidate) => {
                const isCurrent = candidate.id === annotation.conversationId
                const candidateColorIndex = model.colorIndexById.get(candidate.id)
                return (
                  <DropdownMenuItem
                    key={candidate.id}
                    disabled={isCurrent || isPending}
                    onSelect={() => onReassignMessage(messageId, candidate.id)}
                    className="gap-2"
                  >
                    <span
                      aria-hidden
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: conversationColor(candidateColorIndex) }}
                    />
                    <span className="flex-1 truncate">{titleFor(candidate) || "Untitled conversation"}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {candidate.messageIds.length}
                    </span>
                    {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                  </DropdownMenuItem>
                )
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={isPending}
                onSelect={() => onReassignMessage(messageId, null)}
                className="gap-2"
              >
                <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">New conversation</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  )
}

export function ConversationPickerDrawer({
  open,
  onOpenChange,
  overlay,
  annotation,
  messageId,
  messageCreatedAt,
  workspaceId = "",
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  overlay: ConversationOverlayContext
  annotation: ConversationRowAnnotation
  messageId: string
  messageCreatedAt: string
  workspaceId?: string
}) {
  const streams = useWorkspaceStreams(workspaceId)
  const titleFor = (item: ConversationWithStaleness) =>
    effectiveConversationTitle(
      item,
      streams.find((stream) => stream.id === item.streamId)
    )
  const { model, onReassignMessage, pendingMessageIds } = overlay
  const isPending = pendingMessageIds.has(messageId)
  const conversationCandidates = useMemo(
    () => sortConversationsByTemporalProximity(model.memberConversations, messageCreatedAt),
    [model.memberConversations, messageCreatedAt]
  )
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerTitle className="px-5 pb-2 pt-1 text-sm font-semibold">This message belongs to…</DrawerTitle>
        <div className="max-h-[60dvh] overflow-y-auto px-2 pb-[max(12px,env(safe-area-inset-bottom))]">
          {conversationCandidates.map((candidate) => {
            const isCurrent = candidate.id === annotation.conversationId
            const colorIndex = model.colorIndexById.get(candidate.id)
            return (
              <button
                key={candidate.id}
                type="button"
                disabled={isCurrent || isPending}
                onClick={() => {
                  if (isCurrent || isPending) return
                  onOpenChange(false)
                  onReassignMessage(messageId, candidate.id)
                }}
                className={cn(
                  "flex w-full items-center gap-3 rounded-control px-3 py-2.5 text-left text-sm transition-colors",
                  isCurrent || isPending ? "opacity-60" : "active:bg-muted/80"
                )}
              >
                <span
                  aria-hidden
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: conversationColor(colorIndex) }}
                />
                <span className="min-w-0 flex-1 truncate">{titleFor(candidate) || "Untitled conversation"}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {candidate.messageIds.length}
                </span>
                {isCurrent && <Check className="h-4 w-4 shrink-0 text-muted-foreground" />}
              </button>
            )
          })}
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              if (isPending) return
              onOpenChange(false)
              onReassignMessage(messageId, null)
            }}
            className={cn(
              "mt-1 flex w-full items-center gap-3 rounded-control border-t border-border/60 px-3 py-2.5 text-left text-sm transition-colors",
              isPending ? "opacity-60" : "active:bg-muted/80"
            )}
          >
            <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">New conversation</span>
          </button>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
