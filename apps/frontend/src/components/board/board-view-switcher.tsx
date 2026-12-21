import { useMemo, useState, type ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"
import { Check, ChevronDown, OverflowIcon, EditIcon, Pin, Plus, Trash2, View } from "@/components/icons"
import { BOARD_LENSES, DEFAULT_BOARD_LENS, type BoardView } from "@threahq/types"
import { usePreferencesOptional } from "@/contexts"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useBoardHome, useBoardViews, useDeleteBoardView, useUpdateBoardView } from "@/hooks/use-board-views"
import { useBoardSelection } from "@/hooks/use-board-selection"
import { BOARD_LENS_DEFS } from "@/lib/board/lens-defs"
import { hasBoardAxisFilters } from "@/lib/board/filter-state"
import { cn } from "@/lib/utils"
import { SettingsMenuItem } from "@/components/in-context-settings/settings-gear-link"
import {
  FILTER_MENU_SECTION_LABEL_CLASS,
  FilterMenuShell,
  type FilterIcon,
} from "@/components/board/board-filter-pickers"
import {
  isViewActive,
  lensHref,
  savedViewHref,
  SaveCurrentViewDialog,
  SaveViewDialog,
} from "@/components/board/board-saved-views"
import { clearFiltersSearch, parseLensParam } from "@/components/board/board-filter-params"

export function BoardViewSwitcher({ workspaceId }: { workspaceId: string }) {
  const location = useLocation()
  const prefs = usePreferencesOptional()
  const { currentLens, selection } = useBoardSelection()

  const { data: views } = useBoardViews(workspaceId)
  const { view: homeView } = useBoardHome(workspaceId)
  const update = useUpdateBoardView(workspaceId)
  const remove = useDeleteBoardView(workspaceId)

  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [saving, setSaving] = useState(false)

  const sortedViews = useMemo(() => (views ? [...views].sort((a, b) => a.sortOrder - b.sortOrder) : []), [views])
  const activeView = sortedViews.find((view) => isViewActive(view, selection)) ?? null
  const hasAxisFilters = hasBoardAxisFilters(selection)
  const canSave = activeView === null && hasAxisFilters
  const homeLens = parseLensParam(prefs?.preferences?.boardDefaultLens ?? null)

  let currentLabel = BOARD_LENS_DEFS[currentLens].label
  if (activeView) currentLabel = activeView.name
  else if (hasAxisFilters) currentLabel = "Custom"

  const close = () => setOpen(false)

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`Board view: ${currentLabel}`}
      className="h-8 min-w-0 max-w-[12rem] shrink gap-1 bg-muted/60 px-2.5 font-normal [@media(pointer:coarse)]:h-10"
    >
      <span className="truncate">{currentLabel}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
    </Button>
  )

  return (
    <>
      <FilterMenuShell title="Board views" open={open} onOpenChange={setOpen} trigger={trigger}>
        <section aria-label="Lenses" className="py-1">
          <h3 className={FILTER_MENU_SECTION_LABEL_CLASS}>Lenses</h3>
          {BOARD_LENSES.map((lens) => {
            const def = BOARD_LENS_DEFS[lens]
            const isHome = homeView === null && lens === homeLens
            return (
              <ViewRow
                key={lens}
                to={
                  lens === DEFAULT_BOARD_LENS
                    ? `/w/${workspaceId}/board${clearFiltersSearch(location.search)}`
                    : lensHref(workspaceId, lens, location.search)
                }
                icon={def.icon}
                label={def.label}
                active={lens === currentLens && activeView === null}
                isHome={isHome}
                onNavigate={close}
              >
                <DropdownMenuItem
                  onClick={() => void prefs?.updatePreferences({ boardDefaultLens: lens, boardDefaultViewId: null })}
                >
                  <Pin className={cn("mr-2 h-4 w-4", isHome && "fill-current")} />
                  {isHome ? "Board home" : "Set as board home"}
                </DropdownMenuItem>
                <SettingsMenuItem setting="board-home" label="Board settings" />
              </ViewRow>
            )
          })}
        </section>
        {sortedViews.length > 0 && (
          <section aria-label="Saved views" className="border-t py-1">
            <h3 className={FILTER_MENU_SECTION_LABEL_CLASS}>Views</h3>
            {sortedViews.map((view: BoardView) => {
              const isHome = view.id === homeView?.id
              return (
                <ViewRow
                  key={view.id}
                  to={savedViewHref(workspaceId, view)}
                  icon={View}
                  label={view.name}
                  active={view.id === activeView?.id}
                  isHome={isHome}
                  onNavigate={close}
                >
                  <DropdownMenuItem onClick={() => void prefs?.updatePreferences({ boardDefaultViewId: view.id })}>
                    <Pin className={cn("mr-2 h-4 w-4", isHome && "fill-current")} />
                    {isHome ? "Board home" : "Set as board home"}
                  </DropdownMenuItem>
                  <SettingsMenuItem setting="board-home" label="Board settings" />
                  <DropdownMenuItem
                    onClick={() => {
                      close()
                      setRenaming({ id: view.id, name: view.name })
                    }}
                  >
                    <EditIcon className="mr-2 h-4 w-4" />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => remove.mutate(view.id)}
                    className="text-destructive focus:text-destructive"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete
                  </DropdownMenuItem>
                </ViewRow>
              )
            })}
          </section>
        )}
        <div className="border-t p-1">
          <button
            type="button"
            disabled={!canSave}
            onClick={() => {
              close()
              setSaving(true)
            }}
            className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-60 [@media(pointer:coarse)]:min-h-10"
          >
            <Plus className="h-4 w-4 shrink-0" />
            Save current filters as a view
          </button>
        </div>
      </FilterMenuShell>
      {saving && (
        <SaveCurrentViewDialog workspaceId={workspaceId} open onOpenChange={setSaving} selection={selection} />
      )}
      <SaveViewDialog
        open={renaming !== null}
        initialName={renaming?.name ?? ""}
        isRename
        onOpenChange={(next) => !next && setRenaming(null)}
        onSubmit={(name) => {
          if (renaming) update.mutate({ id: renaming.id, input: { name } })
          setRenaming(null)
        }}
      />
    </>
  )
}

function ViewRow({
  to,
  icon: Icon,
  label,
  active,
  isHome,
  onNavigate,
  children,
}: {
  to: string
  icon: FilterIcon
  label: string
  active: boolean
  isHome: boolean
  onNavigate: () => void
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "group mx-1 flex items-center rounded-control pr-1 transition-colors",
        active ? "bg-primary/10" : "hover:bg-muted/50"
      )}
    >
      <Link
        to={to}
        onClick={onNavigate}
        aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-sm [@media(pointer:coarse)]:min-h-10"
      >
        {isHome ? (
          <Pin className="h-4 w-4 shrink-0 fill-current text-muted-foreground" aria-hidden />
        ) : (
          <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {isHome && <span className="sr-only">(Board home)</span>}
        {active && <Check className="h-4 w-4 shrink-0" aria-hidden />}
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${label}`}
            className="shrink-0 rounded-inline p-1.5 text-muted-foreground transition-colors hover:text-foreground data-[state=open]:text-foreground [@media(pointer:coarse)]:p-3"
          >
            <OverflowIcon className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{children}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
