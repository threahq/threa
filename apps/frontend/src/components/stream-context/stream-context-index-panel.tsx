import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { useCachedStreamBootstrap } from "@/hooks/use-cached-stream-bootstrap"
import type { ContextCategory, StreamMember } from "@threahq/types"
import type { VirtualizerHandle } from "virtua"
import { ChevronDown, ChevronRight, Search, WifiOff, X } from "@/components/icons"
import { streamContextApi } from "@/api"
import { useIsOnline } from "@/components/layout/connection-status"
import { extractSearchTerms } from "@/components/search/highlight"
import { SearchFilterChips } from "@/components/search/search-filter-chips"
import { SearchFilterMenu } from "@/components/search/search-filter-menu"
import { SEARCH_DEBOUNCE_MS } from "@/components/search/use-message-search"
import { Input } from "@/components/ui/input"
import { useFormattedDate } from "@/hooks"
import { useCurrentWorkspaceUserId } from "@/hooks/use-current-workspace-user-id"
import { useStreamName } from "@/hooks/use-stream-name"
import { parseSearchQuery, type ParsedFilter } from "@/lib/search-query-parser"
import { contextItemFromCached } from "@/lib/stream-context/from-cached"
import { collapseContextRows, countByCategory, filterContextRows } from "@/lib/stream-context/filter"
import type { ContextItem } from "@/lib/stream-context/types"
import { localStartOfDayMs } from "@/lib/dates"
import { markerIndexForDate, oldestItemIndex } from "@/lib/stream-context/grouping"
import { cn } from "@/lib/utils"
import {
  contextGroupRef,
  seedStreamContextItems,
  useStreamContextOccurrences,
  readStreamContextRows,
  useStreamContextRows,
  type CachedStreamContextItem,
} from "@/stores/stream-context-store"
import { useStreamFromStore } from "@/stores/stream-store"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import { StreamContextRow } from "./stream-context-row"
import { useStreamContextFeed } from "./use-stream-context-feed"
import { useStreamContextScope } from "./use-stream-context-scope"
import {
  chipsFromCounts,
  ContextChipRow,
  filterCategories,
  filterCount,
  ContextEmpty,
  ContextSkeleton,
  ContextTimeline,
  type Filter,
  type StreamContextPanelProps,
} from "./stream-context-chrome"
import { StreamContextDerivedPanel } from "./stream-context-derived-panel"
import { useRevealReady } from "@/contexts"

const SUPPORTED_FILTERS = ["from", "before", "after"] as const
type SupportedFilter = (typeof SUPPORTED_FILTERS)[number]

function isSupported(filter: ParsedFilter): filter is ParsedFilter & { type: SupportedFilter } {
  return (SUPPORTED_FILTERS as readonly string[]).includes(filter.type)
}

const NEXT_PAGE_PREFETCH_MARGIN = "300px"

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_JUMP_PAGES = 10

function landJumpOn(items: ContextItem[], endOfDayMs: number, land: (index: number) => void): void {
  const now = new Date()
  const marker = markerIndexForDate(items, endOfDayMs, now)
  const index = marker === -1 ? oldestItemIndex(items, now) : marker
  if (index !== -1) land(index)
}

export function StreamContextIndexPanel(props: StreamContextPanelProps) {
  const {
    workspaceId,
    streamId,
    filter,
    onFilterChange,
    header,
    onJumpToMessage,
    onOpenThread,
    onOpenMemo,
    onOpenGallery,
  } = props
  const stream = useStreamFromStore(workspaceId, streamId)
  const { rootStreamId, scope } = useStreamContextScope(workspaceId, streamId)
  const rootStream = useStreamFromStore(workspaceId, rootStreamId)
  const isOnline = useIsOnline()
  const users = useWorkspaceUsers(workspaceId)

  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  const live = useSearchState(query, users)
  const debounced = useSearchState(debouncedQuery, users)
  const unsupported = live.parsed.filters.filter((f) => !isSupported(f))

  const countsKey = [
    streamId,
    debounced.parsed.text ?? "",
    debounced.authorId ?? "",
    debounced.before ?? "",
    debounced.after ?? "",
  ].join("|")
  const [heldCounts, setHeldCounts] = useState<{ key: string; counts: Record<ContextCategory, number> } | null>(null)
  const serverCounts = heldCounts?.key === countsKey ? heldCounts.counts : null

  const effectiveFilter: Filter =
    filter !== "all" && serverCounts !== null && filterCount(serverCounts, filter, 0) === 0 ? "all" : filter

  const categories = useMemo(() => filterCategories(effectiveFilter), [effectiveFilter])
  const feed = useStreamContextFeed(workspaceId, streamId, rootStreamId, {
    scope,
    categories,
    q: debounced.parsed.text || undefined,
    from: debounced.authorId ?? undefined,
    before: debounced.before,
    after: debounced.after,
  })
  const { authorId, before, after, searchTerms, supported } = live

  const rows = useStreamContextRows(workspaceId, streamId, rootStreamId, scope)

  const currentUserId = useCurrentWorkspaceUserId(workspaceId)
  const members = useCachedStreamMembers(workspaceId, rootStreamId, streamId)
  const originWorkspaceId = rootStream?.originWorkspaceId
  const authorIds = useMemo(() => {
    if (!members) return undefined
    const ids = new Set(members.map((member) => member.memberId))
    if (currentUserId) ids.add(currentUserId)
    if (originWorkspaceId) {
      for (const user of users) if (user.originWorkspaceId === originWorkspaceId) ids.add(user.id)
    }
    return ids
  }, [members, currentUserId, originWorkspaceId, users])

  const visibleRows = useMemo(
    () =>
      collapseContextRows(
        filterContextRows(rows ?? [], {
          categories,
          terms: searchTerms,
          authorId: authorId ?? undefined,
          before,
          after,
        })
      ),
    [rows, categories, searchTerms, authorId, before, after]
  )
  const localCounts = useMemo(
    () =>
      countByCategory(
        collapseContextRows(
          filterContextRows(rows ?? [], { terms: searchTerms, authorId: authorId ?? undefined, before, after })
        )
      ),
    [rows, searchTerms, authorId, before, after]
  )
  const counts = feed.counts ?? serverCounts ?? localCounts
  const feedCounts = feed.counts
  useEffect(() => {
    if (feedCounts) setHeldCounts({ key: countsKey, counts: feedCounts })
  }, [feedCounts, countsKey])
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0)

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<VirtualizerHandle | null>(null)
  const sentinelRef = useRef<HTMLDivElement | null>(null)

  const renderedRows = useDeferredValue(visibleRows)
  const items = useMemo(
    () => renderedRows.map(contextItemFromCached).filter((item): item is ContextItem => item !== null),
    [renderedRows]
  )

  const [pagingFor, setPagingFor] = useState<number | null>(null)
  const jumping = pagingFor !== null
  const finishPaging = useCallback((generation: number) => {
    setPagingFor((current) => (current === generation ? null : current))
  }, [])
  const jumpGeneration = useRef(0)
  useEffect(() => {
    jumpGeneration.current += 1
  }, [categories, searchTerms, authorId, before, after])
  const [pendingJump, setPendingJump] = useState<{ generation: number; endOfDayMs: number; rows: number } | null>(null)
  const landJump = useCallback((index: number) => {
    listRef.current?.scrollToIndex(index, { align: "start" })
    scrollerRef.current?.focus({ preventScroll: true })
  }, [])
  const jumpToDate = useCallback(
    async (date: Date) => {
      const generation = (jumpGeneration.current += 1)
      const endOfDayMs = localStartOfDayMs(date) + DAY_MS
      const now = new Date()
      const index = markerIndexForDate(items, endOfDayMs, now)
      if (index !== -1 || !feed.hasNextPage) return landJumpOn(items, endOfDayMs, landJump)
      setPagingFor(generation)
      let more: boolean = feed.hasNextPage
      let found = false
      let rows = items.length
      for (let page = 0; !found && page < MAX_JUMP_PAGES && more; page += 1) {
        more = (await feed.fetchNextPage()).hasNextPage
        const fresh = await readStreamContextRows(workspaceId, streamId, rootStreamId, scope)
        const rebuilt = collapseContextRows(
          filterContextRows(fresh, {
            categories,
            terms: searchTerms,
            authorId: authorId ?? undefined,
            before,
            after,
          })
        )
        const candidates = rebuilt.map(contextItemFromCached).filter((item): item is ContextItem => item !== null)
        rows = candidates.length
        found = markerIndexForDate(candidates, endOfDayMs, now) !== -1
        if (jumpGeneration.current !== generation) return finishPaging(generation)
      }
      if (jumpGeneration.current !== generation) return finishPaging(generation)
      finishPaging(generation)
      setPendingJump({ generation, endOfDayMs, rows })
    },
    [
      items,
      feed,
      workspaceId,
      streamId,
      rootStreamId,
      scope,
      categories,
      searchTerms,
      authorId,
      before,
      after,
      landJump,
    ]
  )
  useEffect(() => {
    if (!pendingJump) return
    if (jumpGeneration.current !== pendingJump.generation) return setPendingJump(null)
    if (items.length < pendingJump.rows) return
    setPendingJump(null)
    landJumpOn(items, pendingJump.endOfDayMs, landJump)
  }, [pendingJump, items, landJump])
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  useEffect(() => {
    const node = sentinelRef.current
    if (!node) return
    if (!hasNextPage || isFetchingNextPage) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) fetchNextPage()
      },
      { rootMargin: NEXT_PAGE_PREFETCH_MARGIN }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  const isClientDerived = rootStream?.e2eEnabled || stream?.e2eEnabled || feed.mode === "client"
  const isLoading = rows === undefined || (feed.isLoading && renderedRows.length === 0)
  useRevealReady(!isClientDerived && !isLoading)
  if (isClientDerived) {
    return (
      <StreamContextDerivedPanel {...props} note="This stream is encrypted — its list is built on this device only." />
    )
  }

  const itemsByKey = new Map(renderedRows.map((row) => [row.key, row]))

  const offlineBoundary = !isOnline && (hasNextPage || feed.isError || feed.mode === null)
  const boundaryNode = offlineBoundary ? (
    <div className="mt-2 flex items-center gap-2 rounded-control bg-muted/60 px-3 py-2 text-[11px] text-muted-foreground">
      <WifiOff className="size-3.5 shrink-0" />
      <span>Offline — showing what's cached on this device. Older items load when you reconnect.</span>
    </div>
  ) : null

  let body: React.ReactNode
  if (isLoading) {
    body = <ContextSkeleton />
  } else if (items.length === 0) {
    let emptyMessage: string | undefined
    if (offlineBoundary) emptyMessage = "Nothing from this stream is cached on this device yet."
    else if (searchTerms.length > 0 || supported.length > 0)
      emptyMessage = "No matches in this stream. Try fewer filters."
    body = (
      <div className="flex h-full flex-col">
        <ContextEmpty message={emptyMessage} />
        {boundaryNode}
      </div>
    )
  } else {
    body = (
      <ContextTimeline
        scrollRef={scrollerRef}
        listRef={listRef}
        onJumpToDate={jumpToDate}
        items={items}
        renderItem={(item) => (
          <ContextRowWithOccurrences
            key={item.key}
            item={item}
            row={itemsByKey.get(item.key)!}
            workspaceId={workspaceId}
            streamId={streamId}
            searchTerms={searchTerms}
            filters={{
              q: debounced.parsed.text || undefined,
              from: debounced.authorId ?? undefined,
              before: debounced.before,
              after: debounced.after,
            }}
            onJumpToMessage={onJumpToMessage}
            onOpenThread={onOpenThread}
            onOpenMemo={onOpenMemo}
            onOpenGallery={onOpenGallery}
          />
        )}
        footer={
          <>
            <div ref={sentinelRef} aria-hidden className="h-px" />
            {(isFetchingNextPage || jumping) && <ContextSkeleton />}
            {boundaryNode}
          </>
        }
      />
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {header(total)}

      <div className="flex shrink-0 flex-col gap-1.5 border-b px-3 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search this stream's links, files, memories…"
            aria-label="Search in this stream"
            className="h-7 pl-7 pr-7 text-xs"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-inline p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SearchFilterChips query={query} parsedFilters={live.parsed.filters} onQueryChange={setQuery} />
          <SearchFilterMenu
            workspaceId={workspaceId}
            query={query}
            onQueryChange={setQuery}
            kinds={["from", "after", "before"]}
            userIds={authorIds}
          />
        </div>
        {unsupported.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {unsupported.map((f) => `${f.type}:`).join(", ")} {unsupported.length === 1 ? "is" : "are"} not supported
            here — this list is already scoped to one stream.
          </p>
        )}
        {!isOnline && (searchTerms.length > 0 || supported.length > 0) && (
          <p className="text-[11px] text-muted-foreground">Offline — searching only what's cached on this device.</p>
        )}
      </div>

      {total > 0 && (
        <ContextChipRow chips={chipsFromCounts(counts, total)} active={effectiveFilter} onSelect={onFilterChange} />
      )}

      <div
        ref={scrollerRef}
        tabIndex={-1}
        className="min-h-0 flex-1 [scrollbar-gutter:stable] overflow-y-auto overscroll-contain px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        {body}
      </div>
    </div>
  )
}

function useCachedStreamMembers(
  workspaceId: string,
  rootStreamId: string,
  streamId: string
): StreamMember[] | undefined {
  const root = useCachedBootstrapMembers(workspaceId, rootStreamId)
  const own = useCachedBootstrapMembers(workspaceId, streamId)
  return root ?? own
}

function useCachedBootstrapMembers(workspaceId: string, streamId: string): StreamMember[] | undefined {
  return useCachedStreamBootstrap(workspaceId, streamId, (bootstrap) => bootstrap.members)
}

function useSearchState(query: string, users: { id: string; slug: string }[]) {
  const parsed = useMemo(() => parseSearchQuery(query), [query])
  const supported = useMemo(() => parsed.filters.filter(isSupported), [parsed])
  const fromSlug = supported.find((f) => f.type === "from")?.value ?? null
  const authorId = useMemo(
    () => (fromSlug ? (users.find((u) => u.slug === fromSlug)?.id ?? null) : null),
    [fromSlug, users]
  )
  const searchTerms = useMemo(() => extractSearchTerms(parsed.text), [parsed.text])
  return {
    parsed,
    supported,
    authorId,
    before: isoBound(supported.find((f) => f.type === "before")?.value, "end"),
    after: isoBound(supported.find((f) => f.type === "after")?.value, "start"),
    searchTerms,
  }
}

function isoBound(value: string | undefined, edge: "start" | "end"): string | undefined {
  if (!value) return undefined
  const date = new Date(edge === "start" ? `${value}T00:00:00` : `${value}T23:59:59.999`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

interface RowFilters {
  q?: string
  from?: string
  before?: string
  after?: string
}

function ContextRowWithOccurrences({
  item,
  row,
  workspaceId,
  streamId,
  searchTerms,
  filters,
  onJumpToMessage,
  onOpenThread,
  onOpenMemo,
  onOpenGallery,
}: {
  item: ContextItem
  row: CachedStreamContextItem
  workspaceId: string
  streamId: string
  searchTerms: string[]
  filters: RowFilters
  onJumpToMessage: StreamContextPanelProps["onJumpToMessage"]
  onOpenThread: (threadId: string) => void
  onOpenMemo: (memoId: string) => void
  onOpenGallery: (key: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const expandable = row.occurrenceCount > 1 && row._status !== "pending"

  const jump = (messageId: string) => onJumpToMessage(messageId, row.streamId)

  return (
    <div>
      <StreamContextRow
        workspaceId={workspaceId}
        item={item}
        searchTerms={searchTerms}
        onJumpToMessage={jump}
        onOpenThread={onOpenThread}
        onOpenMemo={onOpenMemo}
        onOpenGallery={onOpenGallery}
      />
      <div className="flex flex-wrap items-center gap-2 pl-[3.75rem] text-[11px] text-muted-foreground">
        {row.streamId !== streamId && <ThreadOrigin workspaceId={workspaceId} threadId={row.streamId} />}
        {expandable && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="flex items-center gap-0.5 rounded-inline hover:text-foreground"
          >
            {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            Shared {row.occurrenceCount} times
          </button>
        )}
      </div>
      {expanded && (
        <OccurrenceList
          row={row}
          workspaceId={workspaceId}
          streamId={streamId}
          filters={filters}
          searchTerms={searchTerms}
          onJump={onJumpToMessage}
        />
      )}
    </div>
  )
}

function ThreadOrigin({ workspaceId, threadId }: { workspaceId: string; threadId: string }) {
  const name = useStreamName(workspaceId, threadId, "noun")
  return <span className="truncate">in {name ?? "a thread"}</span>
}

function OccurrenceList({
  row,
  workspaceId,
  streamId,
  filters,
  searchTerms,
  onJump,
}: {
  row: CachedStreamContextItem
  workspaceId: string
  streamId: string
  filters: RowFilters
  searchTerms: string[]
  onJump: StreamContextPanelProps["onJumpToMessage"]
}) {
  const groupRef = contextGroupRef(row)
  const { scope } = useStreamContextScope(workspaceId, streamId)
  const occurrences = useStreamContextOccurrences(workspaceId, streamId, row.rootStreamId, scope, groupRef)
  const { formatRelative } = useFormattedDate()
  const { q, from, before, after } = filters

  useEffect(() => {
    let cancelled = false
    void streamContextApi
      .occurrences(workspaceId, streamId, {
        category: row.category,
        groupKey: row.groupKey,
        scope,
        q,
        from,
        before,
        after,
      })
      .then((response) => {
        if (cancelled) return
        return seedStreamContextItems(workspaceId, row.rootStreamId, response.items)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [workspaceId, streamId, scope, row.category, row.groupKey, row.rootStreamId, q, from, before, after])

  const visible = filterContextRows(occurrences ?? [], {
    terms: searchTerms,
    authorId: from,
    before,
    after,
  })

  return (
    <ul className="ml-[3.75rem] mt-1 space-y-0.5 border-l pl-3">
      {visible.map((occurrence) => (
        <li key={occurrence.key}>
          <button
            type="button"
            disabled={!(occurrence.sourceMessageId ?? occurrence.anchorEventId)}
            onClick={() => {
              const target = occurrence.sourceMessageId ?? occurrence.anchorEventId
              if (!target) return
              onJump(target, occurrence.streamId)
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-inline px-1 py-0.5 text-left text-[11px] text-muted-foreground",
              occurrence.sourceMessageId ? "hover:bg-accent/50 hover:text-foreground" : "opacity-60"
            )}
          >
            <span className="shrink-0 tabular-nums">
              {formatRelative(new Date(occurrence.occurredAt), undefined, { terse: true })}
            </span>
            <span className="truncate">{occurrence.snippet || "Go to message"}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
