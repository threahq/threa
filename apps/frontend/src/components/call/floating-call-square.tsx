import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react"
import { GripHorizontal, Maximize2, Minimize2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useStreamName } from "@/hooks/use-stream-name"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { CallJoiningBody } from "./pre-join-gate"
import { CallTile } from "./call-tile"
import { CallControls } from "./call-controls"
import { CallTimer } from "./call-timer"
import { CameraButton, LeaveButton, MuteButton } from "./call-control-buttons"
import { CaptureErrorBanner } from "./call-capture-error"
import { IosLockNotice } from "./ios-lock-notice"
import { useCallCaptureError, useCallConnectedAt, useCallPhase, useCallRoster } from "./call-store-hooks"
import {
  anchorSurfaceAtPointer,
  clampSquareToViewport,
  CALL_SURFACE_PROTECTED_ATTR,
  type FloatingSurfaceGeometry,
  type Point,
  type Rect,
  type Size,
} from "./call-surface-geometry"
import { publishFloatingSurfaceGeometry } from "@/stores/floating-surface-geometry-store"
import type { DesktopSurface } from "@/stores/call-prefs-store"
import { DesktopCallSurfacePicker } from "./desktop-call-surface-picker"

const REDUCED_MOTION =
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

const SQUARE_WIDTH = 340
const MARGIN = 8
const NOMINAL_HEIGHT = 320
const MINIMIZED_SIZE = { width: 380, height: 50 }
const MINIMIZED_POINTER_ANCHOR = { x: MINIMIZED_SIZE.width - 24, y: MINIMIZED_SIZE.height / 2 }
const KEYBOARD_MOVE_STEP = 16

function defaultAnchor(): Point {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024
  const vh = typeof window !== "undefined" ? window.innerHeight : 768
  return clampSquareToViewport(
    { x: vw - SQUARE_WIDTH - MARGIN, y: vh - NOMINAL_HEIGHT - MARGIN },
    { width: SQUARE_WIDTH, height: NOMINAL_HEIGHT },
    { width: vw, height: vh },
    MARGIN
  )
}

function toRect(box: DOMRect): Rect {
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

function measureSurfaceGeometry(root: HTMLElement, fallbackRect: Rect): FloatingSurfaceGeometry {
  const box = root.getBoundingClientRect()
  const groups: Element[] = [...root.querySelectorAll(`[${CALL_SURFACE_PROTECTED_ATTR}]`)]
  if (root.hasAttribute(CALL_SURFACE_PROTECTED_ATTR)) groups.unshift(root)
  return {
    rect: box.width > 0 && box.height > 0 ? toRect(box) : fallbackRect,
    protectedRects: groups
      .map((group) => group.getBoundingClientRect())
      .filter((groupBox) => groupBox.width > 0 && groupBox.height > 0)
      .map(toRect),
  }
}

interface DragState {
  pointerId: number
  startX: number
  startY: number
  originX: number
  originY: number
}

function SquareHeader({
  title,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onSelectSurface,
  onMinimize,
  minimizeRef,
  canMinimize,
  dragging,
  surfacePickerTriggerRef,
}: {
  title: string
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void
  onSelectSurface: (surface: DesktopSurface) => void
  onMinimize: (e: ReactMouseEvent<HTMLButtonElement>) => void
  minimizeRef: RefObject<HTMLButtonElement | null>
  canMinimize: boolean
  dragging: boolean
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
}) {
  return (
    <div
      data-testid="floating-call-square-header"
      {...{ [CALL_SURFACE_PROTECTED_ATTR]: "" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      className={cn(
        "flex shrink-0 touch-none items-center gap-2 border-b px-3 py-2",
        dragging ? "cursor-grabbing" : "cursor-grab"
      )}
    >
      <GripHorizontal
        data-testid="expanded-call-drag-grip"
        className="h-4 w-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      <DesktopCallSurfacePicker value="floating" onValueChange={onSelectSurface} triggerRef={surfacePickerTriggerRef} />
      {canMinimize && (
        <button
          ref={minimizeRef}
          type="button"
          aria-label="Minimize call"
          onClick={onMinimize}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Minimize2 className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

function ConnectedBody({
  workspaceId,
  currentUserId,
  roster,
  captureError,
}: {
  workspaceId: string | null
  currentUserId: string | null
  roster: ReturnType<typeof useCallRoster>
  captureError: ReturnType<typeof useCallCaptureError>
}) {
  const joined = roster.filter((p) => p.participantStatus === "joined")
  return (
    <>
      {captureError && <CaptureErrorBanner error={captureError} className="mx-3 mt-2" />}
      <IosLockNotice className="mx-3 mt-2" />
      <div
        className={cn(
          "grid min-h-0 flex-1 gap-2 overflow-y-auto p-3",
          joined.length > 1 ? "grid-cols-2" : "grid-cols-1"
        )}
      >
        {joined.map((p) => (
          <CallTile
            key={p.userId}
            participant={p}
            workspaceId={workspaceId}
            isSelf={!!currentUserId && p.userId === currentUserId}
          />
        ))}
      </div>
      <div className="shrink-0 border-t p-2">
        <CallControls />
      </div>
    </>
  )
}

function MinimizedBar({
  surfaceRef,
  pos,
  connectedAt,
  dragging,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onMoveKeyDown,
  onRestore,
  restoreRef,
  onSelectSurface,
  surfacePickerTriggerRef,
}: {
  surfaceRef: (node: HTMLDivElement | null) => void
  pos: Point
  connectedAt: number | null
  dragging: boolean
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void
  onMoveKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => void
  onRestore: () => void
  restoreRef: RefObject<HTMLButtonElement | null>
  onSelectSurface: (surface: DesktopSurface) => void
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
}) {
  return (
    <div
      ref={surfaceRef}
      data-testid="floating-call-square"
      data-minimized="true"
      {...{ [CALL_SURFACE_PROTECTED_ATTR]: "" }}
      style={{ left: `${pos.x}px`, top: `${pos.y}px`, width: `${MINIMIZED_SIZE.width}px` }}
      className="pointer-events-auto fixed z-50 flex items-center gap-1 rounded-xl border bg-background p-1.5 shadow-xl"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-call-drag-handle
        data-testid="minimized-call-drag-handle"
        aria-label="Move minimized call with arrow keys"
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
        title="Drag or use arrow keys to move"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onMoveKeyDown}
        className={cn(
          "h-9 w-9 shrink-0 touch-none text-muted-foreground",
          dragging ? "cursor-grabbing" : "cursor-grab"
        )}
      >
        <GripHorizontal className="h-3.5 w-3.5 rotate-90" aria-hidden />
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-1" data-testid="minimized-call-content">
        <span
          className={cn("h-2 w-2 shrink-0 rounded-full bg-primary", !REDUCED_MOTION && "animate-pulse")}
          aria-hidden
        />
        <CallTimer connectedAt={connectedAt} className="mr-auto text-xs" />
        <div className="flex shrink-0 items-center gap-1" data-testid="minimized-call-controls">
          <MuteButton />
          <CameraButton />
          <LeaveButton />
        </div>
      </div>
      <DesktopCallSurfacePicker value="floating" onValueChange={onSelectSurface} triggerRef={surfacePickerTriggerRef} />
      <Button
        ref={restoreRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label="Restore call"
        onClick={onRestore}
        className="h-9 w-9 shrink-0"
      >
        <Maximize2 className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  )
}

export function FloatingCallSquare({
  workspaceId,
  streamId,
  onSelectSurface,
  surfacePickerTriggerRef,
}: {
  workspaceId: string | null
  streamId: string | null
  onSelectSurface: (surface: DesktopSurface) => void
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
}) {
  const phase = useCallPhase()
  const roster = useCallRoster()
  const connectedAt = useCallConnectedAt()
  const captureError = useCallCaptureError()
  const currentUserId = useWorkspaceUserId(workspaceId ?? "")
  const name = useStreamName(workspaceId ?? "", streamId ?? "", "generic")
  const title = name ?? "Call"

  const inCall = phase === "connected" || phase === "reconnecting"

  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const [surfaceNode, setSurfaceNode] = useState<HTMLDivElement | null>(null)
  const attachSurface = useCallback((node: HTMLDivElement | null) => {
    surfaceRef.current = node
    setSurfaceNode(node)
  }, [])
  const minimizeButtonRef = useRef<HTMLButtonElement>(null)
  const restoreButtonRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef<"minimize" | "restore" | null>(null)
  const drag = useRef<DragState | null>(null)
  const [pos, setPos] = useState<Point>(() => defaultAnchor())
  const [dragging, setDragging] = useState(false)
  const [minimized, setMinimized] = useState(false)

  const getSurfaceSize = useCallback((): Size => {
    const el = surfaceRef.current
    return {
      width: el?.offsetWidth || (minimized ? MINIMIZED_SIZE.width : SQUARE_WIDTH),
      height: el?.offsetHeight || (minimized ? MINIMIZED_SIZE.height : NOMINAL_HEIGHT),
    }
  }, [minimized])

  const reclamp = useCallback(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    setPos((prev) => {
      const next = clampSquareToViewport(prev, getSurfaceSize(), viewport, MARGIN)
      return next.x === prev.x && next.y === prev.y ? prev : next
    })
  }, [getSurfaceSize])

  useLayoutEffect(() => {
    reclamp()
  }, [reclamp])

  const posRef = useRef(pos)
  posRef.current = pos

  const publishGeometry = useCallback(() => {
    const root = surfaceRef.current
    if (!root) return
    const fallback = { x: posRef.current.x, y: posRef.current.y, ...getSurfaceSize() }
    publishFloatingSurfaceGeometry(measureSurfaceGeometry(root, fallback))
  }, [getSurfaceSize])

  useLayoutEffect(publishGeometry)

  useEffect(() => {
    if (!surfaceNode) return
    const mutations = new MutationObserver(publishGeometry)
    mutations.observe(surfaceNode, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] })
    const resizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            reclamp()
            publishGeometry()
          })
    resizes?.observe(surfaceNode)
    return () => {
      mutations.disconnect()
      resizes?.disconnect()
    }
  }, [surfaceNode, publishGeometry, reclamp])

  useLayoutEffect(() => () => publishFloatingSurfaceGeometry(null), [])

  useEffect(() => {
    const handleResize = () => {
      drag.current = null
      setDragging(false)
      reclamp()
    }
    window.addEventListener("resize", handleResize)
    return () => window.removeEventListener("resize", handleResize)
  }, [reclamp])

  useEffect(() => {
    if (!inCall) setMinimized(false)
  }, [inCall])

  useEffect(() => {
    if (pendingFocus.current === "restore" && minimized) restoreButtonRef.current?.focus()
    if (pendingFocus.current === "minimize" && !minimized) minimizeButtonRef.current?.focus()
    pendingFocus.current = null
  }, [minimized])

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!e.isPrimary) return
    const actionButton = (e.target as HTMLElement).closest("button")
    if (actionButton && !actionButton.hasAttribute("data-call-drag-handle")) return
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, originX: pos.x, originY: pos.y }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.pointerId) return
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const next = { x: d.originX + (e.clientX - d.startX), y: d.originY + (e.clientY - d.startY) }
    setPos(clampSquareToViewport(next, getSurfaceSize(), viewport, MARGIN))
  }

  const onPointerUp = () => {
    drag.current = null
    setDragging(false)
  }

  const moveMinimizedWithKeyboard = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    let delta: Point
    switch (e.key) {
      case "ArrowLeft":
        delta = { x: -KEYBOARD_MOVE_STEP, y: 0 }
        break
      case "ArrowRight":
        delta = { x: KEYBOARD_MOVE_STEP, y: 0 }
        break
      case "ArrowUp":
        delta = { x: 0, y: -KEYBOARD_MOVE_STEP }
        break
      case "ArrowDown":
        delta = { x: 0, y: KEYBOARD_MOVE_STEP }
        break
      default:
        return
    }
    e.preventDefault()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    setPos((prev) =>
      clampSquareToViewport({ x: prev.x + delta.x, y: prev.y + delta.y }, MINIMIZED_SIZE, viewport, MARGIN)
    )
  }

  const minimizeAtPointer = (e: ReactMouseEvent<HTMLButtonElement>) => {
    pendingFocus.current = "restore"
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    setPos((prev) =>
      e.detail > 0
        ? anchorSurfaceAtPointer(
            { x: e.clientX, y: e.clientY },
            MINIMIZED_SIZE,
            viewport,
            MINIMIZED_POINTER_ANCHOR,
            MARGIN
          )
        : clampSquareToViewport(prev, MINIMIZED_SIZE, viewport, MARGIN)
    )
    setMinimized(true)
  }

  const restoreFromMinimized = () => {
    pendingFocus.current = "minimize"
    setMinimized(false)
  }

  if (minimized) {
    return (
      <MinimizedBar
        surfaceRef={attachSurface}
        pos={pos}
        connectedAt={connectedAt}
        dragging={dragging}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onMoveKeyDown={moveMinimizedWithKeyboard}
        onRestore={restoreFromMinimized}
        restoreRef={restoreButtonRef}
        onSelectSurface={onSelectSurface}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
      />
    )
  }

  return (
    <div
      ref={attachSurface}
      data-testid="floating-call-square"
      data-minimized="false"
      style={{ left: `${pos.x}px`, top: `${pos.y}px`, width: `${SQUARE_WIDTH}px` }}
      className="pointer-events-auto fixed z-50 flex min-h-[260px] max-h-[70vh] flex-col overflow-hidden rounded-lg border bg-background shadow-xl"
    >
      <SquareHeader
        title={title}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onSelectSurface={onSelectSurface}
        onMinimize={minimizeAtPointer}
        minimizeRef={minimizeButtonRef}
        canMinimize={inCall}
        dragging={dragging}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
      />
      {inCall ? (
        <ConnectedBody
          workspaceId={workspaceId}
          currentUserId={currentUserId}
          roster={roster}
          captureError={captureError}
        />
      ) : (
        <CallJoiningBody />
      )}
    </div>
  )
}
