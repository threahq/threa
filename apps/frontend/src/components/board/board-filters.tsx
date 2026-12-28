import { useMemo, useState, type MouseEventHandler, type ReactNode } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"
import { Archive, Check, EditIcon, ListFilter } from "@/components/icons"
import type { BoardScopeStreamType } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { FadeScroll } from "@/components/ui/scroll-area"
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
import { boardAxisFilterCount } from "@/lib/board/filter-state"
import { cn } from "@/lib/utils"
import {
  BoardLabelOptions,
  BoardScopeOptions,
  BoardTypeOptions,
  FILTER_MENU_SECTION_LABEL_CLASS,
  FilterMenuShell,
  type FilterIcon,
} from "@/components/board/board-filter-pickers"
import { BoardActiveFilterChips } from "@/components/board/board-active-filter-chips"
import type { BoardUnread } from "@/components/board/use-board-unread"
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

export function BoardFilterControls({ workspaceId, unread }: { workspaceId: string; unread: BoardUnread }) {
  return (
    <div className="flex shrink-0 items-center">
      <UnreadToggle unread={unread} />
      <BoardFilterMenu workspaceId={workspaceId} />
    </div>
  )
}

function UnreadToggle({ unread: { total, shown, hiddenByFilters } }: { unread: BoardUnread }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const search = searchParams.toString()
  const active = searchParams.get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON
  const nextSearch = active ? clearUnreadSearch(search) : unreadFocusSearch(search)

  return (
    <Button
      variant="ghost"
      aria-pressed={active}
      onClick={() => setSearchParams(nextSearch, { replace: true })}
      className={cn("gap-1 px-2 font-normal", active ? "bg-muted text-foreground" : "text-muted-foreground")}
    >
      Unread{" "}
      {total > 0 && <span className="tabular-nums">{active && hiddenByFilters > 0 ? `${shown}/${total}` : total}</span>}
    </Button>
  )
}

export function BoardFilterLine({ workspaceId }: { workspaceId: string }) {
  const { selection } = useBoardSelection()

  return (
    <FadeScroll
      axis="x"
      role="group"
      aria-label="Board filters"
      className="mx-auto flex h-11 w-full max-w-[800px] items-center gap-4 overscroll-x-contain px-3 text-sm scrollbar-none sm:px-4"
    >
      <BoardActiveFilterChips workspaceId={workspaceId} selection={selection} />
      <ClearFilters className="-mr-3 ml-auto font-normal text-muted-foreground" />
    </FadeScroll>
  )
}

function ClearFilters({
  replace,
  onClick,
  className,
}: {
  replace?: boolean
  onClick?: MouseEventHandler<HTMLAnchorElement>
  className?: string
}) {
  const location = useLocation()
  return (
    <Button variant="ghost" asChild className={cn("shrink-0", className)}>
      <Link to={`${location.pathname}${clearFiltersSearch(location.search)}`} replace={replace} onClick={onClick}>
        Clear
      </Link>
    </Button>
  )
}

const keepFocusInMenuAsClearUnmounts: MouseEventHandler<HTMLAnchorElement> = (event) =>
  event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus()

function BoardFilterMenu({ workspaceId }: { workspaceId: string }) {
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

  const filterCount = boardAxisFilterCount(selection) + Number(draftsOn) + Number(archivedOn)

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
      variant="ghost"
      aria-label={filterCount > 0 ? `Filter, ${filterCount} on` : "Filter"}
      className={cn("gap-1 px-2 font-normal", filterCount === 0 && "text-muted-foreground")}
    >
      <ListFilter aria-hidden="true" />
      {filterCount > 0 && <span className="tabular-nums">{filterCount}</span>}
    </Button>
  )

  return (
    <FilterMenuShell
      title="Filter"
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      align="end"
      footer={filterCount > 0 && <ClearFilters replace onClick={keepFocusInMenuAsClearUnmounts} />}
    >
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
          icon={EditIcon}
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
      className="mx-1 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted [@media(pointer:coarse)]:min-h-10"
    >
      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active && <Check className="h-4 w-4 shrink-0" />}
    </button>
  )
}
