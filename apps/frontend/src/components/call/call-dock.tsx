import { useCallback, useLayoutEffect, useRef } from "react"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"
import { isIosWebKit } from "@/lib/platform"
import { getCallState, setCallSurfaceMode, setDesktopSurfaceOverride } from "@/stores/call-store"
import {
  resolveDesktopSurface,
  setLastDesktopSurface,
  useCallPrefs,
  type DesktopSurface,
} from "@/stores/call-prefs-store"
import { useCallLaunch } from "./call-launch-context"
import {
  useCallActiveElsewhere,
  useCallPhase,
  useCallStreamId,
  useCallWorkspaceId,
  useDesktopSurfaceOverride,
  useDisplacedCall,
} from "./call-store-hooks"

export const DOCK_BOTTOM =
  "bottom-[calc(var(--composer-height,5rem)_+_1rem)] sm:bottom-[max(1rem,env(safe-area-inset-bottom))]"

export const RING_ABOVE_DOCK_BOTTOM =
  "bottom-[calc(var(--composer-height,5rem)_+_5.5rem)] sm:bottom-[calc(max(1rem,env(safe-area-inset-bottom))_+_4.5rem)]"
import { MobileCallDrawer } from "./mobile-call-drawer"
import { MobileCallJoining } from "./call-island"
import { DesktopCallDock } from "./desktop-call-dock"
import { FloatingCallSquare } from "./floating-call-square"
import { DesktopCallFullscreen } from "./desktop-call-fullscreen"
import { ActiveElsewhereChip } from "./active-elsewhere-chip"
import { CallMovedChip } from "./call-moved-chip"
import { useCallMediaSessionTitle } from "./use-call-media-session-title"

export function CallDock() {
  const phase = useCallPhase()
  const { state: launch } = useCallLaunch()
  const activeElsewhere = useCallActiveElsewhere()
  const displaced = useDisplacedCall()
  const storeStreamId = useCallStreamId()
  const workspaceId = useCallWorkspaceId()
  const isMobile = useIsMobile()
  const { desktopCallSurface, lastDesktopSurface } = useCallPrefs()
  const override = useDesktopSurfaceOverride()

  const launching = launch.status !== "idle"
  const inCall = phase === "connected" || phase === "reconnecting"
  const joining = phase === "joining"
  const joiningModeRef = useRef<"compact" | "standard">("compact")
  if (launch.status !== "idle") joiningModeRef.current = launch.request.cameraOn ? "standard" : "compact"

  const surface = resolveDesktopSurface(desktopCallSurface, lastDesktopSurface, override)
  const surfacePickerTriggerRef = useRef<HTMLButtonElement>(null)
  const focusSurfacePicker = useRef(false)

  const setSurface = useCallback((next: DesktopSurface) => {
    setDesktopSurfaceOverride(next)
    setLastDesktopSurface(next)
  }, [])
  const selectSurface = useCallback(
    (next: DesktopSurface) => {
      if (next === surface) return
      focusSurfacePicker.current = true
      if (next === "sidebar" && getCallState().surfaceMode === "min") setCallSurfaceMode("standard")
      setSurface(next)
    },
    [setSurface, surface]
  )
  useLayoutEffect(() => {
    if (!focusSurfacePicker.current) return
    focusSurfacePicker.current = false
    surfacePickerTriggerRef.current?.focus()
  }, [surface])

  useLayoutEffect(() => {
    if (inCall && getCallState().surfaceMode === "min") {
      const open = getCallState().local.cameraOn || isIosWebKit()
      setCallSurfaceMode(open ? "standard" : "compact")
    }
  }, [inCall])

  const streamIdForLabel = storeStreamId ?? (launch.status !== "idle" ? launch.request.streamId : null)
  const workspaceIdForLabel = workspaceId ?? (launch.status !== "idle" ? launch.request.workspaceId : null)
  useCallMediaSessionTitle(workspaceIdForLabel, streamIdForLabel)

  if (!launching && !inCall && !joining) {
    joiningModeRef.current = "compact"
    if (displaced) {
      return (
        <div className={cn("fixed right-4 z-50", DOCK_BOTTOM)}>
          <CallMovedChip />
        </div>
      )
    }
    if (activeElsewhere) {
      return (
        <div className={cn("fixed right-4 z-50", DOCK_BOTTOM)}>
          <ActiveElsewhereChip />
        </div>
      )
    }
    return null
  }

  if (isMobile) {
    if (inCall) return <MobileCallDrawer workspaceId={workspaceId} streamId={streamIdForLabel} />
    return <MobileCallJoining />
  }

  if (surface === "floating") {
    return (
      <FloatingCallSquare
        workspaceId={workspaceId}
        streamId={streamIdForLabel}
        onSelectSurface={selectSurface}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
      />
    )
  }

  if (surface === "fullscreen") {
    return (
      <DesktopCallFullscreen
        workspaceId={workspaceId}
        streamId={streamIdForLabel}
        joining={!inCall}
        onSelectSurface={selectSurface}
        surfacePickerTriggerRef={surfacePickerTriggerRef}
      />
    )
  }

  return (
    <DesktopCallDock
      workspaceId={workspaceId}
      streamId={streamIdForLabel}
      onSelectSurface={selectSurface}
      onDragToFullscreen={() => setSurface("fullscreen")}
      surfacePickerTriggerRef={surfacePickerTriggerRef}
      joining={!inCall}
      joiningMode={joiningModeRef.current}
    />
  )
}
