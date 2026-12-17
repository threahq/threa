import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Check, ChevronRight, ChevronUp, Layers, Loader2, Plus, Sparkles, X } from "lucide-react"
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
import type { ConversationWithStaleness } from "@threahq/types"
import type { CardRevealResult } from "@/components/board/board-feed"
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
import { ConversationStrip, type TimelineStripSource } from "./conversation-strip"
import { buildStripModel } from "./strip-model"
import { useWorkspaceDmPeers, useWorkspaceStreams, useWorkspaceUsers } from "@/stores/workspace-store"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { resolveStreamName } from "@/lib/streams"
import { formatMonthYear } from "@/lib/dates"
import { foldForSearch } from "@/lib/fuzzy"

export type ConversationReveal =
  | { kind: "timeline"; jumpToMessage: (messageId: string) => void; strip?: TimelineStripSource }
  | { kind: "board"; revealCard: (conversationId: string) => Promise<CardRevealResult> }

type RowSeek = { conversationId: string; state: "seeking" | "unreachable" }

const NO_CONVERSATIONS: ReadonlySet<string> = new Set()

const FIND_THRESHOLD = 8
const FIND_ROW_LIMIT = 50

function conversationCountLabel(count: number): string {
  return count === 1 ? "1 conversation" : `${count} conversations`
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
  const [seek, setSeek] = useState<RowSeek | null>(null)
  const [query, setQuery] = useState("")
  const [folds, setFolds] = useState(FOLDED_MONTHS)
  const { model, focusedConversationId, onToggleFocus } = overlay
  const listed = list.status === "ready"

  const { loadedConversationIds, inViewIds } = list
  const selectConversation = useCallback(
    (conversationId: string) => {
      const focusing = focusedConversationId !== conversationId
      onToggleFocus(conversationId)
      if (reveal.kind === "board") {
        setSeek({ conversationId, state: "seeking" })
        void reveal.revealCard(conversationId).then((result) =>
          setSeek((current) => {
            if (current?.conversationId !== conversationId) return current
            return result === "unreachable" ? { conversationId, state: "unreachable" } : null
          })
        )
        return
      }
      if (!focusing || loadedConversationIds.has(conversationId)) return
      const firstMessageId = model.firstMessageIdById.get(conversationId)
      if (firstMessageId) reveal.jumpToMessage(firstMessageId)
    },
    [focusedConversationId, onToggleFocus, reveal, loadedConversationIds, model]
  )

  const strip = reveal.kind === "timeline" ? reveal.strip : undefined
  const stripItems = strip?.items
  const stripModel = useMemo(
    () =>
      stripItems ? buildStripModel({ items: stripItems, days: model.days, listed: model.conversationsById }) : null,
    [stripItems, model.days, model.conversationsById]
  )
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

  const rowProps = useMemo(
    () => ({
      model,
      focusedConversationId,
      inViewIds,
      stripHotIds,
      seek,
      isMobile,
      titleFor,
      onSelect: selectConversation,
      onSplit: setSplitConversationId,
    }),
    [model, focusedConversationId, inViewIds, stripHotIds, seek, isMobile, titleFor, selectConversation]
  )

  return (
    <div
      data-testid="conversation-overlay-panel"
      className={cn("absolute right-2 z-20 flex justify-end", !isMobile && (topBarOpen ? "top-14" : "top-2"))}
      style={isMobile ? { bottom: "calc(var(--composer-height, 0px) + 2.5rem)" } : undefined}
    >
      {collapsed ? (
        <button
          type="button"
          aria-label="Show conversations in view"
          onClick={() => setUserCollapsed(false)}
          className="flex items-center gap-1.5 rounded-full border border-border/60 bg-background/95 px-2.5 py-1.5 shadow-md backdrop-blur-sm transition-colors hover:bg-accent [@media(pointer:coarse)]:min-h-10"
        >
          <Layers className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          {inViewConversations.slice(0, 6).map((conversation) => (
            <span
              key={conversation.id}
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: conversationColor(model.colorIndexById.get(conversation.id)) }}
            />
          ))}
        </button>
      ) : (
        <section
          aria-label="Conversations"
          className="w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-border/60 bg-popover/95 shadow-lg backdrop-blur-sm"
        >
          <div className="flex items-center gap-0.5 border-b border-border/40 py-1 pl-3 pr-1">
            <h2 className="flex-1 truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {listed && streamName
                ? `${streamName} · ${conversationCountLabel(model.conversations.length)}`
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
              aria-label="Hide conversation overlay"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <div className="relative flex">
            {strip && stripModel && stripModel.segments.length > 0 && (
              <ConversationStrip
                model={stripModel}
                source={strip}
                workspaceId={workspaceId}
                colorIndexById={model.colorIndexById}
                titleFor={stripTitleFor}
                onHighlight={highlightFromStrip}
              />
            )}
            <div className="min-w-0 flex-1">
              {list.status === "ready" ? (
                <WholeStreamList
                  rowProps={rowProps}
                  query={query}
                  onQueryChange={setQuery}
                  openMonths={followed.open}
                  onToggleMonth={toggleMonth}
                />
              ) : (
                <InViewList
                  rowProps={rowProps}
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

interface RowProps {
  model: ConversationOverlayModel
  focusedConversationId: string | null
  inViewIds: ReadonlySet<string>
  stripHotIds: ReadonlySet<string>
  seek: RowSeek | null
  isMobile: boolean
  titleFor: (conversation: OverlayConversation) => string
  onSelect: (conversationId: string) => void
  onSplit: (conversationId: string) => void
}

function InViewList({
  rowProps,
  inViewConversations,
  status,
  onRetry,
}: {
  rowProps: RowProps
  inViewConversations: OverlayConversation[]
  status: Exclude<ConversationListStatus, "ready">
  onRetry: () => void
}) {
  return (
    <div className="max-h-64 overflow-y-auto p-1 scrollbar-thin">
      {inViewConversations.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">No conversations in view</p>
      ) : (
        inViewConversations.map((conversation) => (
          <ConversationRow key={conversation.id} conversation={conversation} {...rowProps} />
        ))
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
  rowProps,
  query,
  onQueryChange,
  openMonths,
  onToggleMonth,
}: {
  rowProps: RowProps
  query: string
  onQueryChange: (query: string) => void
  openMonths: ReadonlySet<string>
  onToggleMonth: (month: string) => void
}) {
  const { model, inViewIds, stripHotIds, titleFor } = rowProps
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

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const pointerInsideRef = useRef(false)
  const [findFocused, setFindFocused] = useState(false)
  const inViewKey = [...inViewIds].sort().join(",")
  const listFollowsReader = !finding && !findFocused
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !listFollowsReader || pointerInsideRef.current) return
    const row = scroller.querySelector<HTMLElement>('[data-in-view="true"]')
    if (!row) return
    const rowTop = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    if (rowTop >= scroller.scrollTop && rowTop + row.offsetHeight <= scroller.scrollTop + scroller.clientHeight) return
    scroller.scrollTop = rowTop
  }, [inViewKey, listFollowsReader])

  return (
    <>
      {model.conversations.length > FIND_THRESHOLD && (
        <div className="border-b border-border/40 p-1.5">
          <Input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onFocus={() => setFindFocused(true)}
            onBlur={() => setFindFocused(false)}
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
      <div
        ref={scrollerRef}
        onPointerEnter={() => {
          pointerInsideRef.current = true
        }}
        onPointerLeave={() => {
          pointerInsideRef.current = false
        }}
        className="max-h-[min(20rem,45dvh)] overflow-y-auto p-1 scrollbar-thin"
      >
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
          if (entry.kind === "conversation") {
            return <ConversationRow key={entry.conversation.id} conversation={entry.conversation} {...rowProps} />
          }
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
                  "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent disabled:hover:bg-transparent [@media(pointer:coarse)]:min-h-10",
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
              {open &&
                entry.conversations.map((conversation) => (
                  <ConversationRow key={conversation.id} conversation={conversation} {...rowProps} />
                ))}
            </div>
          )
        })}
      </div>
    </>
  )
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  model,
  focusedConversationId,
  inViewIds,
  stripHotIds,
  seek,
  isMobile,
  titleFor,
  onSelect,
  onSplit,
}: RowProps & { conversation: OverlayConversation }) {
  const colorIndex = model.colorIndexById.get(conversation.id)
  const isFocused = focusedConversationId === conversation.id
  const inView = inViewIds.has(conversation.id)
  const stripHot = stripHotIds.has(conversation.id)
  const rowSeek = seek?.conversationId === conversation.id ? seek.state : null
  const title = titleFor(conversation)
  return (
    <div
      data-in-view={inView}
      data-strip-hot={stripHot || undefined}
      className={cn(
        "group/row flex w-full items-center rounded-md pr-1 transition-colors hover:bg-accent",
        stripHot && "bg-accent",
        focusedConversationId != null && !isFocused && "opacity-50"
      )}
      style={isFocused ? { backgroundColor: conversationColor(colorIndex, 0.12) } : undefined}
    >
      <button
        type="button"
        onClick={() => onSelect(conversation.id)}
        aria-pressed={isFocused}
        aria-busy={rowSeek === "seeking"}
        title={title}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs [@media(pointer:coarse)]:min-h-10",
          isFocused && "font-medium",
          !inView && !isFocused && "text-muted-foreground"
        )}
      >
        <span
          aria-hidden
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: conversationColor(colorIndex, inView || isFocused ? undefined : 0.45) }}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{title}</span>
          {inView && <span className="sr-only">On screen</span>}
          {rowSeek === "unreachable" && (
            <span role="status" className="block truncate text-[11px] font-normal text-muted-foreground">
              Not on the Board
            </span>
          )}
        </span>
        {rowSeek === "seeking" ? (
          <Loader2 aria-label="Finding its card" className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <span className="shrink-0 tabular-nums text-muted-foreground">{conversation.messageCount}</span>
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
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
      </button>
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
              "hidden max-w-[40%] items-center gap-1.5 rounded-full border px-2 py-0.5 min-[1120px]:inline-flex",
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
                  <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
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
                  "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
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
              "mt-1 flex w-full items-center gap-3 rounded-lg border-t border-border/60 px-3 py-2.5 text-left text-sm transition-colors",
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
