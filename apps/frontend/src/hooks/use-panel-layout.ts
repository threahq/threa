import { useState, useRef, useCallback, type RefObject } from "react"
import { useResizeDrag } from "./use-resize-drag"
import { useElementWidth } from "./use-element-width"
import { BESIDE_SPLIT_RATIO } from "@/lib/panel-grid"

const DEFAULT_PANEL_WIDTH = 480
export const MIN_PANEL_WIDTH = 300
const MAX_PANEL_RATIO = 0.7
export const MIN_MAIN_WIDTH = 400

function panelMaxWidth(containerWidth: number): number {
  if (containerWidth <= 0) return 0
  const ratioCap = Math.round(containerWidth * MAX_PANEL_RATIO)
  const mainFloorCap = containerWidth - MIN_MAIN_WIDTH
  return Math.max(MIN_PANEL_WIDTH, Math.min(ratioCap, mainFloorCap))
}

interface PanelLayoutOptions {
  containerRef?: RefObject<HTMLDivElement | null>
  columns?: number
}

const scaleOf = (columns: number) => 1 + (columns - 1) / BESIDE_SPLIT_RATIO

export function usePanelLayout(isPanelOpen: boolean, options: PanelLayoutOptions = {}) {
  const [panelWidth, setPanelWidth] = useState(DEFAULT_PANEL_WIDTH)
  const [wasOpen, setWasOpen] = useState(isPanelOpen)
  if (wasOpen !== isPanelOpen) {
    setWasOpen(isPanelOpen)
    if (isPanelOpen) setPanelWidth(DEFAULT_PANEL_WIDTH)
  }
  const ownContainerRef = useRef<HTMLDivElement>(null)
  const containerRef = options.containerRef ?? ownContainerRef

  const containerWidth = useElementWidth(containerRef)
  const maxWidth = panelMaxWidth(containerWidth)
  const requestedColumns = Math.max(1, options.columns ?? 1)
  const maxColumns =
    containerWidth > 0 ? Math.max(1, Math.floor((containerWidth - MIN_MAIN_WIDTH) / MIN_PANEL_WIDTH)) : requestedColumns
  const columns = Math.min(requestedColumns, maxColumns)
  const scale = scaleOf(columns)
  const minWidth = Math.min(MIN_PANEL_WIDTH * columns, Math.max(MIN_PANEL_WIDTH, maxWidth))
  const effectiveWidth =
    containerWidth > 0 ? Math.max(minWidth, Math.min(maxWidth, Math.round(panelWidth * scale))) : panelWidth * scale

  const handleWidthChange = useCallback(
    (newWidth: number) => {
      if (containerWidth <= 0) return
      setPanelWidth(Math.max(minWidth, Math.min(maxWidth, newWidth)) / scale)
    },
    [containerWidth, minWidth, maxWidth, scale]
  )

  const { isResizing, handleResizeStart, handleResizeMove, handleResizeEnd } = useResizeDrag({
    width: effectiveWidth,
    onWidthChange: handleWidthChange,
    direction: "left",
  })

  const handleResizeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = e.shiftKey ? 50 : 10
      if (e.key === "ArrowLeft") {
        e.preventDefault()
        handleWidthChange(effectiveWidth + step)
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        handleWidthChange(effectiveWidth - step)
      }
    },
    [effectiveWidth, handleWidthChange]
  )

  const handleResizeReset = useCallback(
    () => handleWidthChange((containerWidth * columns) / (columns + 1)),
    [handleWidthChange, containerWidth, columns]
  )

  const sizePanel = useCallback((width: number, columns: number) => setPanelWidth(width / scaleOf(columns)), [])

  return {
    containerRef,
    panelWidth: effectiveWidth,
    maxWidth,
    minWidth,
    maxColumns,
    displayWidth: isPanelOpen ? effectiveWidth : 0,
    isResizing,
    handleResizeStart,
    handleResizeMove,
    handleResizeEnd,
    handleResizeKeyDown,
    handleResizeReset,
    sizePanel,
  }
}
