import { useMemo, useRef, useState, type ReactNode } from "react"
import type { VirtualizerHandle } from "virtua"
import { ChevronDown, Sparkles } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DateJumpMenu } from "@/components/timeline/date-jump-menu"
import { StreamContextList } from "./stream-context-list"
import { localStartOfDayMs } from "@/lib/dates"
import { groupItemsByDay } from "@/lib/stream-context/grouping"
import { CONTEXT_CATEGORIES, type ContextCategory } from "@threahq/types"
import type { ContextItem } from "@/lib/stream-context/types"
import { cn } from "@/lib/utils"

export type Filter = "all" | ContextCategory | "agent"

const AGENT_FILTER_CATEGORIES = ["follow_up", "delegation"] as const satisfies readonly ContextCategory[]

const LINK_FILTER_CATEGORIES = ["link", "pull_request"] as const satisfies readonly ContextCategory[]

function categoriesOf(filter: Exclude<Filter, "all">): readonly ContextCategory[] {
  if (filter === "agent") return AGENT_FILTER_CATEGORIES
  if (filter === "link") return LINK_FILTER_CATEGORIES
  return [filter]
}

export function filterCategories(filter: Filter): ContextCategory[] | undefined {
  if (filter === "all") return undefined
  return [...categoriesOf(filter)]
}

export function filterCount(counts: Record<ContextCategory, number>, filter: Filter, total: number): number {
  if (filter === "all") return total
  return categoriesOf(filter).reduce((sum, c) => sum + counts[c], 0)
}

export interface StreamContextPanelProps {
  workspaceId: string
  streamId: string
  filter: Filter
  onFilterChange: (filter: Filter) => void
  header: (total: number) => ReactNode
  onJumpToMessage: (messageId: string, inStreamId?: string) => void
  onOpenThread: (threadId: string) => void
  onOpenMemo: (memoId: string) => void
  onOpenGallery: (key: string) => void
}

export const CATEGORY_LABELS: Record<ContextCategory, string> = {
  pull_request: "Pull requests",
  link: "Links",
  media: "Media",
  file: "Files",
  memo: "Memories",
  delegation: "Delegations",
  follow_up: "Follow-ups",
  thread: "Threads",
  doc: "Docs",
}

export function parseFilter(raw: string | null): Filter {
  if (raw === "all") return "all"
  if (raw === "agent") return "agent"
  if (raw && (CONTEXT_CATEGORIES as readonly string[]).includes(raw)) return raw as ContextCategory
  return "all"
}

export interface ContextChip {
  value: Filter
  label: string
  count: number
}

export function chipsFromCounts(counts: Record<ContextCategory, number>, total: number): ContextChip[] {
  const agentCount = filterCount(counts, "agent", total)
  return [
    { value: "all", label: "All", count: total },
    ...(agentCount > 0 ? [{ value: "agent" as Filter, label: "Agent", count: agentCount }] : []),
    ...CONTEXT_CATEGORIES.map((c) => ({
      value: c as Filter,
      label: CATEGORY_LABELS[c],
      count: filterCount(counts, c, total),
    })).filter((chip) => chip.count > 0),
  ]
}

export function ContextChipRow({
  chips,
  active,
  onSelect,
}: {
  chips: ContextChip[]
  active: Filter
  onSelect: (value: Filter) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b px-3 py-2 [-webkit-mask-image:linear-gradient(to_right,#000_calc(100%_-_20px),transparent)] [mask-image:linear-gradient(to_right,#000_calc(100%_-_20px),transparent)] scrollbar-none">
      {chips.map((chip) => {
        const isActive = active === chip.value
        return (
          <button
            key={chip.value}
            type="button"
            aria-pressed={isActive}
            onClick={() => !isActive && onSelect(chip.value)}
            className={cn(
              "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              isActive
                ? "bg-foreground text-background"
                : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            {chip.label}
            <span className={cn("ml-1 tabular-nums", isActive ? "opacity-80" : "opacity-60")}>{chip.count}</span>
          </button>
        )
      })}
    </div>
  )
}

export function ContextCount({ total }: { total: number }) {
  if (total === 0) return null
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">
      {total}
    </span>
  )
}

export function ContextSkeleton() {
  return (
    <div className="flex flex-col gap-2 p-1">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-2">
          <Skeleton className="size-10 shrink-0 rounded-md" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function ContextEmpty({ message }: { message?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Sparkles className="size-5" />
      </div>
      <p className="mt-3 text-sm font-medium">Nothing here yet</p>
      <p className="mt-1 max-w-[16rem] text-xs text-muted-foreground">
        {message ??
          "Links, files, images, captured memories and delegated tasks from this conversation collect here automatically."}
      </p>
    </div>
  )
}

export function TimelineDayMarker({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3 py-1">
      <div className="flex w-12 shrink-0 justify-center">
        <span className="size-2.5 rounded-full bg-primary/80 ring-4 ring-background" />
      </div>
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
    </div>
  )
}

function DayMarkerJump({ label, day, onJumpToDate }: { label: string; day: Date; onJumpToDate: (date: Date) => void }) {
  const [open, setOpen] = useState(false)
  const picked = useRef(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Jump to a date — showing ${label}`}
          className="group flex w-full items-center rounded-md py-2 text-left transition-colors hover:bg-accent/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <TimelineDayMarker label={label} />
          <ChevronDown className="ml-1 size-3 shrink-0 text-muted-foreground opacity-60" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-64 p-0"
        onCloseAutoFocus={(event) => {
          if (!picked.current) return
          picked.current = false
          event.preventDefault()
        }}
      >
        <DateJumpMenu
          defaultMonth={day}
          onPick={(date) => {
            picked.current = true
            onJumpToDate(date)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export function ContextTimeline({
  items,
  renderItem,
  footer,
  scrollRef,
  listRef,
  onJumpToDate,
}: {
  items: ContextItem[]
  renderItem: (item: ContextItem) => React.ReactNode
  footer?: React.ReactNode
  scrollRef?: React.RefObject<HTMLDivElement | null>
  listRef?: React.RefObject<VirtualizerHandle | null>
  onJumpToDate?: (date: Date) => void
}) {
  const today = localStartOfDayMs(new Date())
  const groups = useMemo(() => groupItemsByDay(items, new Date(today)), [items, today])
  const rows = groups.flatMap((group, index) => [
    <div key={`day:${localStartOfDayMs(new Date(group.items[0].createdAt))}`} className={index === 0 ? "pt-0" : "pt-3"}>
      {onJumpToDate ? (
        <DayMarkerJump label={group.label} day={new Date(group.items[0].createdAt)} onJumpToDate={onJumpToDate} />
      ) : (
        <TimelineDayMarker label={group.label} />
      )}
    </div>,
    ...group.items.map((item) => <div key={item.key}>{renderItem(item)}</div>),
  ])

  return (
    <div className="relative pb-2">
      <div
        aria-hidden
        className="absolute bottom-3 left-6 top-3 w-px bg-gradient-to-b from-primary/40 via-border to-border"
      />
      {scrollRef ? (
        <StreamContextList scrollRef={scrollRef} listRef={listRef}>
          {rows}
        </StreamContextList>
      ) : (
        rows
      )}
      {footer}
    </div>
  )
}
