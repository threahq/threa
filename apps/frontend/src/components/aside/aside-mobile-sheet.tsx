import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import {
  matchPath,
  parsePath,
  useLocation,
  UNSAFE_NavigationContext,
  UNSAFE_RouteContext,
  type To,
} from "react-router-dom"
import { afterOverlayHistory, HistoryBackClose } from "@/components/ui/history-back-close"
import { PanelHost } from "@/components/layout/panel-host"
import { createAsidePanelId, PaneScope, usePanel } from "@/contexts"
import { cn } from "@/lib/utils"
import type { SplitDirection } from "@/lib/panel-tabs"
import {
  asidePaneOf,
  closeAside,
  setAsideSheetDetent,
  useAsideOpenDraft,
  useAsideSheetDetent,
} from "@/stores/aside-store"
import { AsidePane } from "./aside-pane"
import { AsideCoversPanesContext } from "./aside-presentation"
import {
  ASIDE_PEEK_FRACTION,
  ASIDE_DISMISS_HEIGHT,
  asideMobileHeight,
  nearestAsideDetent,
  steppedAsideDetent,
  type AsideDetent,
} from "./aside-mobile-snap"

interface AsideMobileSheetProps {
  workspaceId: string
  asideId: string
  hostStreamId: string
  originScope: string
}

const REDUCED_MOTION =
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true

const SETTLE_MS = 200

const NO_SPLITS: readonly SplitDirection[] = []

function hostHeight(sheet: HTMLElement | null): number {
  return sheet?.parentElement?.clientHeight || window.innerHeight
}

function isEditorTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.isContentEditable
}

export function AsideMobileSheet({ workspaceId, asideId, hostStreamId, originScope }: AsideMobileSheetProps) {
  const detent = useAsideSheetDetent()
  const sheetRef = useRef<HTMLDivElement>(null)
  const [takeFocus] = useState(() => isEditorTarget(document.activeElement))
  const [dragging, setDragging] = useState(false)
  const [settling, setSettling] = useState(0)
  useEffect(() => {
    if (!settling) return
    const timer = window.setTimeout(() => setSettling(0), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [settling])
  const onFocusCapture = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (isEditorTarget(event.target)) setAsideSheetDetent("full")
  }
  const drag = useRef<{
    startY: number
    startHeight: number
    height: number
    velocity: number
    lastY: number
    lastT: number
  } | null>(null)
  const openDraft = useAsideOpenDraft(asideId)
  useEffect(() => {
    if (openDraft) setAsideSheetDetent("full")
  }, [openDraft])
  const { layout, hasTabs, setCurrentPane } = usePanel()
  const held = asidePaneOf(layout, hostStreamId, hasTabs)
  const threadInSheet = held !== null
  const asidePanelId = createAsidePanelId(hostStreamId)
  const [ownsHistoryEntry] = useState(() => !threadInSheet)
  useEffect(() => {
    if (threadInSheet) setAsideSheetDetent("full")
  }, [threadInSheet])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const startHeight =
      sheetRef.current?.getBoundingClientRect().height ?? asideMobileHeight(detent, hostHeight(sheetRef.current))
    drag.current = {
      startY: event.clientY,
      startHeight,
      height: startHeight,
      velocity: 0,
      lastY: event.clientY,
      lastT: performance.now(),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current
    if (!state) return
    const now = performance.now()
    const next = Math.min(
      Math.max(state.startHeight - (event.clientY - state.startY), ASIDE_DISMISS_HEIGHT),
      hostHeight(sheetRef.current)
    )
    const dt = now - state.lastT
    if (dt > 0) state.velocity = -(event.clientY - state.lastY) / dt
    state.lastY = event.clientY
    state.lastT = now
    state.height = next
    if (sheetRef.current) sheetRef.current.style.height = `${next}px`
  }

  const onPointerCancel = () => {
    drag.current = null
    setDragging(false)
  }

  const onPointerUp = () => {
    const state = drag.current
    drag.current = null
    setDragging(false)
    if (!state) return
    const velocity = performance.now() - state.lastT > 120 ? 0 : state.velocity
    settle(nearestAsideDetent(state.height, velocity, hostHeight(sheetRef.current)))
  }

  const settle = (next: AsideDetent) => {
    if (next === "closed") return closeAside()
    setSettling((count) => count + 1)
    setAsideSheetDetent(next)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
    const direction = event.key === "ArrowUp" ? 1 : -1
    event.preventDefault()
    const next = steppedAsideDetent(detent, direction)
    if (next !== "closed") settle(next)
  }

  const restingHeight = detent === "full" ? "100%" : `${ASIDE_PEEK_FRACTION * 100}%`
  const height = dragging && drag.current ? `${drag.current.height}px` : restingHeight

  return (
    <>
      {ownsHistoryEntry && <HistoryBackClose open onClose={closeAside} />}
      <div
        ref={sheetRef}
        data-testid="aside-sheet"
        data-detent={detent}
        data-view={threadInSheet ? "panel" : "aside"}
        onFocusCapture={onFocusCapture}
        data-suppress-pull-refresh="true"
        className={cn(
          "absolute inset-x-0 bottom-0 z-30 flex flex-col overflow-hidden rounded-t-surface border-t-2 border-primary/70 bg-background shadow-lg",
          settling > 0 && !dragging && !REDUCED_MOTION && "transition-[height] duration-200 ease-out"
        )}
        style={{ height }}
      >
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize aside"
          aria-valuemin={1}
          aria-valuemax={2}
          aria-valuenow={detent === "full" ? 2 : 1}
          aria-valuetext={detent === "full" ? "Full screen" : "Peek"}
          tabIndex={0}
          data-testid="aside-sheet-handle"
          onKeyDown={onKeyDown}
          className="flex shrink-0 touch-none select-none items-center justify-center py-2"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        >
          <span aria-hidden className="h-1 w-9 rounded-full bg-muted-foreground/40" />
        </div>
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-aside-surface={threadInSheet ? undefined : true}
          onPointerDownCapture={() => {
            if (held !== null) setCurrentPane(held)
          }}
          onFocusCapture={() => {
            if (held !== null) setCurrentPane(held)
          }}
        >
          {held !== null ? (
            <AsideCoversPanesContext.Provider value={true}>
              <PaneScope panelId={held} section={{ ids: [held], active: held }} splits={NO_SPLITS}>
                <PanelHost workspaceId={workspaceId} />
              </PaneScope>
            </AsideCoversPanesContext.Provider>
          ) : (
            <LeaveForHost hostStreamId={hostStreamId}>
              <PaneScope
                panelId={asidePanelId}
                section={{ ids: [asidePanelId], active: asidePanelId }}
                splits={NO_SPLITS}
              >
                <AsidePane
                  workspaceId={workspaceId}
                  asideId={asideId}
                  hostStreamId={hostStreamId}
                  originScope={originScope}
                  autoFocus={takeFocus}
                />
              </PaneScope>
            </LeaveForHost>
          )}
        </div>
      </div>
    </>
  )
}

function LeaveForHost({ hostStreamId, children }: { hostStreamId: string; children: ReactNode }) {
  const navigation = useContext(UNSAFE_NavigationContext)
  const route = useContext(UNSAFE_RouteContext)
  const { openAtMessage } = usePanel()
  const openAtMessageRef = useRef(openAtMessage)
  openAtMessageRef.current = openAtMessage
  const location = useLocation()
  const locationRef = useRef(location)
  locationRef.current = location
  const value = useMemo(() => {
    const outer = navigation.navigator
    const go =
      (replace: boolean): typeof outer.push =>
      (to: To, state, options) => {
        const { pathname = "", search = "" } = typeof to === "string" ? parsePath(to) : to
        const messageId = new URLSearchParams(search).get("m")
        const toHost = messageId !== null || (search === "" && (!replace || locationRef.current.search === ""))
        if (!toHost || matchPath("/w/:workspaceId/s/:streamId", pathname)?.params.streamId !== hostStreamId) {
          return (replace ? outer.replace : outer.push)(to, state, options)
        }
        closeAside()
        if (messageId !== null) afterOverlayHistory(() => openAtMessageRef.current(hostStreamId, messageId, false))
      }
    return { ...navigation, navigator: { ...outer, push: go(false), replace: go(true) } }
  }, [navigation, hostStreamId])
  const offDataRoute = useMemo(() => ({ ...route, isDataRoute: false }), [route])
  return (
    <UNSAFE_RouteContext.Provider value={offDataRoute}>
      <UNSAFE_NavigationContext.Provider value={value}>{children}</UNSAFE_NavigationContext.Provider>
    </UNSAFE_RouteContext.Provider>
  )
}
