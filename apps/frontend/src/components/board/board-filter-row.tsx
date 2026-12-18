import { useMemo, useState, type ReactNode } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"
import { Archive, Check, CircleDot, ListFilter, Pencil, User } from "lucide-react"
import type { BoardScopeStreamType } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { useBoardSelection } from "@/hooks/use-board-selection"
import { useMuteStream, useUnmuteStream } from "@/hooks/use-conversations"
import {
  useWorkspaceDmPeers,
  useWorkspaceLabels,
  useWorkspaceStreams,
  useWorkspaceUsers,
} from "@/stores/workspace-store"
import { useBoardMutedStreamIds } from "@/stores/board-exclusions-store"
import { resolveStreamName } from "@/lib/streams"
import { hasBoardAxisFilters, isBoardFiltered } from "@/lib/board/filter-state"
import { cn } from "@/lib/utils"
import { lensHref } from "@/components/board/board-saved-views"
import {
  BoardLabelOptions,
  BoardScopeOptions,
  BoardTypeOptions,
  FILTER_MENU_SECTION_LABEL_CLASS,
  FilterMenuShell,
  type FilterIcon,
} from "@/components/board/board-filter-pickers"
import { BoardActiveFilterChips } from "@/components/board/board-active-filter-chips"
import { useUnreadStreamCount } from "@/components/board/use-unread-stream-count"
import {
  BOARD_ARCHIVED_ON,
  BOARD_ARCHIVED_PARAM,
  BOARD_DRAFTS_ON,
  BOARD_DRAFTS_PARAM,
  BOARD_EXCLUDE_LABEL_PARAM,
  BOARD_EXCLUDE_SCOPE_PARAM,
  BOARD_EXCLUDE_TYPE_PARAM,
  BOARD_LABEL_PARAM,
  BOARD_SCOPE_PARAM,
  BOARD_TYPE_PARAM,
  BOARD_UNREAD_ON,
  BOARD_UNREAD_PARAM,
  clearFiltersSearch,
  clearUnreadSearch,
  unreadFocusSearch,
} from "@/components/board/board-filter-params"

const PILL_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors [@media(pointer:coarse)]:h-10"
const PILL_IDLE = "border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground"
const PILL_ACTIVE = "border-transparent bg-primary/10 text-foreground"

export function BoardFilterRow({ workspaceId }: { workspaceId: string }) {
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { currentLens, selection } = useBoardSelection()
  const unreadStreamCount = useUnreadStreamCount(workspaceId)

  const unreadOn = searchParams.get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON
  const draftsOn = searchParams.get(BOARD_DRAFTS_PARAM) === BOARD_DRAFTS_ON
  const archivedOn = searchParams.get(BOARD_ARCHIVED_PARAM) === BOARD_ARCHIVED_ON
  const mineOn = currentLens === "mine"
  const hasAxisFilters = hasBoardAxisFilters(selection)
  const canClear = isBoardFiltered(selection) || unreadOn || draftsOn || archivedOn

  return (
    <div className="shrink-0 border-b">
      <div className="mx-auto flex h-12 w-full max-w-[800px] items-center gap-2 px-2 sm:px-4 [@media(pointer:coarse)]:h-14">
        <div
          role="group"
          aria-label="Board filters"
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 scrollbar-none"
        >
          <Link
            to={`${location.pathname}${unreadOn ? clearUnreadSearch(location.search) : unreadFocusSearch(location.search)}`}
            replace
            aria-current={unreadOn ? "true" : undefined}
            className={cn(PILL_CLASS, unreadOn ? PILL_ACTIVE : PILL_IDLE)}
          >
            <CircleDot className="h-3.5 w-3.5" />
            Unread
            {unreadStreamCount > 0 && <span className="tabular-nums text-muted-foreground">{unreadStreamCount}</span>}
          </Link>
          <Link
            to={lensHref(workspaceId, mineOn ? "all" : "mine", location.search)}
            aria-current={mineOn ? "true" : undefined}
            className={cn(PILL_CLASS, mineOn ? PILL_ACTIVE : PILL_IDLE)}
          >
            <User className="h-3.5 w-3.5" />
            Mine
          </Link>
          <BoardFilterMenu workspaceId={workspaceId} active={hasAxisFilters || draftsOn || archivedOn} />
          {hasAxisFilters && <BoardActiveFilterChips workspaceId={workspaceId} selection={selection} />}
        </div>
        {canClear && (
          <Link
            to={`${location.pathname}${clearFiltersSearch(location.search)}`}
            className="flex h-8 shrink-0 items-center px-1 text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline [@media(pointer:coarse)]:h-10"
          >
            Clear
          </Link>
        )}
      </div>
    </div>
  )
}

function BoardFilterMenu({ workspaceId, active }: { workspaceId: string; active: boolean }) {
  const [open, setOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const { selection } = useBoardSelection()

  const streams = useWorkspaceStreams(workspaceId)
  const users = useWorkspaceUsers(workspaceId)
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const allLabels = useWorkspaceLabels(workspaceId)
  const myLabels = useMemo(
    () => allLabels.filter((l) => !l.archivedAt).sort((a, b) => a.name.localeCompare(b.name)),
    [allLabels]
  )

  const muted = useBoardMutedStreamIds(workspaceId)
  const muteStream = useMuteStream(workspaceId)
  const unmuteStream = useUnmuteStream(workspaceId)

  const archivedOn = searchParams.get(BOARD_ARCHIVED_PARAM) === BOARD_ARCHIVED_ON
  const draftsOn = searchParams.get(BOARD_DRAFTS_PARAM) === BOARD_DRAFTS_ON

  const labelFor = (streamId: string) =>
    resolveStreamName(streamId, { streams, users, dmPeers }, "generic") ?? "Unknown stream"

  const showLabels = myLabels.length > 0 || selection.scopeLabelIds.length > 0 || selection.excludeLabelIds.length > 0

  const setParamLists = (entries: Array<[param: string, values: string[]]>) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [param, values] of entries) {
          if (values.length > 0) next.set(param, values.join(","))
          else next.delete(param)
        }
        return next
      },
      { replace: true }
    )
  }

  const trigger = (
    <Button
      variant={active ? "secondary" : "outline"}
      size="sm"
      className="h-8 shrink-0 gap-1.5 rounded-full px-3 text-xs font-normal [@media(pointer:coarse)]:h-10"
    >
      <ListFilter className="h-3.5 w-3.5" />
      Filter
    </Button>
  )

  return (
    <FilterMenuShell title="Filter" open={open} onOpenChange={setOpen} trigger={trigger}>
      <MenuSection title="Streams">
        <BoardScopeOptions
          workspaceId={workspaceId}
          scopeStreamIds={selection.scopeStreamIds}
          excludeStreamIds={selection.excludeStreamIds}
          onStreamFilterChange={(include, exclude) =>
            setParamLists([
              [BOARD_SCOPE_PARAM, include],
              [BOARD_EXCLUDE_SCOPE_PARAM, exclude],
            ])
          }
          labelFor={labelFor}
          mutedStreamIds={muted}
          onToggleMute={(streamId, mute) => (mute ? muteStream.mutate(streamId) : unmuteStream.mutate(streamId))}
        />
      </MenuSection>
      <MenuSection title="Type">
        <BoardTypeOptions
          scopeStreamTypes={selection.scopeStreamTypes}
          excludeStreamTypes={selection.excludeStreamTypes}
          onTypeFilterChange={(include: BoardScopeStreamType[], exclude: BoardScopeStreamType[]) =>
            setParamLists([
              [BOARD_TYPE_PARAM, include],
              [BOARD_EXCLUDE_TYPE_PARAM, exclude],
            ])
          }
        />
      </MenuSection>
      {showLabels && (
        <MenuSection title="Labels">
          <BoardLabelOptions
            myLabels={myLabels}
            scopeLabelIds={selection.scopeLabelIds}
            excludeLabelIds={selection.excludeLabelIds}
            onLabelFilterChange={(include, exclude) =>
              setParamLists([
                [BOARD_LABEL_PARAM, include],
                [BOARD_EXCLUDE_LABEL_PARAM, exclude],
              ])
            }
          />
        </MenuSection>
      )}
      <div className="py-1">
        <MenuToggle
          icon={Pencil}
          label="With drafts"
          active={draftsOn}
          onToggle={() => setParamLists([[BOARD_DRAFTS_PARAM, draftsOn ? [] : [BOARD_DRAFTS_ON]]])}
        />
        <MenuToggle
          icon={Archive}
          label="Archived"
          active={archivedOn}
          onToggle={() => setParamLists([[BOARD_ARCHIVED_PARAM, archivedOn ? [] : [BOARD_ARCHIVED_ON]]])}
        />
      </div>
    </FilterMenuShell>
  )
}

function MenuSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-b last:border-b-0">
      <h3 className={FILTER_MENU_SECTION_LABEL_CLASS}>{title}</h3>
      {children}
    </section>
  )
}

function MenuToggle({
  icon: Icon,
  label,
  active,
  onToggle,
}: {
  icon: FilterIcon
  label: string
  active: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      className="mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-item px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted [@media(pointer:coarse)]:min-h-10"
    >
      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active && <Check className="h-4 w-4 shrink-0" />}
    </button>
  )
}
