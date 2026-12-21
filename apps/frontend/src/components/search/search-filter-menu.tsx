import { useEffect, useMemo, useRef, useState } from "react"
import {
  Archive,
  Calendar as CalendarIcon,
  ChannelIcon,
  ListFilter,
  UserIcon,
  Users,
  type LucideIcon,
  BackIcon,
  Blocks,
} from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useInputMode } from "@/hooks/use-input-mode"
import { filterSearchMentionables, filterUsersOnly, useMentionables } from "@/hooks/use-mentionables"
import {
  useWorkspaceBots,
  useWorkspacePersonas,
  useWorkspaceStreams,
  useWorkspaceUsers,
} from "@/stores/workspace-store"
import { createSlugResolvers } from "./use-message-search"
import type { Mentionable } from "@/components/editor/triggers/types"
import { FILTER_TYPE_OPTIONS } from "@/components/editor/triggers/filter-type-extension"
import { STATUS_FILTER_OPTIONS } from "@/components/editor/triggers/status-filter-extension"
import { formatISODate, getFutureDatePresets, getPastDatePresets } from "@/lib/dates"
import { rankMatches } from "@/lib/match-score"
import { addFilterToQuery, type FilterType } from "@/lib/search-query-parser"
import { getStreamName, streamLabel } from "@/lib/streams"
import { cn } from "@/lib/utils"

export type FilterKind = "from" | "with" | "in-channel" | "in-dm" | "type" | "status" | "after" | "before"

interface FilterKindDef {
  kind: FilterKind
  label: string
  syntax: string
  icon: LucideIcon
}

const FILTER_KINDS: FilterKindDef[] = [
  { kind: "from", label: "From", syntax: "from:@user", icon: UserIcon },
  { kind: "with", label: "With", syntax: "with:@user", icon: Users },
  { kind: "in-channel", label: "In channel", syntax: "in:#channel", icon: ChannelIcon },
  { kind: "in-dm", label: "In DM with", syntax: "in:@user", icon: UserIcon },
  { kind: "type", label: "Stream type", syntax: "is:thread", icon: Blocks },
  { kind: "status", label: "Status", syntax: "status:archived", icon: Archive },
  { kind: "after", label: "After date", syntax: `after:${new Date().getFullYear()}-01-01`, icon: CalendarIcon },
  { kind: "before", label: "Before date", syntax: `before:${new Date().getFullYear()}-01-01`, icon: CalendarIcon },
]

const PICKER_RESULT_CAP = 20

interface SearchFilterMenuProps {
  workspaceId: string
  query: string
  onQueryChange: (query: string) => void
  className?: string
  kinds?: readonly FilterKind[]
  userIds?: ReadonlySet<string>
}

export function SearchFilterMenu({
  workspaceId,
  query,
  onQueryChange,
  className,
  kinds,
  userIds,
}: SearchFilterMenuProps) {
  const isTouch = useInputMode() === "touch"
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState<FilterKind | null>(null)
  const offered = useMemo(() => (kinds ? FILTER_KINDS.filter((f) => kinds.includes(f.kind)) : FILTER_KINDS), [kinds])

  useEffect(() => {
    if (!open) setStep(null)
  }, [open])

  const commitFilter = (type: FilterType, value: string) => {
    onQueryChange(addFilterToQuery(query, type, value) + " ")
    setOpen(false)
  }

  const activeKind = step !== null ? offered.find((f) => f.kind === step) : undefined

  const content = (
    <div onKeyDown={(event) => event.stopPropagation()}>
      {step === null || !activeKind ? (
        <FilterKindList kinds={offered} onPick={setStep} />
      ) : (
        <>
          <div className="flex items-center gap-1 border-b px-2 py-1.5">
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 text-muted-foreground"
              onClick={() => setStep(null)}
              aria-label="Back to filter list"
            >
              <BackIcon className="h-4 w-4" />
            </Button>
            <span className="text-xs font-medium">{activeKind.label}</span>
            <code className="ml-auto rounded-inline bg-muted px-1 text-[10px] text-muted-foreground">
              {activeKind.syntax}
            </code>
          </div>
          <FilterValuePicker workspaceId={workspaceId} kind={step} onCommit={commitFilter} userIds={userIds} />
        </>
      )}
    </div>
  )

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "h-8 gap-1.5 rounded-control px-2 text-xs font-normal text-muted-foreground hover:text-foreground",
        className
      )}
      aria-label="Add search filter"
    >
      <ListFilter className="h-4 w-4" />
      Add filter
    </Button>
  )

  if (isTouch) {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className="pb-[env(safe-area-inset-bottom)]">
          <DrawerTitle className="sr-only">Add search filter</DrawerTitle>
          {content}
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen} modal={false}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start" onWheel={(e) => e.stopPropagation()}>
        {content}
      </PopoverContent>
    </Popover>
  )
}

function FilterKindList({ kinds, onPick }: { kinds: FilterKindDef[]; onPick: (kind: FilterKind) => void }) {
  return (
    <Command>
      <CommandInput placeholder="Filter by..." />
      <CommandList className="max-h-[min(60vh,360px)] overscroll-contain">
        <CommandEmpty>No matching filter.</CommandEmpty>
        <CommandGroup>
          {kinds.map(({ kind, label, syntax, icon: Icon }) => (
            <CommandItem key={kind} value={kind} keywords={[label, syntax]} onSelect={() => onPick(kind)}>
              <Icon className="h-4 w-4 text-muted-foreground" />
              <span>{label}</span>
              <code className="ml-auto rounded-inline bg-muted px-1 text-[10px] text-muted-foreground">{syntax}</code>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

function useCommandFocusOnMount() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.focus()
  }, [])
  return ref
}

function FilterValuePicker({
  workspaceId,
  kind,
  onCommit,
  userIds,
}: {
  workspaceId: string
  kind: FilterKind
  onCommit: (type: FilterType, value: string) => void
  userIds?: ReadonlySet<string>
}) {
  switch (kind) {
    case "from":
      return (
        <UserPicker
          workspaceId={workspaceId}
          resolves="actor"
          userIds={userIds}
          includeHostCopies
          filter={filterSearchMentionables}
          placeholder={MIXED_PICKER_PLACEHOLDER}
          emptyText={MIXED_PICKER_EMPTY}
          onSelect={(slug) => onCommit("from", slug)}
        />
      )
    case "with":
      return (
        <UserPicker
          workspaceId={workspaceId}
          resolves="actor"
          userIds={userIds}
          filter={filterWithParticipants}
          placeholder={MIXED_PICKER_PLACEHOLDER}
          emptyText={MIXED_PICKER_EMPTY}
          onSelect={(slug) => onCommit("with", slug)}
        />
      )
    case "in-dm":
      return (
        <UserPicker
          workspaceId={workspaceId}
          resolves="user"
          userIds={userIds}
          filter={filterUsersOnly}
          placeholder="Search users..."
          emptyText="No users found."
          onSelect={(slug) => onCommit("in", slug)}
        />
      )
    case "in-channel":
      return <ChannelPicker workspaceId={workspaceId} onSelect={(slug) => onCommit("in", `#${slug}`)} />
    case "type":
      return <StaticOptionPicker options={FILTER_TYPE_OPTIONS} onSelect={(value) => onCommit("type", value)} />
    case "status":
      return <StaticOptionPicker options={STATUS_FILTER_OPTIONS} onSelect={(value) => onCommit("status", value)} />
    case "after":
    case "before":
      return <DateValuePicker type={kind} onSelect={(isoDate) => onCommit(kind, isoDate)} />
  }
}

function filterWithParticipants(items: Mentionable[], query: string): Mentionable[] {
  return filterSearchMentionables(
    items.filter((item) => item.type !== "bot"),
    query
  )
}

const MIXED_PICKER_PLACEHOLDER = "Search people and agents..."
const MIXED_PICKER_EMPTY = "No matches found"

function UserPicker({
  workspaceId,
  resolves,
  onSelect,
  userIds,
  includeHostCopies,
  filter,
  placeholder,
  emptyText,
}: {
  workspaceId: string
  resolves: "actor" | "user"
  onSelect: (slug: string) => void
  userIds?: ReadonlySet<string>
  includeHostCopies?: boolean
  filter: (items: Mentionable[], query: string) => Mentionable[]
  placeholder: string
  emptyText: string
}) {
  const { mentionables } = useMentionables(undefined, { includeHostCopies })
  const users = useWorkspaceUsers(workspaceId)
  const personas = useWorkspacePersonas(workspaceId)
  const bots = useWorkspaceBots(workspaceId)
  const [search, setSearch] = useState("")

  const filtered = useMemo(() => {
    const resolvers = createSlugResolvers(users, personas, bots)
    const resolve = resolves === "actor" ? resolvers.resolveActorSlug : resolvers.resolveUserSlug
    const resolvable = mentionables.filter((item) => resolve(item.slug) === item.id)
    const scoped = userIds ? resolvable.filter((item) => userIds.has(item.id)) : resolvable
    return filter(scoped, search)
  }, [mentionables, users, personas, bots, resolves, search, userIds, filter])

  return (
    <Command shouldFilter={false}>
      <CommandInput placeholder={placeholder} value={search} onValueChange={setSearch} autoFocus />
      <CommandList className="max-h-[min(60vh,300px)] overscroll-contain">
        <CommandEmpty>{emptyText}</CommandEmpty>
        <CommandGroup>
          {filtered.slice(0, PICKER_RESULT_CAP).map((item) => (
            <CommandItem key={item.id} value={item.id} onSelect={() => onSelect(item.slug)}>
              <span className="truncate">{item.name}</span>
              <span className="ml-auto pl-2 text-xs text-muted-foreground">@{item.slug}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        {filtered.length > PICKER_RESULT_CAP && <PickerCapHint />}
      </CommandList>
    </Command>
  )
}

function ChannelPicker({ workspaceId, onSelect }: { workspaceId: string; onSelect: (slug: string) => void }) {
  const streams = useWorkspaceStreams(workspaceId)
  const [search, setSearch] = useState("")

  const channels = useMemo(() => {
    const withSlugs = streams.filter((s): s is typeof s & { slug: string } => Boolean(s.slug))
    return rankMatches(withSlugs, search, (s) => {
      const name = getStreamName(s)
      return { labels: name ? [s.slug, name] : [s.slug] }
    })
  }, [streams, search])

  return (
    <Command shouldFilter={false}>
      <CommandInput placeholder="Search channels..." value={search} onValueChange={setSearch} autoFocus />
      <CommandList className="max-h-[min(60vh,300px)] overscroll-contain">
        <CommandEmpty>No channels found.</CommandEmpty>
        <CommandGroup>
          {channels.slice(0, PICKER_RESULT_CAP).map((stream) => {
            const label = streamLabel(stream)
            return (
              <CommandItem key={stream.id} value={stream.id} onSelect={() => onSelect(stream.slug)}>
                <span className="truncate">{label}</span>
                {label !== `#${stream.slug}` && (
                  <span className="ml-auto pl-2 text-xs text-muted-foreground">#{stream.slug}</span>
                )}
              </CommandItem>
            )
          })}
        </CommandGroup>
        {channels.length > PICKER_RESULT_CAP && <PickerCapHint />}
      </CommandList>
    </Command>
  )
}

function PickerCapHint() {
  return (
    <p className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
      Showing first {PICKER_RESULT_CAP} — keep typing to narrow
    </p>
  )
}

function StaticOptionPicker<T extends string>({
  options,
  onSelect,
}: {
  options: { value: T; label: string; description?: string }[]
  onSelect: (value: T) => void
}) {
  const commandRef = useCommandFocusOnMount()
  return (
    <Command ref={commandRef} tabIndex={-1} className="outline-none">
      <CommandList>
        <CommandGroup>
          {options.map((option) => (
            <CommandItem
              key={option.value}
              value={option.value}
              onSelect={() => onSelect(option.value)}
              className="flex-col items-start gap-0"
            >
              <span>{option.label}</span>
              {option.description && <span className="text-xs text-muted-foreground">{option.description}</span>}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

function DateValuePicker({ type, onSelect }: { type: "after" | "before"; onSelect: (isoDate: string) => void }) {
  const commandRef = useCommandFocusOnMount()
  const [showCalendar, setShowCalendar] = useState(false)

  const presets = useMemo(() => {
    const now = new Date()
    return type === "after" ? getPastDatePresets(now) : getFutureDatePresets(now)
  }, [type])

  if (showCalendar) {
    return (
      <div className="p-2">
        <Button
          variant="ghost"
          size="sm"
          className="mb-1 h-6 gap-1 px-1.5 text-xs text-muted-foreground"
          onClick={() => setShowCalendar(false)}
        >
          <BackIcon className="h-3 w-3" />
          Date presets
        </Button>
        <Calendar
          mode="single"
          onSelect={(date) => {
            if (date) onSelect(formatISODate(date))
          }}
          autoFocus
          className="p-0"
        />
      </div>
    )
  }

  return (
    <Command ref={commandRef} tabIndex={-1} className="outline-none">
      <CommandList>
        <CommandGroup>
          {presets.map((preset) => (
            <CommandItem key={preset.id} value={preset.id} onSelect={() => onSelect(formatISODate(preset.date))}>
              <span>{preset.label}</span>
              <span className="ml-auto pl-2 text-xs tabular-nums text-muted-foreground">
                {formatISODate(preset.date)}
              </span>
            </CommandItem>
          ))}
          <CommandItem value="custom" onSelect={() => setShowCalendar(true)}>
            <CalendarIcon className="h-4 w-4 text-muted-foreground" />
            Pick a date...
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
