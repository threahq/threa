import { useCallback, useMemo, useRef } from "react"
import type { VirtualizerHandle } from "virtua"
import { useStreamEvents } from "@/stores/stream-store"
import { useStreamDelegations } from "@/hooks/use-stream-delegations"
import { useStreamAgentOutcomes } from "@/hooks/use-agent-outcomes"
import { localStartOfDayMs } from "@/lib/dates"
import { markerIndexForDate, oldestItemIndex } from "@/lib/stream-context/grouping"
import { deriveStreamContext } from "@/lib/stream-context/derive"
import { delegationContextItems, withDelegations } from "@/lib/stream-context/delegations"
import { followUpContextItems, withFollowUps } from "@/lib/stream-context/follow-ups"
import { StreamContextRow } from "./stream-context-row"
import { useRevealReady } from "@/contexts"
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

const DAY_MS = 24 * 60 * 60 * 1000

export function StreamContextDerivedPanel({
  workspaceId,
  streamId,
  filter,
  onFilterChange,
  header,
  onJumpToMessage,
  onOpenThread,
  onOpenMemo,
  onOpenGallery,
  note,
}: StreamContextPanelProps & { note?: string }) {
  const events = useStreamEvents(workspaceId, streamId)
  const delegationsQuery = useStreamDelegations(workspaceId, streamId)
  const delegationsPending = delegationsQuery.isPending
  const delegationItems = useMemo(
    () => delegationContextItems(delegationsQuery.data?.delegations ?? []),
    [delegationsQuery.data]
  )
  const outcomesQuery = useStreamAgentOutcomes(workspaceId, streamId)
  const followUpItems = useMemo(() => followUpContextItems(outcomesQuery.data?.items ?? []), [outcomesQuery.data])
  const { items, counts, total } = useMemo(
    () => withFollowUps(withDelegations(deriveStreamContext(events), delegationItems), followUpItems),
    [events, delegationItems, followUpItems]
  )

  const agentPending = delegationsPending || outcomesQuery.isPending
  const filterSettled =
    (filter !== "delegation" || !delegationsPending) &&
    (filter !== "follow_up" || !outcomesQuery.isPending) &&
    (filter !== "agent" || !agentPending)
  const effectiveFilter: Filter =
    filter !== "all" && filterSettled && filterCount(counts, filter, total) === 0 ? "all" : filter
  const visible = useMemo(() => {
    const categories = filterCategories(effectiveFilter)
    return categories ? items.filter((i) => categories.includes(i.category)) : items
  }, [items, effectiveFilter])
  const isLoading = events === undefined || ((delegationsPending || outcomesQuery.isPending) && visible.length === 0)
  useRevealReady(!isLoading)

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<VirtualizerHandle | null>(null)

  const jumpToDate = useCallback(
    (date: Date) => {
      const now = new Date()
      let index = markerIndexForDate(visible, localStartOfDayMs(date) + DAY_MS, now)
      if (index === -1) index = oldestItemIndex(visible, now)
      if (index === -1) return
      listRef.current?.scrollToIndex(index, { align: "start" })
      scrollerRef.current?.focus({ preventScroll: true })
    },
    [visible]
  )

  let body: React.ReactNode
  if (isLoading) {
    body = <ContextSkeleton />
  } else if (visible.length === 0) {
    body = <ContextEmpty />
  } else {
    body = (
      <ContextTimeline
        scrollRef={scrollerRef}
        listRef={listRef}
        onJumpToDate={jumpToDate}
        items={visible}
        renderItem={(item) => (
          <StreamContextRow
            key={item.key}
            workspaceId={workspaceId}
            item={item}
            onJumpToMessage={onJumpToMessage}
            onOpenThread={onOpenThread}
            onOpenMemo={onOpenMemo}
            onOpenGallery={onOpenGallery}
          />
        )}
      />
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {header(total)}
      {(total > 0 || isLoading) && (
        <ContextChipRow chips={chipsFromCounts(counts, total)} active={effectiveFilter} onSelect={onFilterChange} />
      )}
      {note && <p className="shrink-0 border-b px-3 py-1.5 text-[11px] text-muted-foreground">{note}</p>}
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
