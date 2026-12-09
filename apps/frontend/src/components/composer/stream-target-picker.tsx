import { useMemo, useState, type ReactNode } from "react"
import { ChevronsUpDown, PenSquare, StickyNote } from "lucide-react"
import { StreamTypes, type StreamType } from "@threahq/types"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { StreamSortToggle } from "./stream-sort-toggle"
import { useInputMode } from "@/hooks/use-input-mode"
import { useStreamPickerGroups } from "@/hooks/use-stream-picker-groups"
import { scoreMatch } from "@/lib/match-score"
import { useStoredStreamSortMode } from "@/lib/stream-sort"
import {
  useWorkspaceStreams,
  useWorkspaceUsers,
  useWorkspaceDmPeers,
  type CachedStream,
} from "@/stores/workspace-store"
import { resolveStreamName, streamLabel, STREAM_ICONS } from "@/lib/streams"
import { isPostableStream, NEW_SCRATCHPAD, NEW_QUICK_NOTE } from "@/lib/board-post-target"
import { cn } from "@/lib/utils"

interface NewOption {
  value: string
  label: string
  hint: string
  icon: ReactNode
}

const NEW_OPTIONS: NewOption[] = [
  { value: NEW_SCRATCHPAD, label: "New scratchpad", hint: "with Ariadne", icon: <PenSquare className="h-4 w-4" /> },
  { value: NEW_QUICK_NOTE, label: "New quick note", hint: "just you", icon: <StickyNote className="h-4 w-4" /> },
]

const TYPE_GROUPS: { type: StreamType; heading: string }[] = [
  { type: StreamTypes.CHANNEL, heading: "Channels" },
  { type: StreamTypes.DM, heading: "Direct messages" },
  { type: StreamTypes.SCRATCHPAD, heading: "Scratchpads" },
  { type: StreamTypes.DOC, heading: "Docs" },
]

export interface StreamTargetPickerProps {
  workspaceId: string
  value: string
  onChange: (value: string) => void
  includeNewOptions?: boolean
  filter?: (stream: CachedStream) => boolean
  recents?: string[]
  disabled?: boolean
  className?: string
}

export function StreamTargetPicker({
  workspaceId,
  value,
  onChange,
  includeNewOptions = false,
  filter = isPostableStream,
  recents,
  disabled = false,
  className,
}: StreamTargetPickerProps) {
  const isTouch = useInputMode() === "touch"
  const [open, setOpen] = useState(false)

  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)

  const selectedLabel = useMemo(() => {
    if (!value) return null
    const newOpt = NEW_OPTIONS.find((o) => o.value === value)
    if (newOpt) return newOpt.label
    return resolveStreamName(value, { streams, users, dmPeers }, "generic") ?? "Untitled stream"
  }, [value, streams, users, dmPeers])

  const selectedIcon = useMemo(() => {
    if (!value) return null
    const newOpt = NEW_OPTIONS.find((o) => o.value === value)
    if (newOpt) return newOpt.icon
    const stream = streams.find((s) => s.id === value)
    if (!stream) return null
    const Icon = STREAM_ICONS[stream.type]
    return <Icon className="h-4 w-4" />
  }, [value, streams])

  const handleSelect = (next: string) => {
    onChange(next)
    setOpen(false)
  }

  const trigger = (
    <Button
      type="button"
      variant="ghost"
      role="combobox"
      aria-expanded={open}
      disabled={disabled}
      className={cn(
        "h-8 gap-1.5 rounded-full border bg-background px-3 text-sm font-medium",
        !value && "text-muted-foreground",
        className
      )}
    >
      {selectedIcon}
      <span className="max-w-[40vw] truncate sm:max-w-[220px]">{selectedLabel ?? "Post to…"}</span>
      <ChevronsUpDown className={cn("h-3.5 w-3.5 shrink-0 opacity-50 transition-transform", open && "opacity-80")} />
    </Button>
  )

  const list = (
    <StreamTargetList
      workspaceId={workspaceId}
      onSelect={handleSelect}
      includeNewOptions={includeNewOptions}
      filter={filter}
      recents={recents}
    />
  )

  if (isTouch) {
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className="pb-[env(safe-area-inset-bottom)]">
          <DrawerTitle className="sr-only">Choose where to post</DrawerTitle>
          {list}
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen} modal={false}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[320px] max-w-[calc(100vw-1rem)] p-0"
        onWheel={(e) => e.stopPropagation()}
      >
        {list}
      </PopoverContent>
    </Popover>
  )
}

export interface StreamTargetListProps {
  workspaceId: string
  onSelect: (value: string) => void
  includeNewOptions?: boolean
  filter?: (stream: CachedStream) => boolean
  recents?: string[]
  searchPlaceholder?: string
  includeDocHosts?: boolean
}

export function StreamTargetList({
  workspaceId,
  onSelect,
  includeNewOptions = false,
  filter = isPostableStream,
  recents,
  searchPlaceholder = "Search or start a post…",
  includeDocHosts = false,
}: StreamTargetListProps) {
  const [search, setSearch] = useState("")
  const [sortMode, setSortMode] = useStoredStreamSortMode()
  const groups = useStreamPickerGroups(workspaceId, { search, sortMode, filter, includeDocHosts })

  const lower = search.toLowerCase()
  const isSearching = lower.length > 0

  const newOptions = useMemo(
    () =>
      includeNewOptions ? NEW_OPTIONS.filter((o) => !isSearching || scoreMatch(lower, [o.label]) !== Infinity) : [],
    [includeNewOptions, isSearching, lower]
  )

  const streamById = useMemo(() => {
    const map = new Map<string, CachedStream>()
    for (const list of groups.values()) for (const { stream } of list) map.set(stream.id, stream)
    return map
  }, [groups])
  const recentRows = useMemo(() => {
    if (isSearching || !recents) return []
    const rows: { value: string; label: string; icon: ReactNode }[] = []
    const seen = new Set<string>()
    for (const v of recents) {
      if (seen.has(v) || v === NEW_SCRATCHPAD || v === NEW_QUICK_NOTE) continue
      seen.add(v)
      const stream = streamById.get(v)
      if (stream) {
        const Icon = STREAM_ICONS[stream.type]
        rows.push({ value: v, label: streamLabel(stream), icon: <Icon className="h-4 w-4 text-muted-foreground" /> })
      }
    }
    return rows.slice(0, 5)
  }, [isSearching, recents, streamById])

  const recentIds = useMemo(() => new Set(recentRows.map((r) => r.value)), [recentRows])

  const hasAnyRow =
    newOptions.length > 0 || recentRows.length > 0 || TYPE_GROUPS.some((g) => (groups.get(g.type)?.length ?? 0) > 0)

  return (
    <Command shouldFilter={false}>
      <div className="flex items-center gap-1 border-b px-1">
        <CommandInput
          placeholder={searchPlaceholder}
          value={search}
          onValueChange={setSearch}
          className="flex-1 border-0"
        />
        <StreamSortToggle value={sortMode} onChange={setSortMode} iconClassName="h-3.5 w-3.5" />
      </div>
      <CommandList className="max-h-[min(60vh,360px)] overscroll-contain">
        {!hasAnyRow && <CommandEmpty>No matching streams.</CommandEmpty>}
        {newOptions.length > 0 && (
          <CommandGroup heading="Start something new">
            {newOptions.map((o) => (
              <CommandItem key={o.value} value={o.value} onSelect={() => onSelect(o.value)} className="gap-2">
                <span className="flex h-4 w-4 items-center justify-center text-muted-foreground">{o.icon}</span>
                <span>{o.label}</span>
                <span className="ml-auto text-xs text-muted-foreground/70">{o.hint}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {recentRows.length > 0 && (
          <CommandGroup heading="Recent">
            {recentRows.map((r) => (
              <CommandItem
                key={`recent:${r.value}`}
                value={r.value}
                onSelect={() => onSelect(r.value)}
                className="gap-2"
              >
                <span className="flex h-4 w-4 items-center justify-center">{r.icon}</span>
                <span className="truncate">{r.label}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {TYPE_GROUPS.map((group) => {
          const list = groups.get(group.type)?.filter(({ stream }) => !recentIds.has(stream.id))
          if (!list || list.length === 0) return null
          return (
            <CommandGroup key={group.type} heading={group.heading}>
              {list.map(({ stream }) => {
                const Icon = STREAM_ICONS[stream.type]
                return (
                  <CommandItem key={stream.id} value={stream.id} onSelect={() => onSelect(stream.id)} className="gap-2">
                    <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{streamLabel(stream)}</span>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )
        })}
      </CommandList>
    </Command>
  )
}
