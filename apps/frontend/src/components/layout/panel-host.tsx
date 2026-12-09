import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react"
import {
  usePanel,
  useCurrentPane,
  isConversationPanel,
  parseAsidePanel,
  parseComposeDraft,
  parseConversationsPanel,
  parsePersonaTestPanel,
  parseContextPanel,
  paneIdentity,
  PaneScope,
  DisplayedPanelLayoutProvider,
  InPaneDrawerProvider,
  presentsAsDrawer,
  coverPaneOf,
  RevealParticipant,
  useRevealReady,
} from "@/contexts"
import { Minimize2 } from "lucide-react"
import {
  Pane,
  PaneDropIndicator,
  PaneFocusContext,
  PanelTabTitle,
  draggedTab,
  paneDropZone,
  usePaneDrop,
  usePaneCovered,
  usePaneFocusEscape,
  type PaneMapCell,
} from "@/components/panes"
import { useResizeDrag } from "@/hooks/use-resize-drag"
import {
  broughtWidth,
  carriedPanelSizes,
  compilePanelGrid,
  defaultPanelGridSizes,
  panelColumnWidths,
  panelGridShape,
  resplit,
  sectionSizes,
  evenPanelColumns,
  evenShares,
  MIN_SECTION_HEIGHT,
  MIN_SECTION_WIDTH,
  type PanelGridSizes,
} from "@/lib/panel-grid"
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer"
import {
  closePanelTab,
  firstColumnHolds,
  fitPanelLayout,
  fitPanelRows,
  floatingPanelTabs,
  panelSectionOf,
  panelIdsOf,
  isPanelOnShow,
  type PaneEdge,
  type PanelLayout,
  type PanelSection,
  type SplitDirection,
} from "@/lib/panel-tabs"
import { isPagePane } from "@/lib/stream-ids"
import { pagePathOf, pagePatternOf } from "@/lib/page-panes"
import { PageRoutes } from "@/components/panes/page-routes"
import { PaneNavigation } from "@/components/panes/pane-navigation"
import { cn } from "@/lib/utils"
import { PanelResizeHandle } from "./panel-resize-handle"
import { PaneShortcuts } from "./pane-shortcuts"
import { useShellCover } from "./app-shell"
import { getDraftPromotionSource } from "@/lib/draft-promotions"
import { StreamPanel } from "@/components/thread"
import { ConversationPanel } from "@/components/conversations/conversation-panel"
import { ConversationsPane } from "@/components/conversations/conversations-pane"
import { ComposePanel } from "@/components/composer/compose-panel"
import { BoardNewPostPanel } from "@/components/board/board-overlay-composer"
import { BOARD_NEW_POST_DRAFT_KEY } from "@/lib/board/draft-keys"
import { AsidePanel } from "@/components/aside/aside-panel"
import { StreamContextPane } from "@/components/stream-context"
import { PersonaTestChatPane } from "@/components/persona-editor/persona-test-chat"

function panelKeyFor(workspaceId: string, panelId: string): string {
  return getDraftPromotionSource(workspaceId, panelId) ?? paneIdentity(panelId)
}

function usePaneKeys(workspaceId: string, ids: readonly string[]): (panelId: string) => string {
  const committed = useRef(new Map<string, string>())
  const idsKey = ids.join(".")
  const pageKeys = useMemo(() => {
    const before = committed.current
    const next = new Map<string, string>()
    const pages = idsKey.split(".").filter((id) => pagePatternOf(id) !== null)
    for (const id of pages) if (before.has(id)) next.set(id, before.get(id)!)
    const gone = [...before].filter(([id]) => !next.has(id))
    for (const id of pages.filter((id) => !next.has(id))) {
      const replaced = gone.filter(([was]) => pagePatternOf(was) === pagePatternOf(id))
      if (replaced.length === 1 && ![...next.values()].includes(replaced[0][1])) {
        next.set(id, replaced[0][1])
        continue
      }
      let key = id
      while ([...next.values()].includes(key)) key = `${key}'`
      next.set(id, key)
    }
    return next
  }, [idsKey])
  useLayoutEffect(() => {
    committed.current = pageKeys
  }, [pageKeys])
  return useCallback(
    (panelId: string) => pageKeys.get(panelId) ?? panelKeyFor(workspaceId, panelId),
    [pageKeys, workspaceId]
  )
}

export interface PageContent {
  node: ReactNode
  ready: boolean
}

export const PagePaneContext = createContext<PageContent | null>(null)

function PagePane() {
  const page = useContext(PagePaneContext)
  useRevealReady(page?.ready ?? true)
  return page?.node ?? null
}

interface PanelHostProps {
  workspaceId: string
  className?: string
}

export function PanelHost({ workspaceId, className }: PanelHostProps) {
  const { panelId } = usePanel()
  const content = <PaneContent workspaceId={workspaceId} panelId={panelId} className={className} />
  return (
    <RevealParticipant label={panelId ?? "empty pane"} covered={usePaneCovered()}>
      {panelId && pagePatternOf(panelId) ? content : <PaneNavigation>{content}</PaneNavigation>}
    </RevealParticipant>
  )
}

function PaneContent({ workspaceId, panelId, className }: PanelHostProps & { panelId: string | null }) {
  const page = panelId && pagePatternOf(panelId)
  if (page) return <PageRoutes workspaceId={workspaceId} path={pagePathOf(panelId)!} pattern={page} />
  if (panelId && isPagePane(panelId)) return <PagePane />
  const composeDraftKey = panelId && parseComposeDraft(panelId)
  const context = panelId && parseContextPanel(panelId)
  const conversationsStreamId = panelId && parseConversationsPanel(panelId)
  const testedPersonaId = panelId && parsePersonaTestPanel(panelId)
  if (testedPersonaId) {
    return (
      <PersonaTestChatPane key={panelId} workspaceId={workspaceId} personaId={testedPersonaId} className={className} />
    )
  }
  if (panelId && isConversationPanel(panelId)) {
    return <ConversationPanel key={panelId} workspaceId={workspaceId} className={className} />
  }
  if (conversationsStreamId) {
    return (
      <ConversationsPane
        key={panelId}
        workspaceId={workspaceId}
        streamId={conversationsStreamId}
        className={className}
      />
    )
  }
  const asideHostId = panelId && parseAsidePanel(panelId)
  if (asideHostId) {
    return <AsidePanel key={panelId} workspaceId={workspaceId} hostStreamId={asideHostId} className={className} />
  }
  if (composeDraftKey === BOARD_NEW_POST_DRAFT_KEY) {
    return <BoardNewPostPanel key={panelId} workspaceId={workspaceId} className={className} />
  }
  if (composeDraftKey) {
    return <ComposePanel key={panelId} workspaceId={workspaceId} draftKey={composeDraftKey} className={className} />
  }
  if (context) {
    return (
      <StreamContextPane
        key={panelKeyFor(workspaceId, panelId)}
        workspaceId={workspaceId}
        streamId={context.streamId}
        filter={context.filter}
        className={className}
      />
    )
  }
  return (
    <StreamPanel
      key={panelId ? panelKeyFor(workspaceId, panelId) : panelId}
      workspaceId={workspaceId}
      className={className}
    />
  )
}

const MIN_STACKED_SECTION_HEIGHT = 320

export function panelMaxRows(height: number): number {
  return height > 0 ? Math.max(1, Math.floor(height / MIN_STACKED_SECTION_HEIGHT)) : Infinity
}

const NO_SPLITS: readonly SplitDirection[] = []
const NO_MAP: readonly PaneMapCell[] = []
const SPLIT_DOWN: readonly SplitDirection[] = ["down"]
const SPLIT_RIGHT: readonly SplitDirection[] = ["right"]
const SPLIT_ANY: readonly SplitDirection[] = ["right", "down"]
const EDGES_ANY: readonly PaneEdge[] = ["left", "right", "top", "bottom"]
const EDGES_ROW: readonly PaneEdge[] = ["top", "bottom"]
const EDGES_BESIDE: readonly PaneEdge[] = ["left", "right"]
const NO_EDGES: readonly PaneEdge[] = []

interface PanelTabStackProps {
  workspaceId: string
  maxColumns: number
  maxRows: number
  stacked: boolean
  layout: PanelLayout
  display: PanelLayout
  grid: PanelGridState
  width: number | null
  firstColumnWidth: number
}

interface PlacedTab {
  key: string
  id: string
  area: string
  inFirstColumn: boolean
  section: PanelSection
  splits: readonly SplitDirection[]
  edges: readonly PaneEdge[]
}

type PanelGridState = ReturnType<typeof usePanelGrid>

export function usePanelGrid(display: PanelLayout, layout: PanelLayout, height: number) {
  const [sizes, setSizes] = usePanelGridSizes(display, layout)
  const heights = useMemo(
    () => sizes.rows.map((shares) => (height > 0 ? sectionSizes(shares, height, MIN_SECTION_HEIGHT) : shares)),
    [sizes.rows, height]
  )
  const { rows, areas } = useMemo(() => compilePanelGrid({ ...sizes, rows: heights }), [sizes, heights])
  return { sizes, setSizes, heights, rows, areas }
}

export function useFittedPanelLayout(
  layout: PanelLayout,
  maxColumns: number,
  stacked: boolean,
  maxRows = Infinity
): PanelLayout {
  const current = useCurrentPane()
  const [lastPanel, setLastPanel] = useState(current)
  if (current !== null && current !== lastPanel && !firstColumnHolds(layout, current)) setLastPanel(current)
  return useMemo(() => {
    if (!stacked) {
      const shown = layout.focused?.[0] ?? current
      return fitPanelRows(fitPanelLayout(layout, maxColumns, false, shown, lastPanel), maxRows, shown, lastPanel)
    }
    const pages = panelIdsOf(layout).filter(presentsAsDrawer).reduce(closePanelTab, layout)
    const shown = current !== null && presentsAsDrawer(current) ? pageUnder(layout, current) : current
    return fitPanelLayout(pages, maxColumns, true, shown)
  }, [layout, maxColumns, maxRows, stacked, current, lastPanel])
}

export function useFocusGridLayout(layout: PanelLayout, stacked: boolean): PanelLayout {
  const [beforeFocus, setBeforeFocus] = useState(layout)
  if (layout.focused === undefined && beforeFocus !== layout) setBeforeFocus(layout)
  return useMemo(() => {
    if (stacked || layout.focused === undefined) return layout
    const before = panelIdsOf(beforeFocus)
    return layout.focused.filter((id) => !before.includes(id)).reduce(closePanelTab, layout)
  }, [layout, stacked, beforeFocus])
}

function pageUnder(layout: PanelLayout, drawer: string): string | null {
  const cover = coverPaneOf(layout, drawer)
  if (cover !== drawer) return cover
  return panelIdsOf(layout).find((id) => !presentsAsDrawer(id)) ?? null
}

function drawerOver(layout: PanelLayout, page: string | null): string | null {
  return panelIdsOf(layout).find((id) => presentsAsDrawer(id) && pageUnder(layout, id) === page) ?? null
}

export function PaneDrawer({ workspaceId, page }: { workspaceId: string; page: string | null }) {
  const { layout, closeTab } = usePanel()
  const id = drawerOver(layout, page)
  const [shown, setShown] = useState(id)
  if (id !== null && id !== shown) setShown(id)
  const section = useMemo(() => (shown ? { ids: [shown], active: shown } : null), [shown])

  return (
    <Drawer open={id !== null} onOpenChange={(open) => !open && id && closeTab(id)} historyEntry={false}>
      <DrawerContent className="h-[88dvh] outline-none md:mx-auto md:max-w-2xl">
        <DrawerTitle className="sr-only">In this stream</DrawerTitle>
        <DrawerDescription className="sr-only">
          Links, files, images, captured memories, and delegated tasks from this conversation.
        </DrawerDescription>
        {shown && section && (
          <div className="flex min-h-0 flex-1 flex-col">
            <InPaneDrawerProvider value>
              <PaneScope panelId={shown} section={section} splits={NO_SPLITS}>
                <ScopedPanelHost workspaceId={workspaceId} />
              </PaneScope>
            </InPaneDrawerProvider>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  )
}

export function PanelTabStack({
  workspaceId,
  maxColumns,
  maxRows,
  stacked,
  layout,
  display,
  grid,
  width,
  firstColumnWidth,
}: PanelTabStackProps) {
  const { setCurrentPane, focusTab, closeTab } = usePanel()
  const current = useCurrentPane()
  const { sizes, setSizes, heights, areas } = grid
  const panelShares = sizes.columns.slice(1)
  const columnWidths = width === null ? null : panelColumnWidths(panelShares, width)

  const folded = display !== layout
  const besideFits = layout.columns.length < maxColumns
  const splitsOf = (section: PanelSection, column: number) => {
    if (folded || section.ids.length < 2) return NO_SPLITS
    const belowFits = layout.columns[column].length < maxRows
    if (besideFits) return belowFits ? SPLIT_ANY : SPLIT_RIGHT
    return belowFits ? SPLIT_DOWN : NO_SPLITS
  }
  const edgesOf = (column: number) => {
    if (folded) return NO_EDGES
    const belowFits = layout.columns[column].length < maxRows
    if (besideFits) return belowFits ? EDGES_ANY : EDGES_BESIDE
    return belowFits ? EDGES_ROW : NO_EDGES
  }
  const drops = usePaneDrop()
  const keyOf = usePaneKeys(workspaceId, panelIdsOf(layout))
  const members = floatingPanelTabs(layout, stacked)
  const floating = members.length > 0
  const unplaced: PlacedTab[] = members.flatMap((id) => {
    const section = isPanelOnShow(display, id) ? null : panelSectionOf(layout, id)
    if (!section) return []
    return [
      {
        key: keyOf(id),
        id,
        area: "auto",
        inFirstColumn: false,
        section,
        splits: NO_SPLITS,
        edges: NO_EDGES,
      },
    ]
  })
  const tabs: PlacedTab[] = display.columns
    .flatMap((sections, column) =>
      sections.flatMap((section, row) => {
        const splits = splitsOf(section, column)
        const edges = edgesOf(column)
        return section.ids.map((id) => ({
          key: keyOf(id),
          id,
          area: areas[column][row],
          inFirstColumn: firstColumnHolds(layout, id),
          section,
          splits,
          edges,
        }))
      })
    )
    .filter((tab) => !unplaced.some((member) => member.id === tab.id))
    .concat(unplaced)
    .sort((a, b) => (a.key < b.key ? -1 : 1))

  const sections = display.columns.flat()
  const shownSection = sections.find((section) => section.active === current) ?? sections[0]
  const panes = stacked ? undefined : sections.map((section) => section.active)

  const firstShare = firstColumnWidth + (width ?? 0) > 0 ? firstColumnWidth / (firstColumnWidth + (width ?? 0)) : 1
  const restore = useCallback(() => focusTab(null), [focusTab])
  const draft = members.find((id) => parseComposeDraft(id) !== null)
  const dismiss = useCallback(() => (draft ? closeTab(draft) : restore()), [draft, closeTab, restore])
  usePaneFocusEscape(floating, dismiss)
  useShellCover(floating)
  const map = useMemo(
    () => (floating ? paneMap(display, sizes, members, firstShare) : NO_MAP),
    [floating, display, sizes, members, firstShare]
  )
  const focus = useMemo(() => (stacked ? null : { focused: members, map }), [stacked, members, map])
  const unplacedKey = unplaced.map((tab) => tab.id).join(".")
  const screen = useMemo(() => {
    if (unplacedKey === "") return display
    const ids = unplacedKey.split(".")
    const grid = ids.reduce(closePanelTab, display)
    return { columns: [...grid.columns, ...ids.map((id) => [{ ids: [id], active: id }])] }
  }, [display, unplacedKey])
  const ghosts = tabs.filter((tab) => tab.area !== "auto" && members.includes(tab.id))
  const brought = broughtWidth(layout, draggedTab(), [firstColumnWidth, ...(columnWidths ?? [])])

  const shownWidths = columnWidths ?? []
  const columnResizers = shownWidths
    .slice(1)
    .map((shown, index) => (
      <SectionResizer
        key={`column:${keyOf(display.columns[index + 2][0].ids[0])}`}
        axis="x"
        area={`1 / ${index + 3} / -1 / ${index + 4}`}
        size={shownWidths[index]}
        span={shownWidths[index] + shown}
        min={MIN_SECTION_WIDTH}
        onResize={(px) => setSizes({ ...sizes, columns: [sizes.columns[0], ...resplit(shownWidths, index, px)] })}
        onReset={() => setSizes(evenPanelColumns(sizes))}
      />
    ))
  const rowResizers = heights.flatMap((shownHeights, column) =>
    shownHeights.slice(1).map((shown, index) => (
      <SectionResizer
        key={`row:${keyOf(display.columns[column][index + 1].ids[0])}`}
        axis="y"
        area={areas[column][index + 1]}
        size={shownHeights[index]}
        span={shownHeights[index] + shown}
        min={MIN_SECTION_HEIGHT}
        onResize={(px) =>
          setSizes({
            ...sizes,
            rows: sizes.rows.map((shares, at) => (at === column ? resplit(shownHeights, index, px) : shares)),
          })
        }
        onReset={() =>
          setSizes({ ...sizes, rows: sizes.rows.map((shares, at) => (at === column ? evenShares(shares) : shares)) })
        }
      />
    ))
  )

  return (
    <>
      <PaneFocusContext.Provider value={focus}>
        <DisplayedPanelLayoutProvider value={screen}>
          {tabs.map((tab) => {
            const member = members.indexOf(tab.id)
            return (
              <Pane
                key={tab.key}
                area={member === -1 ? tab.area : "auto"}
                covered={tab.id !== tab.section.active}
                inert={floating && member === -1}
                className={cn(
                  "bg-background",
                  member !== -1 && "fixed inset-y-5 z-[47] rounded-[10px] border shadow-[0_24px_60px_rgba(0,0,0,0.28)]",
                  floating && member === -1 && "isolate"
                )}
                style={member === -1 ? undefined : floatingSlot(member, members.length)}
                data-testid={tab.inFirstColumn ? "main-pane" : "panel"}
                data-panel-tab={tab.id}
                data-front-panel={tab.id === current || undefined}
                data-focused-pane={member !== -1 || undefined}
                onClickCapture={() => setCurrentPane(tab.id)}
                onFocusCapture={(event) => {
                  if (event.target.matches(":focus-visible")) setCurrentPane(tab.id)
                }}
                {...paneDropZone(drops, tab.id, tab.edges)}
              >
                <PaneScope panelId={tab.id} section={tab.section} splits={tab.splits}>
                  <ScopedPanelHost workspaceId={workspaceId} />
                </PaneScope>
              </Pane>
            )
          })}
        </DisplayedPanelLayoutProvider>
      </PaneFocusContext.Provider>
      {display.columns.map((sections, column) =>
        sections.map((section, row) => (
          <PaneDropIndicator key={`${column}:${row}`} of={section.active} area={areas[column][row]} width={brought} />
        ))
      )}
      {ghosts.map((ghost) => (
        <div
          key={ghost.key}
          aria-hidden
          data-testid="pane-focus-ghost"
          style={{ gridArea: ghost.area }}
          className="grid min-h-0 min-w-0 place-items-center bg-background bg-[repeating-linear-gradient(135deg,transparent_0_10px,hsl(0_0%_50%/0.05)_10px_20px)] text-sm text-muted-foreground"
        >
          <div className="flex max-w-[80%] items-center gap-2 rounded-lg border border-dashed px-3 py-2">
            <span className="truncate">
              <PanelTabTitle workspaceId={workspaceId} panelId={ghost.id} />
            </span>
            <Minimize2 className="h-4 w-4 shrink-0" />
          </div>
        </div>
      ))}
      {floating && (
        <div
          data-testid="pane-focus-scrim"
          className="fixed inset-0 z-[46] bg-[rgba(30,20,10,0.22)] dark:bg-black/55"
          onClick={dismiss}
        />
      )}
      {!floating && columnResizers}
      {!floating && rowResizers}
      {shownSection?.active && (
        <PaneScope panelId={shownSection.active} section={shownSection} splits={NO_SPLITS}>
          <PaneShortcuts panes={panes} />
        </PaneScope>
      )}
    </>
  )
}

const sum = (shares: readonly number[]) => shares.reduce((total, share) => total + share, 0)

function floatingSlot(index: number, count: number): CSSProperties {
  return {
    left: `calc(20px + (100% - 28px) * ${index} / ${count})`,
    width: `calc((100% - 28px) / ${count} - 12px)`,
  }
}

function paneMap(
  display: PanelLayout,
  sizes: PanelGridSizes,
  focused: readonly string[],
  firstShare: number
): PaneMapCell[] {
  const rest = sum(sizes.columns.slice(1))
  const left = (column: number) =>
    column === 0 ? 0 : firstShare + ((1 - firstShare) * sum(sizes.columns.slice(1, column))) / rest
  return display.columns.flatMap((sections, column) => {
    const rows = sizes.rows[column]
    const height = sum(rows)
    const width = column === 0 ? firstShare : ((1 - firstShare) * sizes.columns[column]) / rest
    return sections.map((section, row) => ({
      x: left(column),
      y: sum(rows.slice(0, row)) / height,
      width,
      height: rows[row] / height,
      focused: focused.includes(section.active),
    }))
  })
}

function usePanelGridSizes(display: PanelLayout, layout: PanelLayout) {
  const arrangement = panelGridShape(layout)
  const shape = panelGridShape(display)
  const [stored, setStored] = useState<{ arrangement: string; byShape: Record<string, PanelGridSizes> }>({
    arrangement,
    byShape: {},
  })
  const shown = useRef(display)
  useLayoutEffect(() => {
    shown.current = display
  })
  if (stored.arrangement !== arrangement) {
    const held = stored.byShape[panelGridShape(shown.current)]
    const carried = held ? carriedPanelSizes(shown.current, held, display) : null
    setStored({ arrangement, byShape: carried ? { [shape]: carried } : {} })
  }
  const setSizes = useCallback(
    (next: PanelGridSizes) => setStored((current) => ({ ...current, byShape: { ...current.byShape, [shape]: next } })),
    [shape]
  )
  const fallback = useMemo(() => defaultPanelGridSizes(display), [display])
  return [(stored.arrangement === arrangement && stored.byShape[shape]) || fallback, setSizes] as const
}

export function useHostHeight(host: RefObject<HTMLElement | null>) {
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => setHeight(element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [host])
  return height
}

interface SectionResizerProps {
  axis: "x" | "y"
  area: string
  size: number
  span: number
  min: number
  onResize: (size: number) => void
  onReset: () => void
}

function SectionResizer({ axis, area, size, span, min, onResize, onReset }: SectionResizerProps) {
  const floor = Math.min(min, span / 2)
  const max = span - floor
  const clamp = useCallback((next: number) => Math.max(floor, Math.min(max, next)), [floor, max])
  const resize = useCallback((next: number) => onResize(clamp(next)), [onResize, clamp])
  const shown = clamp(size)
  const { isResizing, handleResizeStart, handleResizeMove, handleResizeEnd } = useResizeDrag({
    width: shown,
    onWidthChange: resize,
    direction: axis === "x" ? "right" : "down",
  })
  const [shrinkKey, growKey] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== shrinkKey && event.key !== growKey) return
    event.preventDefault()
    const step = event.shiftKey ? 50 : 10
    resize(event.key === growKey ? shown + step : shown - step)
  }
  return (
    <PanelResizeHandle
      axis={axis}
      style={{ gridArea: area }}
      className={cn("z-10", axis === "x" ? "justify-self-start" : "self-start")}
      isResizing={isResizing}
      panelWidth={Math.round(shown)}
      minWidth={Math.round(floor)}
      maxWidth={Math.round(max)}
      onPointerDown={handleResizeStart}
      onPointerMove={handleResizeMove}
      onPointerEnd={handleResizeEnd}
      onKeyDown={handleKeyDown}
      onReset={onReset}
      ariaLabel={axis === "x" ? "Resize panels side by side" : "Resize stacked panels"}
    />
  )
}

const ScopedPanelHost = memo(PanelHost)
