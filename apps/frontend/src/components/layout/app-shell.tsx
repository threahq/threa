import { type ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { RefreshCw } from "@/components/icons"
import {
  useSidebar,
  useCoordinatedLoading,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_COLLAPSE_THRESHOLD,
  sidebarWidthCap,
  clampSidebarWidth,
} from "@/contexts"
import { useResizeDrag, useVisualViewport, useSidebarSwipe, usePullToRefresh, useTouchCapable } from "@/hooks"
import { useInputMode } from "@/hooks/use-input-mode"
import { useSyncEngine } from "@/sync/sync-engine"
import { HistoryBackClose } from "@/components/ui/history-back-close"
import { TopbarLoadingIndicator } from "./topbar-loading-indicator"
import { ConnectionStatus } from "./connection-status"
import { useCommittedSidebarWidth } from "./use-committed-sidebar-width"
import { cn } from "@/lib/utils"

const pullModeConfig = {
  idle: { bg: "bg-muted/50", text: "text-muted-foreground", label: "Pull to refresh" },
  soft: { bg: "bg-muted/50", text: "text-muted-foreground", label: "Release to refresh" },
  hard: { bg: "bg-primary/15", text: "text-primary", label: "Release to reload" },
} as const

interface PullIndicatorProps {
  distance: number
  progress: number
  pulling: boolean
  refreshing: boolean
  mode: keyof typeof pullModeConfig
}

function PullIndicator({ distance, progress, pulling, refreshing, mode }: PullIndicatorProps) {
  if (distance <= 5) return null
  const config = pullModeConfig[mode]

  return (
    <>
      <div
        className={cn("flex items-center justify-center rounded-full", refreshing ? "bg-primary/10" : config.bg)}
        style={{
          width: `${28 + progress * 8}px`,
          height: `${28 + progress * 8}px`,
          transition: pulling ? "none" : "all 0.3s ease-out",
        }}
      >
        <RefreshCw
          className={cn("h-3.5 w-3.5", refreshing ? "text-primary animate-spin" : config.text)}
          style={
            refreshing
              ? undefined
              : {
                  opacity: 0.4 + progress * 0.6,
                  transform: `rotate(${progress * 270}deg) scale(${0.7 + progress * 0.3})`,
                }
          }
        />
      </div>
      <span
        className={cn("text-xs font-medium", config.text)}
        style={{
          opacity: 0.4 + progress * 0.6,
          transition: pulling ? "none" : "opacity 0.2s ease-out",
        }}
      >
        {config.label}
      </span>
    </>
  )
}

const ShellCoverContext = createContext<((covered: boolean) => void) | null>(null)

export function useShellCover(covered: boolean) {
  const setCovered = useContext(ShellCoverContext)
  useEffect(() => {
    if (!covered || !setCovered) return
    setCovered(true)
    return () => setCovered(false)
  }, [covered, setCovered])
}

interface AppShellProps {
  sidebar: ReactNode
  children: ReactNode
}

export function AppShell({ sidebar, children }: AppShellProps) {
  const {
    state,
    width,
    isMobile,
    isResizing,
    setHovering,
    collapse,
    dismissMenus,
    showPreview,
    startResizing,
    stopResizing,
    setWidth,
  } = useSidebar()
  const [covered, setCovered] = useState(false)
  const showLoadingIndicator = useCoordinatedLoading((loading) => loading.showLoadingIndicator)
  const touchCapable = useTouchCapable()
  const inputMode = useInputMode()

  const shellRef = useRef<HTMLDivElement>(null)
  const resizeHandleRef = useRef<HTMLDivElement>(null)
  useCommittedSidebarWidth(shellRef, width, state)
  const handleSidebarWidthChange = useCallback(
    (nextWidth: number) => {
      const willCollapse = nextWidth < SIDEBAR_COLLAPSE_THRESHOLD
      const clampedWidth = clampSidebarWidth(nextWidth)
      const shellWidth = willCollapse ? "0px" : `${clampedWidth}px`
      shellRef.current?.style.setProperty("--nav-sidebar-width", `${clampedWidth}px`)
      shellRef.current?.style.setProperty("--nav-sidebar-shell-width", shellWidth)
      if (state === "pinned") document.documentElement.style.setProperty("--app-content-left", shellWidth)

      resizeHandleRef.current?.setAttribute("aria-valuenow", String(clampedWidth))
      if (willCollapse) resizeHandleRef.current?.setAttribute("aria-valuetext", "Release to collapse")
      else resizeHandleRef.current?.removeAttribute("aria-valuetext")
    },
    [state]
  )
  const handleSidebarResizeEnd = useCallback(
    (finalWidth: number) => {
      resizeHandleRef.current?.removeAttribute("aria-valuetext")
      setWidth(finalWidth)
      stopResizing()
    },
    [setWidth, stopResizing]
  )
  const { handleResizeStart, handleResizeMove, handleResizeEnd } = useResizeDrag({
    width,
    onWidthChange: handleSidebarWidthChange,
    direction: "right",
    onResizeStart: startResizing,
    onResizeEnd: handleSidebarResizeEnd,
  })

  const isKeyboardOpen = useVisualViewport(isMobile)

  const syncEngine = useSyncEngine()

  const handleSoftRefresh = useCallback(async () => {
    await syncEngine.refreshAfterPull()
  }, [syncEngine])

  const {
    ref: pullRef,
    distance: pullDistance,
    progress: pullProgress,
    pulling,
    refreshing,
    mode: pullMode,
  } = usePullToRefresh({
    enabled: touchCapable && !isKeyboardOpen,
    onRefresh: handleSoftRefresh,
  })

  const isCollapsed = state === "collapsed"
  const isPreview = state === "preview"
  const isOpen = state === "pinned" || isPreview
  let wrapperWidth = "var(--nav-sidebar-shell-width)"
  if (isMobile || isCollapsed || isPreview) {
    wrapperWidth = "0px"
  }

  let sidebarWidth = "var(--nav-sidebar-shell-width)"
  if (isMobile) {
    sidebarWidth = "min(85vw, 320px)"
  } else if (isCollapsed) {
    sidebarWidth = "0px"
  }

  const { isSwiping, sidebarRef, backdropRef } = useSidebarSwipe({
    isOpen,
    isMobile,
    onOpen: showPreview,
    onClose: collapse,
    onCloseStart: dismissMenus,
  })

  const handleMouseEnter = useCallback(() => {
    if (inputMode !== "touch") {
      setHovering(true)
    }
  }, [setHovering, inputMode])

  const handleMouseLeave = useCallback(() => {
    setHovering(false)
  }, [setHovering])

  const handleBackdropClick = useCallback(() => {
    collapse()
  }, [collapse])

  useEffect(() => {
    let appContentLeft = "0px"
    if (!isMobile && state === "pinned") appContentLeft = `${width}px`
    document.documentElement.style.setProperty("--app-content-left", appContentLeft)
  }, [isMobile, state, width])

  let backdropVisibility: string | undefined
  if (!isSwiping) {
    backdropVisibility = isOpen ? "opacity-100" : "opacity-0 pointer-events-none"
  }

  let sidebarTransform: string | undefined
  if (!isSwiping) {
    sidebarTransform = isOpen ? "translate-x-0" : "-translate-x-full"
  }

  return (
    <div
      ref={shellRef}
      className="flex w-screen flex-col overflow-hidden"
      style={{ height: "var(--app-shell-height, var(--viewport-height, 100dvh))" }}
    >
      {isMobile && <HistoryBackClose open={isOpen} onClose={collapse} />}
      <div ref={pullRef} className="relative flex flex-1 flex-col overflow-hidden">
        <div
          className="absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-2 pointer-events-none"
          style={{ height: `${pullDistance}px` }}
        >
          <PullIndicator
            distance={pullDistance}
            progress={pullProgress}
            pulling={pulling}
            refreshing={refreshing}
            mode={pullMode}
          />
        </div>

        <div
          className="flex min-h-0 min-w-0 flex-1 overflow-clip"
          style={{
            transform: `translateY(${pullDistance}px)`,
            transition: pulling ? "none" : "transform 0.3s ease-out",
          }}
        >
          <div
            className="absolute inset-x-0 top-0 z-[60] pointer-events-none"
            style={{
              height: pullDistance > 0 ? `${Math.min(pullDistance * 0.5, 32)}px` : "0px",
              background: "linear-gradient(to bottom, hsl(var(--background)), transparent)",
              transition: pulling ? "none" : "height 0.3s ease-out",
            }}
          />

          <div className={cn("pointer-events-none absolute left-0 right-0 top-12", isMobile ? "z-[25]" : "z-[45]")}>
            <TopbarLoadingIndicator visible={showLoadingIndicator} />
          </div>

          {isMobile && (
            <div
              ref={backdropRef}
              className={cn(
                "fixed inset-0 z-[35] bg-black/50",
                !isSwiping && "transition-opacity duration-200",
                backdropVisibility
              )}
              onClick={!isSwiping ? handleBackdropClick : undefined}
              aria-hidden="true"
            />
          )}

          <div
            className={cn(
              "relative z-40 flex flex-shrink-0 flex-col",
              !isResizing && "transition-[width] duration-200 ease-out",
              isMobile && "w-0"
            )}
            style={{
              width: wrapperWidth,
            }}
            inert={covered}
          >
            {isCollapsed && !isMobile && (
              <div
                className="absolute left-full top-0 z-30 h-full w-[30px]"
                onMouseEnter={handleMouseEnter}
                aria-hidden="true"
              />
            )}

            {isPreview && !isMobile && (
              <div
                className="absolute top-0 z-50 h-full w-[30px]"
                style={{ left: "var(--nav-sidebar-shell-width)" }}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                aria-hidden="true"
              />
            )}

            <aside
              ref={isMobile ? sidebarRef : undefined}
              className={cn(
                "relative flex h-full flex-col bg-background overflow-hidden z-40",
                !isCollapsed && "border-r",
                (isPreview || isMobile) && "absolute left-0 top-0",
                (isPreview || isMobile) && "dark:bg-card",
                (isPreview || (isMobile && (isOpen || isSwiping))) &&
                  "shadow-[4px_0_24px_hsl(222_20%_10%/0.14)] dark:shadow-[8px_0_32px_hsl(0_0%_0%/0.6)]",
                isMobile && sidebarTransform,
                isMobile
                  ? !isSwiping && "transition-transform duration-200 ease-out"
                  : !isResizing && "transition-[width,box-shadow] duration-200 ease-out"
              )}
              style={{ width: sidebarWidth }}
              onMouseEnter={handleMouseEnter}
              onMouseLeave={handleMouseLeave}
              role="navigation"
              aria-label="Sidebar navigation"
            >
              <div
                className="h-full flex-1 flex flex-col overflow-hidden"
                style={{
                  width: isMobile ? "min(85vw, 320px)" : "var(--nav-sidebar-width)",
                  minWidth: isMobile ? undefined : "var(--nav-sidebar-width)",
                }}
              >
                {sidebar}
              </div>

              {(!isCollapsed || isResizing) && !isMobile && (
                <div
                  ref={resizeHandleRef}
                  className={cn(
                    "absolute right-0 top-0 h-full w-1 touch-pan-y cursor-col-resize",
                    "hover:bg-primary/20 active:bg-primary/30",
                    "transition-colors duration-150",
                    "focus-visible:bg-primary/30 focus-visible:outline-none",
                    isResizing && "bg-primary/30"
                  )}
                  onPointerDown={handleResizeStart}
                  onPointerMove={handleResizeMove}
                  onPointerUp={handleResizeEnd}
                  onPointerCancel={handleResizeEnd}
                  onLostPointerCapture={handleResizeEnd}
                  onKeyDown={(e) => {
                    const step = e.shiftKey ? 50 : 10
                    if (e.key === "ArrowLeft") {
                      e.preventDefault()
                      setWidth(width - step)
                    } else if (e.key === "ArrowRight") {
                      e.preventDefault()
                      setWidth(width + step)
                    }
                  }}
                  tabIndex={0}
                  role="separator"
                  aria-orientation="vertical"
                  aria-valuenow={width}
                  aria-valuemin={MIN_SIDEBAR_WIDTH}
                  aria-valuemax={sidebarWidthCap()}
                  aria-label="Resize sidebar"
                />
              )}
            </aside>
          </div>

          <main
            className="relative flex flex-1 flex-col overflow-hidden"
            style={{
              paddingRight: "var(--call-dock-inset-right, 0px)",
              ...(!isKeyboardOpen ? { paddingBottom: "env(safe-area-inset-bottom)" } : {}),
            }}
          >
            <ConnectionStatus />
            <ShellCoverContext.Provider value={setCovered}>{children}</ShellCoverContext.Provider>
          </main>
        </div>
      </div>
    </div>
  )
}
