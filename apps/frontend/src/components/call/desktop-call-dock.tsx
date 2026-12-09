import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react"
import { AlertTriangle, ChevronLeft, Minimize2, Pin } from "lucide-react"
import { getAvatarUrl } from "@threahq/types"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"
import { getInitials } from "@/lib/initials"
import { useStreamName } from "@/hooks/use-stream-name"
import { useInputMode } from "@/hooks/use-input-mode"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import {
  setCallSurfaceMode,
  type CallCaptureErrorInfo,
  type CallRosterParticipant,
  type CallSurfaceMode,
} from "@/stores/call-store"
import { useCallPrefs, setCallSideDockWidth, type DesktopSurface } from "@/stores/call-prefs-store"
import { CallTile } from "./call-tile"
import { CallControls } from "./call-controls"
import { CameraButton, LeaveButton, MuteButton } from "./call-control-buttons"
import { CallTimer } from "./call-timer"
import { CaptureErrorBanner } from "./call-capture-error"
import { IosLockNotice } from "./ios-lock-notice"
import { CallJoiningBody } from "./pre-join-gate"
import { DesktopCallSurfacePicker } from "./desktop-call-surface-picker"
import { useCallCaptureError, useCallConnectedAt, useCallRoster, useCallSurfaceMode } from "./call-store-hooks"

const REDUCED_MOTION =
  typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches

const RAIL_WIDTH = 56
const MIN_OPEN = 280
const MIN_CONTENT = 320
const FULLSCREEN_FRACTION = 0.75

function maxOpenWidth(ceil: number): number {
  return Math.max(MIN_OPEN, Math.min(FULLSCREEN_FRACTION * ceil, ceil - MIN_CONTENT))
}

function clampOpen(width: number, ceil: number): number {
  return Math.min(Math.max(width, MIN_OPEN), maxOpenWidth(ceil))
}

function defaultOpen(mode: CallSurfaceMode): number {
  return mode === "compact" ? 360 : 520
}

interface DockViewProps {
  workspaceId: string | null
  connectedAt: number | null
  currentUserId: string | null
  roster: CallRosterParticipant[]
  users: ReturnType<typeof useWorkspaceUsers>
  captureError: CallCaptureErrorInfo | null
  title: string
  peeking?: boolean
  onSelectSurface?: (surface: DesktopSurface) => void
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
}

function MinimizeButton() {
  return (
    <button
      type="button"
      aria-label="Minimize call"
      onClick={() => setCallSurfaceMode("min")}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Minimize2 className="h-4 w-4" />
    </button>
  )
}

function PinButton() {
  return (
    <button
      type="button"
      aria-label="Keep call open"
      title="Keep call open"
      onClick={() => setCallSurfaceMode("standard")}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Pin className="h-4 w-4" />
    </button>
  )
}

function DockHeaderBar({
  title,
  peeking,
  onSelectSurface,
  surfacePickerTriggerRef,
  canMinimize = true,
}: {
  title: string
  peeking?: boolean
  onSelectSurface?: (surface: DesktopSurface) => void
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
  canMinimize?: boolean
}) {
  let trailingAction = null
  if (peeking) trailingAction = <PinButton />
  else if (canMinimize) trailingAction = <MinimizeButton />

  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      {onSelectSurface && (
        <DesktopCallSurfacePicker
          value="sidebar"
          onValueChange={onSelectSurface}
          triggerRef={surfacePickerTriggerRef}
        />
      )}
      {trailingAction}
    </div>
  )
}

function RailAvatars({ roster, users, workspaceId }: Pick<DockViewProps, "roster" | "users" | "workspaceId">) {
  const joined = roster.filter((p) => p.participantStatus === "joined").slice(0, 4)
  return (
    <div className="flex flex-col items-center gap-1.5 overflow-hidden">
      {joined.map((p) => {
        const u = users.find((x) => x.id === p.userId)
        const url = u?.avatarUrl && workspaceId ? getAvatarUrl(workspaceId, u.avatarUrl, 64) : undefined
        return (
          <Avatar key={p.userId} className="h-8 w-8">
            {url && <AvatarImage src={url} alt={u?.name ?? "participant"} />}
            <AvatarFallback className="text-xs">{getInitials(u?.name ?? "?")}</AvatarFallback>
          </Avatar>
        )
      })}
    </div>
  )
}

function SideRailView({ roster, users, workspaceId, connectedAt, captureError }: DockViewProps) {
  return (
    <div className="flex h-full w-full flex-col items-center gap-2 border-l bg-background py-3">
      <button
        type="button"
        aria-label="Expand call"
        onClick={() => setCallSurfaceMode("compact")}
        className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" />
      </button>
      {captureError ? (
        <span
          className="flex h-5 w-5 items-center justify-center text-destructive"
          role="alert"
          data-testid="call-capture-error"
          aria-label="Microphone or camera problem — expand the call to see details"
        >
          <AlertTriangle className="h-4 w-4" aria-hidden />
        </span>
      ) : (
        <span
          className={cn("h-2 w-2 shrink-0 rounded-full bg-primary", !REDUCED_MOTION && "animate-pulse")}
          aria-hidden
        />
      )}
      <RailAvatars roster={roster} users={users} workspaceId={workspaceId} />
      <div className="mt-auto flex flex-col items-center gap-1">
        <MuteButton />
        <CameraButton />
        <LeaveButton />
      </div>
      <CallTimer connectedAt={connectedAt} className="text-xs" />
    </div>
  )
}

function SideTilesView({
  workspaceId,
  currentUserId,
  roster,
  captureError,
  title,
  peeking,
  onSelectSurface,
  surfacePickerTriggerRef,
}: DockViewProps) {
  const joined = roster.filter((p) => p.participantStatus === "joined")
  return (
    <div className="flex h-full w-full flex-col border-l bg-background">
      <DockHeaderBar
        title={title}
        peeking={peeking}
        onSelectSurface={onSelectSurface}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
      />
      {captureError && <CaptureErrorBanner error={captureError} className="mx-3 mt-2" />}
      <IosLockNotice className="mx-3 mt-2" />
      <div className={cn("grid flex-1 gap-2 overflow-y-auto p-3", joined.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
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
    </div>
  )
}

function SideJoiningView({
  title,
  onSelectSurface,
  surfacePickerTriggerRef,
}: Pick<DockViewProps, "title" | "onSelectSurface" | "surfacePickerTriggerRef">) {
  return (
    <div className="flex h-full w-full flex-col border-l bg-background">
      <DockHeaderBar
        title={title}
        onSelectSurface={onSelectSurface}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
        canMinimize={false}
      />
      <CallJoiningBody />
    </div>
  )
}

function DockBody({ mode, view }: { mode: CallSurfaceMode; view: DockViewProps }) {
  if (mode === "min") return <SideRailView {...view} />
  return <SideTilesView {...view} />
}

function DockResizeHandle({
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: {
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => void
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize call"
      data-testid="call-dock-handle"
      className="absolute inset-y-0 left-0 z-10 flex w-2 cursor-col-resize touch-none items-center justify-center"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <span className="h-10 w-1 rounded-full bg-muted-foreground/40" aria-hidden />
    </div>
  )
}

interface DragState {
  start: number
  startSize: number
  size: number
  full: number
}

export function DesktopCallDock({
  workspaceId,
  streamId,
  onSelectSurface,
  onDragToFullscreen,
  joining = false,
  joiningMode = "compact",
  surfacePickerTriggerRef,
}: {
  workspaceId: string | null
  streamId: string | null
  onSelectSurface?: (surface: DesktopSurface) => void
  onDragToFullscreen?: () => void
  surfacePickerTriggerRef?: RefObject<HTMLButtonElement | null>
  joining?: boolean
  joiningMode?: Extract<CallSurfaceMode, "compact" | "standard">
}) {
  const surfaceMode = useCallSurfaceMode()
  const sidebarSurfaceMode = surfaceMode === "full" ? "standard" : surfaceMode
  const displaySurfaceMode = joining ? joiningMode : sidebarSurfaceMode
  useLayoutEffect(() => {
    if (surfaceMode === "full") setCallSurfaceMode("standard")
  }, [surfaceMode])
  const { sideDockWidth } = useCallPrefs()
  const inputMode = useInputMode()
  const roster = useCallRoster()
  const connectedAt = useCallConnectedAt()
  const captureError = useCallCaptureError()
  const currentUserId = useWorkspaceUserId(workspaceId ?? "")
  const users = useWorkspaceUsers(workspaceId ?? undefined)
  const name = useStreamName(workspaceId ?? "", streamId ?? "", "generic")
  const title = name ?? "Call"

  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dragSize, setDragSize] = useState<number | null>(null)
  const [hovering, setHovering] = useState(false)
  useEffect(() => {
    if (sidebarSurfaceMode !== "min") setHovering(false)
  }, [sidebarSurfaceMode])
  const [contentW, setContentW] = useState<number>(Infinity)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const measure = () => setContentW(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const ceilW = contentW || Infinity

  const openWidth = clampOpen(sideDockWidth ?? defaultOpen(displaySurfaceMode), ceilW)

  const insetRight = displaySurfaceMode === "min" ? RAIL_WIDTH : openWidth
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--call-dock-inset-right", `${insetRight}px`)
  }, [insetRight])
  useEffect(
    () => () => {
      document.documentElement.style.setProperty("--call-dock-inset-right", "0px")
    },
    []
  )

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current?.getBoundingClientRect()
    const root = rootRef.current?.getBoundingClientRect()
    const full = root?.width ?? ceilW
    const startSize = panel?.width ?? openWidth
    drag.current = { start: e.clientX, startSize, size: startSize, full }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragSize(startSize)
    setDragging(true)
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const grow = d.start - e.clientX
    const next = Math.min(Math.max(d.startSize + grow, MIN_OPEN), d.full)
    d.size = next
    setDragSize(next)
  }

  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    setDragging(false)
    setDragSize(null)
    if (!d) return
    if (FULLSCREEN_FRACTION * d.full > MIN_OPEN && d.size > FULLSCREEN_FRACTION * d.full) {
      if (onDragToFullscreen) onDragToFullscreen()
      else onSelectSurface?.("fullscreen")
      return
    }
    setCallSideDockWidth(clampOpen(d.size, d.full))
    if (sidebarSurfaceMode === "min") setCallSurfaceMode("standard")
  }

  const peeking = !joining && sidebarSurfaceMode === "min" && hovering
  let cappedDragMode: CallSurfaceMode | null = null
  if (dragging) cappedDragMode = displaySurfaceMode === "compact" ? "compact" : "standard"
  let contentMode: CallSurfaceMode
  if (cappedDragMode) contentMode = cappedDragMode
  else if (peeking) contentMode = "standard"
  else contentMode = displaySurfaceMode

  const dragCeil = drag.current?.full ?? ceilW
  const showFullscreenCue =
    !joining &&
    dragging &&
    dragSize != null &&
    FULLSCREEN_FRACTION * dragCeil > MIN_OPEN &&
    dragSize > FULLSCREEN_FRACTION * dragCeil

  let panelWidth: number
  if (dragging && dragSize != null) panelWidth = dragSize
  else if (displaySurfaceMode === "min") panelWidth = hovering ? openWidth : RAIL_WIDTH
  else panelWidth = openWidth

  const positionClass = "inset-y-0 right-0"
  const sizeStyle: CSSProperties = { width: `${panelWidth}px` }

  const view: DockViewProps = {
    workspaceId,
    connectedAt,
    currentUserId,
    roster,
    users,
    captureError,
    title,
    peeking,
    onSelectSurface,
    surfacePickerTriggerRef,
  }

  return (
    <div
      ref={rootRef}
      className="pointer-events-none fixed inset-y-0 right-0 z-40"
      style={{ left: "var(--app-content-left, 0px)" }}
    >
      <div
        ref={panelRef}
        data-testid="desktop-call-dock"
        data-mode={contentMode}
        data-position="side"
        data-phase={joining ? "joining" : "connected"}
        data-hovering={hovering ? "true" : "false"}
        onMouseEnter={() => {
          if (inputMode !== "touch" && sidebarSurfaceMode === "min") setHovering(true)
        }}
        onMouseLeave={() => setHovering(false)}
        className={cn(
          "pointer-events-auto absolute overflow-hidden shadow-xl",
          positionClass,
          !dragging && !REDUCED_MOTION && "transition-[width] duration-200 ease-out"
        )}
        style={sizeStyle}
      >
        {joining ? (
          <SideJoiningView
            title={title}
            onSelectSurface={onSelectSurface}
            surfacePickerTriggerRef={surfacePickerTriggerRef}
          />
        ) : (
          <DockBody mode={contentMode} view={view} />
        )}
        {showFullscreenCue && (
          <div
            data-testid="call-dock-fullscreen-cue"
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-primary bg-primary/10"
          >
            <span className="rounded-md bg-background/80 px-3 py-1.5 text-sm font-medium">
              Release to go fullscreen
            </span>
          </div>
        )}
        {!joining && (
          <DockResizeHandle onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} />
        )}
      </div>
    </div>
  )
}
