import { useCallback, useEffect, useLayoutEffect, useRef, useMemo, useState, type ReactNode } from "react"
import {
  closePanelTab,
  dropPanelTab,
  floatingPanelTabs,
  panelIdsOf,
  primaryPanelOf,
  type PaneDrop,
} from "@/lib/panel-tabs"
import { usePanelLayout } from "@/hooks/use-panel-layout"
import { useElementWidth } from "@/hooks/use-element-width"
import { createAsidePanelId, parseAsidePanel, usePanel, useSidebar } from "@/contexts"
import { PanelResizeHandle, usePanelInset } from "@/components/layout"
import { AsideCoversPanesContext, AsideMobileSheet, useAsideHost, useAsideIsSheet } from "@/components/aside"
import { asidePaneOf, useAsideForHost, withoutAsidePanes, type OpenAsideState } from "@/stores/aside-store"
import {
  PagePaneContext,
  type PageContent,
  PaneDrawer,
  PanelTabStack,
  panelMaxRows,
  useFittedPanelLayout,
  useFocusGridLayout,
  useHostHeight,
  usePanelGrid,
} from "@/components/layout/panel-host"
import {
  droppedPanelSizes,
  evenPanelColumns,
  panelColumnWidths,
  panelGridShape,
  type PanelGridSizes,
} from "@/lib/panel-grid"
import { PaneHost } from "./pane-host"
import { prefersReducedMotion } from "./pane-glide"
import { PaneDropContext, usePaneDropState } from "./pane-drop"

interface PagePanesProps {
  workspaceId: string
  page?: PageContent
  error?: ReactNode
}

export function PagePanes({ workspaceId, page, error = null }: PagePanesProps) {
  const { isMobile } = useSidebar()
  const { layout } = usePanel()
  const containerRef = useRef<HTMLDivElement>(null)
  const containerWidth = useElementWidth(containerRef)
  const containerHeight = useHostHeight(containerRef)
  const maxRows = panelMaxRows(containerHeight)
  const panes = useMemo(() => panelIdsOf(layout), [layout])
  const asideHostKey = useAsideHost(panes)
  const asideIsSheet = useAsideIsSheet()
  const openAside = useAsideForHost(asideHostKey)
  useAsidePane(openAside, asideIsSheet, panes)
  const asideSheet = asideIsSheet ? openAside : null
  const heldPane = asideSheet !== null ? asidePaneOf(layout, asideSheet.hostStreamId, true) : null
  const pageLayout = useMemo(() => {
    const shown = asideIsSheet ? withoutAsidePanes(layout) : layout
    return heldPane === null ? shown : closePanelTab(shown, heldPane)
  }, [layout, asideIsSheet, heldPane])
  const gridLayout = useFocusGridLayout(pageLayout, isMobile)
  const isPanelOpen = gridLayout.columns.length > 1
  const phonePages = useFittedPanelLayout(pageLayout, 1, true)
  const shownPage = primaryPanelOf(phonePages)
  const {
    panelWidth,
    maxWidth,
    minWidth,
    displayWidth,
    isResizing,
    handleResizeStart,
    handleResizeMove,
    handleResizeEnd,
    handleResizeKeyDown,
    handleResizeReset,
    sizePanel,
    maxColumns,
  } = usePanelLayout(isPanelOpen, { containerRef, columns: gridLayout.columns.length - 1 })
  const fittedPanels = useFittedPanelLayout(gridLayout, maxColumns + 1, false, maxRows)
  const display = isMobile ? phonePages : fittedPanels
  const panelGrid = usePanelGrid(display, gridLayout, containerHeight)
  const columnWidths = useMemo(
    () => (displayWidth > 0 ? panelColumnWidths(panelGrid.sizes.columns.slice(1), displayWidth) : []),
    [panelGrid.sizes.columns, displayWidth]
  )

  const [dropped, setDropped] = useState<{ before: string; after: string; sizes: PanelGridSizes } | null>(null)
  const arrangement = JSON.stringify(gridLayout.columns)
  const shape = panelGridShape(gridLayout)
  const shown = useRef({ arrangement, shape })
  const settled = useRef(false)
  const glides = !isMobile && settled.current && shown.current.arrangement !== arrangement && !prefersReducedMotion()
  useLayoutEffect(() => {
    shown.current = { arrangement, shape }
  })
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      settled.current = true
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  if (dropped !== null && arrangement !== dropped.before) {
    setDropped(null)
    if (arrangement === dropped.after) {
      panelGrid.setSizes(dropped.sizes)
      sizePanel(sum(dropped.sizes.columns.slice(1)), dropped.sizes.columns.length - 1)
    }
  }
  const sizeDrop = useCallback(
    (panelId: string, drop: PaneDrop) => {
      const after = dropPanelTab(gridLayout, panelId, drop)
      const folds =
        panelGridShape(gridLayout) !== panelGridShape(display) ||
        after.columns.length > maxColumns + 1 ||
        after.columns.some((sections) => sections.length > maxRows)
      if (drop.kind !== "edge" || folds) return
      const widths = [Math.max(0, containerWidth - displayWidth), ...columnWidths]
      setDropped({
        before: JSON.stringify(gridLayout.columns),
        after: JSON.stringify(after.columns),
        sizes: droppedPanelSizes(display, widths, panelGrid.heights, after, panelId, drop.side),
      })
    },
    [gridLayout, display, maxColumns, maxRows, containerWidth, displayWidth, columnWidths, panelGrid.heights]
  )
  const paneDrops = usePaneDropState(workspaceId, sizeDrop)

  usePanelInset(isMobile || error ? 0 : displayWidth, glides)

  if (error) return error

  const floating = floatingPanelTabs(pageLayout, isMobile).length > 0

  const drops = isMobile || floating || heldPane !== null ? null : paneDrops
  const panelTracks = Array.from({ length: maxColumns }, (_, column) => columnWidths[column] ?? 0)
  const columns = isMobile ? "minmax(0,1fr)" : ["minmax(0,1fr)", ...panelTracks.map((width) => `${width}px`)].join(" ")

  return (
    <PagePaneContext.Provider value={page ?? null}>
      <AsideCoversPanesContext.Provider value={asideSheet !== null}>
        <PaneHost
          ref={containerRef}
          columns={columns}
          rows={panelGrid.rows || "minmax(0,1fr)"}
          glide={glides}
          reshapes={glides && shown.current.shape !== shape}
        >
          <PaneDropContext.Provider value={drops}>
            <PanelTabStack
              workspaceId={workspaceId}
              maxColumns={maxColumns + 1}
              maxRows={maxRows}
              stacked={isMobile}
              layout={pageLayout}
              display={display}
              grid={panelGrid}
              width={isMobile ? null : panelWidth}
              firstColumnWidth={Math.max(0, containerWidth - displayWidth)}
            />
            {isPanelOpen && !isMobile && (
              <PanelResizeHandle
                style={{ gridArea: "1 / 2 / -1 / 3" }}
                className="z-10 justify-self-start"
                isResizing={isResizing}
                panelWidth={panelWidth}
                minWidth={minWidth}
                maxWidth={maxWidth}
                onPointerDown={handleResizeStart}
                onPointerMove={handleResizeMove}
                onPointerEnd={handleResizeEnd}
                onKeyDown={handleResizeKeyDown}
                onReset={() => {
                  handleResizeReset()
                  panelGrid.setSizes(evenPanelColumns(panelGrid.sizes))
                }}
                inert={floating}
              />
            )}
          </PaneDropContext.Provider>
          {isMobile && !asideSheet && <PaneDrawer workspaceId={workspaceId} page={shownPage} />}
          {asideSheet && (
            <AsideMobileSheet
              workspaceId={workspaceId}
              asideId={asideSheet.asideId}
              hostStreamId={asideSheet.hostStreamId}
              originScope={asideSheet.originScope}
            />
          )}
        </PaneHost>
      </AsideCoversPanesContext.Provider>
    </PagePaneContext.Provider>
  )
}

function useAsidePane(aside: OpenAsideState | null, isSheet: boolean, panes: readonly string[]) {
  const { openPanel, closeTabs } = usePanel()
  const placed = useRef<string | null>(null)
  const dropping = useRef<readonly string[]>([])
  useEffect(() => {
    const stale = panes.filter((pane) => {
      const host = parseAsidePanel(pane)
      return host !== null && host !== aside?.hostStreamId
    })
    if (stale.length > 0 && stale.join() !== dropping.current.join()) closeTabs(stale)
    dropping.current = stale
    if (stale.length > 0) return
    if (aside === null) placed.current = null
    if (aside === null || isSheet || placed.current === aside.asideId) return
    placed.current = aside.asideId
    const pane = createAsidePanelId(aside.hostStreamId)
    if (!panes.includes(pane)) openPanel(pane, { beside: aside.hostStreamId })
  }, [aside, isSheet, panes, openPanel, closeTabs])
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)
