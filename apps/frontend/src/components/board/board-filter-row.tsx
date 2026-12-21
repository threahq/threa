import { useMemo, useState, type ComponentPropsWithoutRef, type ReactNode } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"
import { Archive, Check, ChevronDown, EditIcon, X } from "@/components/icons"
import type { BoardScopeStreamType } from "@threahq/types"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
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
import { boardAxisFilterCount, hasBoardAxisFilters, isBoardFiltered } from "@/lib/board/filter-state"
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

const SENTENCE_VALUE_CLASS =
  "inline-flex min-h-8 items-center gap-0.5 rounded-inline font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-10"

function SentenceValue({ children, ...props }: ComponentPropsWithoutRef<"button">) {
  return (
    <button type="button" className={SENTENCE_VALUE_CLASS} {...props}>
      {children}
      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
    </button>
  )
}

function SentenceChoice({
  value,
  options,
}: {
  value: string
  options: Array<{ label: ReactNode; to: string; selected: boolean; replace?: boolean }>
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SentenceValue>{value}</SentenceValue>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {options.map((option) => (
          <DropdownMenuItem key={option.to} asChild>
            <Link to={option.to} replace={option.replace} aria-current={option.selected ? "true" : undefined}>
              <span className="flex-1">{option.label}</span>
              {option.selected && <Check aria-hidden="true" />}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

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
  const menuFilterCount = boardAxisFilterCount(selection) + Number(draftsOn) + Number(archivedOn)

  return (
    <div className="shrink-0 border-b">
      <div
        role="group"
        aria-label="Board filters"
        className="mx-auto flex min-h-12 w-full max-w-[800px] flex-wrap items-center gap-x-1.5 gap-y-1 px-3 py-1.5 text-sm text-muted-foreground sm:px-4 [@media(pointer:coarse)]:min-h-14"
      >
        <span>Showing</span>
        <SentenceChoice
          value={unreadOn ? "unread" : "all posts"}
          options={[
            {
              label: "All posts",
              to: `${location.pathname}${clearUnreadSearch(location.search)}`,
              selected: !unreadOn,
              replace: true,
            },
            {
              label: (
                <>
                  Unread
                  {unreadStreamCount > 0 && (
                    <span className="ml-2 tabular-nums text-muted-foreground">{unreadStreamCount}</span>
                  )}
                </>
              ),
              to: `${location.pathname}${unreadFocusSearch(location.search)}`,
              selected: unreadOn,
              replace: true,
            },
          ]}
        />
        <span>in</span>
        <SentenceChoice
          value={mineOn ? "your conversations" : "all conversations"}
          options={[
            { label: "All conversations", to: lensHref(workspaceId, "all", location.search), selected: !mineOn },
            { label: "Your conversations", to: lensHref(workspaceId, "mine", location.search), selected: mineOn },
          ]}
        />
        <span>from</span>
        <BoardFilterMenu workspaceId={workspaceId} filterCount={menuFilterCount} />
        {hasAxisFilters && (
          <span className="flex basis-full flex-wrap items-center gap-x-4 gap-y-1 sm:basis-auto sm:pl-2">
            <BoardActiveFilterChips workspaceId={workspaceId} selection={selection} />
          </span>
        )}
        {canClear && (
          <Link
            to={`${location.pathname}${clearFiltersSearch(location.search)}`}
            className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground [@media(pointer:coarse)]:min-h-10"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Clear
          </Link>
        )}
      </div>
    </div>
  )
}

function BoardFilterMenu({ workspaceId, filterCount }: { workspaceId: string; filterCount: number }) {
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

  const triggerText = filterCount === 0 ? "all streams" : `${filterCount} ${filterCount === 1 ? "filter" : "filters"}`
  const trigger = <SentenceValue aria-label={`Filter: ${triggerText}`}>{triggerText}</SentenceValue>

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
