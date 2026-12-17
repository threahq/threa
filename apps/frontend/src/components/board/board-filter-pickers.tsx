import { useMemo, useState, type ComponentType, type ReactNode } from "react"
import { Ban, Bell, BellOff, Check, Layers, X } from "lucide-react"
import {
  BOARD_SCOPE_STREAM_TYPES,
  MAX_BOARD_SCOPE_STREAMS,
  MAX_BOARD_SCOPE_LABELS,
  type BoardScopeStreamType,
} from "@threahq/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useInputMode } from "@/hooks/use-input-mode"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import type { CachedLabel } from "@/hooks/use-labels"
import { scoreMatch } from "@/lib/match-score"
import { STREAM_ICONS } from "@/lib/streams"
import { toggleExclude, toggleInclude } from "@/components/board/board-filter-params"
import { BOARD_STREAM_TYPE_LABELS as TYPE_LABELS } from "@/lib/board/stream-type-labels"
import { cn } from "@/lib/utils"
import { SlotEmoji } from "@/components/workspace-emoji"

const SCOPE_STREAM_TYPES = new Set<string>(BOARD_SCOPE_STREAM_TYPES)

export const FILTER_MENU_SECTION_LABEL_CLASS =
  "m-0 px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

export type FilterChange<T> = (include: T[], exclude: T[]) => void

export type FilterIcon = ComponentType<{ className?: string }>

export function FilterChip({
  icon: Icon,
  label,
  excluded,
  swatch,
  onRemove,
  removeLabel,
}: {
  icon: FilterIcon
  label: string
  excluded?: boolean
  swatch?: string
  onRemove: () => void
  removeLabel: string
}) {
  return (
    <Badge
      variant="secondary"
      className={cn("shrink-0 gap-1 pr-1", excluded && "bg-destructive/10 text-destructive dark:bg-destructive/20")}
    >
      {excluded && <span className="font-normal">Not:</span>}
      {swatch ? (
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: swatch }} aria-hidden />
      ) : (
        <Icon className="h-3 w-3" />
      )}
      <span className="max-w-[140px] truncate">{label}</span>
      <button
        type="button"
        className="relative rounded-full p-0.5 transition-colors hover:bg-foreground/10 hover:text-foreground [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-3"
        onClick={onRemove}
        aria-label={removeLabel}
      >
        <X className="h-3 w-3" />
      </button>
    </Badge>
  )
}

export function FilterMenuShell({
  title,
  open,
  onOpenChange,
  trigger,
  children,
}: {
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
  children: ReactNode
}) {
  const isTouch = useInputMode() === "touch"

  if (isTouch) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className="max-h-[85dvh] pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-center justify-between gap-2 px-4 pt-2">
            <DrawerTitle className="text-base">{title}</DrawerTitle>
            <DrawerClose asChild>
              <Button variant="ghost" className="h-10 px-3">
                Done
              </Button>
            </DrawerClose>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain">{children}</div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange} modal={false}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto p-0"
        align="start"
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

const ICON_TOGGLE_CLASS =
  "flex shrink-0 items-center justify-center rounded p-1 transition-colors [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"

function CheckMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      data-state={checked ? "checked" : "unchecked"}
      className="grid h-4 w-4 shrink-0 place-content-center rounded-sm border border-[hsl(var(--control))] data-[state=checked]:bg-[hsl(var(--control))] data-[state=checked]:text-[hsl(var(--control-foreground))]"
    >
      {checked && <Check className="h-4 w-4" />}
    </span>
  )
}

function ExcludeToggle({ excluded, onToggle, subject }: { excluded: boolean; onToggle: () => void; subject: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={excluded}
      aria-label={excluded ? `Stop excluding ${subject} from the board` : `Exclude ${subject} from the board`}
      className={cn(
        ICON_TOGGLE_CLASS,
        excluded ? "text-destructive" : "text-muted-foreground/60 hover:text-foreground"
      )}
    >
      <Ban className="h-3.5 w-3.5" />
    </button>
  )
}

interface BoardScopeOptionsProps {
  workspaceId: string
  scopeStreamIds: string[]
  excludeStreamIds: string[]
  onStreamFilterChange: FilterChange<string>
  labelFor: (streamId: string) => string
  mutedStreamIds?: ReadonlySet<string>
  onToggleMute?: (streamId: string, mute: boolean) => void
}

export function BoardScopeOptions({
  workspaceId,
  scopeStreamIds,
  excludeStreamIds,
  onStreamFilterChange,
  labelFor,
  mutedStreamIds,
  onToggleMute,
}: BoardScopeOptionsProps) {
  const isTouch = useInputMode() === "touch"
  const [search, setSearch] = useState("")
  const streams = useWorkspaceStreams(workspaceId)
  const included = useMemo(() => new Set(scopeStreamIds), [scopeStreamIds])
  const excluded = useMemo(() => new Set(excludeStreamIds), [excludeStreamIds])
  const atIncludeCap = scopeStreamIds.length >= MAX_BOARD_SCOPE_STREAMS
  const atExcludeCap = excludeStreamIds.length >= MAX_BOARD_SCOPE_STREAMS

  const entries = useMemo(() => {
    const lower = search.trim().toLowerCase()
    const isSelected = (id: string) => included.has(id) || excluded.has(id)
    return streams
      .filter((s) => SCOPE_STREAM_TYPES.has(s.type))
      .filter((s) => !s.archivedAt || isSelected(s.id))
      .map((stream) => ({ stream, label: labelFor(stream.id) }))
      .filter(({ label }) => !lower || scoreMatch(lower, [label]) !== Infinity)
      .sort((a, b) => {
        const bySelected = Number(isSelected(b.stream.id)) - Number(isSelected(a.stream.id))
        return bySelected !== 0 ? bySelected : a.label.localeCompare(b.label)
      })
  }, [streams, search, included, excluded, labelFor])

  const toggle = (id: string) => {
    if (!included.has(id) && atIncludeCap) return
    const next = toggleInclude(id, scopeStreamIds, excludeStreamIds)
    onStreamFilterChange(next.include, next.exclude)
  }
  const toggleVeto = (id: string) => {
    if (!excluded.has(id) && atExcludeCap) return
    const next = toggleExclude(id, scopeStreamIds, excludeStreamIds)
    onStreamFilterChange(next.include, next.exclude)
  }

  return (
    <>
      <div className="border-b p-2">
        <Input
          autoFocus={!isTouch}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find a stream"
          className="h-8 [@media(pointer:coarse)]:h-10"
          aria-label="Find a stream to filter the board by"
        />
      </div>
      <div className="max-h-64 overflow-y-auto overscroll-contain py-1">
        {entries.length === 0 ? (
          <div className="px-3 py-2 text-xs text-muted-foreground">No streams match</div>
        ) : (
          entries.map(({ stream, label }) => {
            const checked = included.has(stream.id)
            const vetoed = excluded.has(stream.id)
            const isMuted = mutedStreamIds?.has(stream.id) ?? false
            const Icon = STREAM_ICONS[stream.type]
            return (
              <div
                key={stream.id}
                className="mx-1 flex w-[calc(100%-0.5rem)] items-center rounded-item pr-1 transition-colors hover:bg-muted"
              >
                <button
                  type="button"
                  onClick={() => toggle(stream.id)}
                  aria-pressed={checked}
                  disabled={!checked && atIncludeCap}
                  className="flex flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm disabled:opacity-50 [@media(pointer:coarse)]:min-h-10"
                >
                  <CheckMark checked={checked} />
                  <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                  <span className={cn("flex-1 truncate", vetoed && "text-muted-foreground line-through")}>{label}</span>
                </button>
                <ExcludeToggle excluded={vetoed} onToggle={() => toggleVeto(stream.id)} subject={label} />
                {onToggleMute && (
                  <button
                    type="button"
                    onClick={() => onToggleMute(stream.id, !isMuted)}
                    aria-pressed={isMuted}
                    aria-label={isMuted ? `Unmute ${label} on the board` : `Mute ${label} from the board`}
                    className={cn(
                      ICON_TOGGLE_CLASS,
                      isMuted ? "text-foreground" : "text-muted-foreground/60 hover:text-foreground"
                    )}
                  >
                    {isMuted ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
            )
          })
        )}
        {(atIncludeCap || atExcludeCap) && (
          <p className="px-3 py-1.5 text-[11px] text-muted-foreground">
            Each list is limited to {MAX_BOARD_SCOPE_STREAMS} streams
          </p>
        )}
      </div>
      {(scopeStreamIds.length > 0 || excludeStreamIds.length > 0) && (
        <div className="flex justify-end border-t p-2">
          <Button
            size="sm"
            variant="ghost"
            className="[@media(pointer:coarse)]:h-10"
            onClick={() => onStreamFilterChange([], [])}
          >
            Clear streams
          </Button>
        </div>
      )}
    </>
  )
}

interface BoardTypeOptionsProps {
  scopeStreamTypes: BoardScopeStreamType[]
  excludeStreamTypes: BoardScopeStreamType[]
  onTypeFilterChange: FilterChange<BoardScopeStreamType>
}

export function BoardTypeOptions({ scopeStreamTypes, excludeStreamTypes, onTypeFilterChange }: BoardTypeOptionsProps) {
  const included = useMemo(() => new Set(scopeStreamTypes), [scopeStreamTypes])
  const excluded = useMemo(() => new Set(excludeStreamTypes), [excludeStreamTypes])

  const toggle = (type: BoardScopeStreamType) => {
    const next = toggleInclude(type, scopeStreamTypes, excludeStreamTypes)
    onTypeFilterChange(next.include, next.exclude)
  }
  const toggleVeto = (type: BoardScopeStreamType) => {
    const next = toggleExclude(type, scopeStreamTypes, excludeStreamTypes)
    onTypeFilterChange(next.include, next.exclude)
  }

  return (
    <div className="py-1">
      {BOARD_SCOPE_STREAM_TYPES.map((type) => {
        const checked = included.has(type)
        const vetoed = excluded.has(type)
        const Icon = STREAM_ICONS[type] || Layers
        return (
          <div
            key={type}
            className="mx-1 flex w-[calc(100%-0.5rem)] items-center rounded-item pr-1 transition-colors hover:bg-muted"
          >
            <button
              type="button"
              onClick={() => toggle(type)}
              aria-pressed={checked}
              className="flex flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm [@media(pointer:coarse)]:min-h-10"
            >
              <CheckMark checked={checked} />
              <Icon className="h-3.5 w-3.5 text-muted-foreground" />
              <span className={cn("flex-1 truncate", vetoed && "text-muted-foreground line-through")}>
                {TYPE_LABELS[type]}
              </span>
            </button>
            <ExcludeToggle excluded={vetoed} onToggle={() => toggleVeto(type)} subject={TYPE_LABELS[type]} />
          </div>
        )
      })}
    </div>
  )
}

interface BoardLabelOptionsProps {
  myLabels: CachedLabel[]
  scopeLabelIds: string[]
  excludeLabelIds: string[]
  onLabelFilterChange: FilterChange<string>
}

export function BoardLabelOptions({
  myLabels,
  scopeLabelIds,
  excludeLabelIds,
  onLabelFilterChange,
}: BoardLabelOptionsProps) {
  const [search, setSearch] = useState("")
  const included = useMemo(() => new Set(scopeLabelIds), [scopeLabelIds])
  const excluded = useMemo(() => new Set(excludeLabelIds), [excludeLabelIds])
  const atIncludeCap = scopeLabelIds.length >= MAX_BOARD_SCOPE_LABELS
  const atExcludeCap = excludeLabelIds.length >= MAX_BOARD_SCOPE_LABELS

  const entries = useMemo(() => {
    const lower = search.trim().toLowerCase()
    const isSelected = (id: string) => included.has(id) || excluded.has(id)
    return myLabels
      .filter((label) => !lower || scoreMatch(lower, [label.name]) !== Infinity)
      .sort((a, b) => {
        const bySelected = Number(isSelected(b.id)) - Number(isSelected(a.id))
        return bySelected !== 0 ? bySelected : a.name.localeCompare(b.name)
      })
  }, [myLabels, search, included, excluded])

  const toggle = (id: string) => {
    if (!included.has(id) && atIncludeCap) return
    const next = toggleInclude(id, scopeLabelIds, excludeLabelIds)
    onLabelFilterChange(next.include, next.exclude)
  }
  const toggleVeto = (id: string) => {
    if (!excluded.has(id) && atExcludeCap) return
    const next = toggleExclude(id, scopeLabelIds, excludeLabelIds)
    onLabelFilterChange(next.include, next.exclude)
  }

  return (
    <>
      <div className="border-b p-2">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Find a label"
          className="h-8 [@media(pointer:coarse)]:h-10"
          aria-label="Find a label to filter the board by"
        />
      </div>
      <div className="max-h-64 overflow-y-auto overscroll-contain py-1">
        {entries.length === 0 ? (
          <div className="px-3 py-2 text-xs text-muted-foreground">No labels match</div>
        ) : (
          entries.map((label) => {
            const checked = included.has(label.id)
            const vetoed = excluded.has(label.id)
            return (
              <div
                key={label.id}
                className="mx-1 flex w-[calc(100%-0.5rem)] items-center rounded-item pr-1 transition-colors hover:bg-muted"
              >
                <button
                  type="button"
                  onClick={() => toggle(label.id)}
                  aria-pressed={checked}
                  disabled={!checked && atIncludeCap}
                  className="flex flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm disabled:opacity-50 [@media(pointer:coarse)]:min-h-10"
                >
                  <CheckMark checked={checked} />
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: label.color }}
                    aria-hidden
                  />
                  <span className={cn("flex-1 truncate", vetoed && "text-muted-foreground line-through")}>
                    {label.emoji && (
                      <>
                        <SlotEmoji emoji={label.emoji} />{" "}
                      </>
                    )}
                    {label.name}
                  </span>
                </button>
                <ExcludeToggle excluded={vetoed} onToggle={() => toggleVeto(label.id)} subject={label.name} />
              </div>
            )
          })
        )}
        {(atIncludeCap || atExcludeCap) && (
          <p className="px-3 py-1.5 text-[11px] text-muted-foreground">
            Each list is limited to {MAX_BOARD_SCOPE_LABELS} labels
          </p>
        )}
      </div>
      {(scopeLabelIds.length > 0 || excludeLabelIds.length > 0) && (
        <div className="flex justify-end border-t p-2">
          <Button
            size="sm"
            variant="ghost"
            className="[@media(pointer:coarse)]:h-10"
            onClick={() => onLabelFilterChange([], [])}
          >
            Clear labels
          </Button>
        </div>
      )}
    </>
  )
}
