import { useMemo, useState } from "react"
import { Link, useLocation, useSearchParams } from "react-router-dom"
import { Archive, Bookmark, Check, MoreHorizontal, Pencil, Pin, Trash2 } from "lucide-react"
import { BOARD_LENSES, DEFAULT_BOARD_LENS, type BoardLens, type BoardScopeStreamType } from "@threahq/types"
import { useSidebar, usePreferencesOptional } from "@/contexts"
import { cn } from "@/lib/utils"
import { useBoardHome, useBoardViews, useDeleteBoardView, useUpdateBoardView } from "@/hooks/use-board-views"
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
import { isViewActive, lensHref, savedViewHref, SaveViewDialog } from "@/components/board/board-saved-views"
import {
  BoardScopePicker,
  BoardTypePicker,
  BoardLabelPicker,
  type FilterIcon,
} from "@/components/board/board-filter-pickers"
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
  clearFiltersSearch,
  parseLensParam,
} from "@/components/board/board-filter-params"
import { BOARD_LENS_DEFS } from "@/lib/board/lens-defs"
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { SidebarDropdownMenu } from "./sidebar-actions"
import { BoardFilterChips } from "./board-filter-chips"
import { BoardUnreadRow } from "./board-link-row"
import { SettingsMenuItem } from "@/components/in-context-settings/settings-gear-link"

interface BoardModeBlockProps {
  workspaceId: string
  unreadStreamCount: number
  lensTotals?: Record<BoardLens, number> | null
}

const ROW_CLASS = "flex items-center gap-2.5 rounded-lg px-4 py-2 text-sm font-medium transition-colors"
const SECTION_LABEL_CLASS =
  "m-0 px-4 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"

export function BoardModeBlock({ workspaceId, lensTotals, unreadStreamCount }: BoardModeBlockProps) {
  const { collapseOnMobile } = useSidebar()
  const location = useLocation()
  const prefs = usePreferencesOptional()

  const { currentLens, selection } = useBoardSelection()

  const { data: views } = useBoardViews(workspaceId)
  const { view: homeView } = useBoardHome(workspaceId)
  const update = useUpdateBoardView(workspaceId)
  const remove = useDeleteBoardView(workspaceId)

  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)

  const activeViewId = views?.find((view) => isViewActive(view, selection))?.id ?? null

  const sortedViews = useMemo(() => (views ? [...views].sort((a, b) => a.sortOrder - b.sortOrder) : []), [views])

  const hasActiveFilters =
    selection.scopeStreamIds.length > 0 ||
    selection.scopeStreamTypes.length > 0 ||
    selection.scopeLabelIds.length > 0 ||
    selection.excludeStreamIds.length > 0 ||
    selection.excludeStreamTypes.length > 0 ||
    selection.excludeLabelIds.length > 0

  const homeLens = parseLensParam(prefs?.preferences?.boardDefaultLens ?? null)
  const homeViewActive = homeView != null

  return (
    <div className="mb-2 space-y-1">
      <BoardModeFilters workspaceId={workspaceId} unreadStreamCount={unreadStreamCount} />

      {hasActiveFilters && <BoardFilterChips workspaceId={workspaceId} />}

      {sortedViews.length > 0 && (
        <div className="pt-1">
          <h3 className={SECTION_LABEL_CLASS}>Views</h3>
          {sortedViews.map((view) => {
            const active = view.id === activeViewId
            const isHome = view.id === homeView?.id
            return (
              <div
                key={view.id}
                className={cn(
                  "group flex items-center rounded-lg pr-2 transition-colors",
                  active ? "bg-primary/10" : "hover:bg-muted/50"
                )}
              >
                <Link
                  to={savedViewHref(workspaceId, view)}
                  onClick={collapseOnMobile}
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-4 text-sm font-medium",
                    !active && "text-muted-foreground"
                  )}
                >
                  {isHome ? (
                    <Pin className="h-4 w-4 shrink-0 fill-current" aria-label="Board home" />
                  ) : (
                    <Bookmark className="h-4 w-4 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{view.name}</span>
                </Link>
                <SidebarDropdownMenu
                  trigger={
                    <button
                      type="button"
                      aria-label={`Actions for ${view.name}`}
                      className="shrink-0 rounded p-1.5 text-muted-foreground/40 transition-colors hover:text-foreground focus-visible:text-foreground group-hover:text-muted-foreground data-[state=open]:text-foreground"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  }
                >
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => void prefs?.updatePreferences({ boardDefaultViewId: view.id })}>
                      <Pin className={cn("mr-2 h-4 w-4", isHome && "fill-current")} />
                      {isHome ? "Board home" : "Set as board home"}
                    </DropdownMenuItem>
                    <SettingsMenuItem setting="board-home" label="Board settings" />
                    <DropdownMenuItem onClick={() => setRenaming({ id: view.id, name: view.name })}>
                      <Pencil className="mr-2 h-4 w-4" />
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => remove.mutate(view.id)}
                      className="text-destructive focus:text-destructive"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </SidebarDropdownMenu>
              </div>
            )
          })}
        </div>
      )}

      <div className="pt-1">
        <h3 className={SECTION_LABEL_CLASS}>Lenses</h3>
        {BOARD_LENSES.map((value) => {
          const def = BOARD_LENS_DEFS[value]
          const Icon = def.icon
          const active = value === currentLens && activeViewId === null
          const count = lensTotals?.[value] ?? null
          const isHome = !homeViewActive && value === homeLens
          return (
            <div
              key={value}
              className={cn(
                "group flex items-center rounded-lg pr-2 transition-colors",
                active ? "bg-primary/10" : "hover:bg-muted/50"
              )}
            >
              <Link
                to={
                  value === DEFAULT_BOARD_LENS
                    ? `/w/${workspaceId}/board${clearFiltersSearch(location.search)}`
                    : lensHref(workspaceId, value, location.search)
                }
                onClick={collapseOnMobile}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-4 text-sm font-medium",
                  !active && "text-muted-foreground"
                )}
              >
                {isHome ? (
                  <Pin aria-hidden className="h-4 w-4 shrink-0 fill-current" />
                ) : (
                  <Icon className="h-4 w-4 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{def.label}</span>
                {count !== null && (
                  <span aria-hidden className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {count}
                  </span>
                )}
              </Link>
              <SidebarDropdownMenu
                trigger={
                  <button
                    type="button"
                    aria-label={isHome ? `Actions for ${def.label} (board home)` : `Actions for ${def.label}`}
                    className="shrink-0 rounded p-1.5 text-muted-foreground/40 transition-colors hover:text-foreground focus-visible:text-foreground group-hover:text-muted-foreground data-[state=open]:text-foreground"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                }
              >
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => void prefs?.updatePreferences({ boardDefaultLens: value, boardDefaultViewId: null })}
                  >
                    <Pin className={cn("mr-2 h-4 w-4", isHome && "fill-current")} />
                    {isHome ? "Board home" : "Set as board home"}
                  </DropdownMenuItem>
                  <SettingsMenuItem setting="board-home" label="Board settings" />
                </DropdownMenuContent>
              </SidebarDropdownMenu>
            </div>
          )
        })}
      </div>

      <SaveViewDialog
        open={renaming !== null}
        initialName={renaming?.name ?? ""}
        isRename
        onOpenChange={(open) => !open && setRenaming(null)}
        onSubmit={(name) => {
          if (renaming) update.mutate({ id: renaming.id, input: { name } })
          setRenaming(null)
        }}
      />
    </div>
  )
}

function BoardModeFilters({ workspaceId, unreadStreamCount }: { workspaceId: string; unreadStreamCount: number }) {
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

  const showArchived = searchParams.get(BOARD_ARCHIVED_PARAM) === BOARD_ARCHIVED_ON
  const draftsOnly = searchParams.get(BOARD_DRAFTS_PARAM) === BOARD_DRAFTS_ON

  const labelFor = (streamId: string) =>
    resolveStreamName(streamId, { streams, users, dmPeers }, "generic") ?? "Unknown stream"

  const showLabelsPicker =
    myLabels.length > 0 || selection.scopeLabelIds.length > 0 || selection.excludeLabelIds.length > 0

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
  const setStreamFilter = (include: string[], exclude: string[]) =>
    setParamLists([
      [BOARD_SCOPE_PARAM, include],
      [BOARD_EXCLUDE_SCOPE_PARAM, exclude],
    ])
  const setTypeFilter = (include: BoardScopeStreamType[], exclude: BoardScopeStreamType[]) =>
    setParamLists([
      [BOARD_TYPE_PARAM, include],
      [BOARD_EXCLUDE_TYPE_PARAM, exclude],
    ])
  const setLabelFilter = (include: string[], exclude: string[]) =>
    setParamLists([
      [BOARD_LABEL_PARAM, include],
      [BOARD_EXCLUDE_LABEL_PARAM, exclude],
    ])

  return (
    <div className="pt-1">
      <h3 className={SECTION_LABEL_CLASS}>Filters</h3>
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-1">
        <BoardScopePicker
          workspaceId={workspaceId}
          scopeStreamIds={selection.scopeStreamIds}
          excludeStreamIds={selection.excludeStreamIds}
          onStreamFilterChange={setStreamFilter}
          labelFor={labelFor}
          mutedStreamIds={muted}
          onToggleMute={(streamId, mute) => (mute ? muteStream.mutate(streamId) : unmuteStream.mutate(streamId))}
        />
        <BoardTypePicker
          scopeStreamTypes={selection.scopeStreamTypes}
          excludeStreamTypes={selection.excludeStreamTypes}
          onTypeFilterChange={setTypeFilter}
        />
        {showLabelsPicker && (
          <BoardLabelPicker
            myLabels={myLabels}
            scopeLabelIds={selection.scopeLabelIds}
            excludeLabelIds={selection.excludeLabelIds}
            onLabelFilterChange={setLabelFilter}
          />
        )}
      </div>
      <BoardUnreadRow workspaceId={workspaceId} unreadStreamCount={unreadStreamCount} />
      <FilterToggleRow
        icon={Archive}
        label="Archived"
        active={showArchived}
        onToggle={() => setParamLists([[BOARD_ARCHIVED_PARAM, showArchived ? [] : [BOARD_ARCHIVED_ON]]])}
      />
      <FilterToggleRow
        icon={Pencil}
        label="With drafts"
        active={draftsOnly}
        onToggle={() => setParamLists([[BOARD_DRAFTS_PARAM, draftsOnly ? [] : [BOARD_DRAFTS_ON]]])}
      />
    </div>
  )
}

function FilterToggleRow({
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
      className={cn(ROW_CLASS, "w-full", active ? "bg-primary/10" : "text-muted-foreground hover:bg-muted/50")}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {active && <Check className="h-4 w-4 shrink-0" />}
    </button>
  )
}
