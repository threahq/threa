import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { useMatch, useSearchParams } from "react-router-dom"
import { toast } from "sonner"
import { Phone, PhoneOff, BellOff, Video } from "@/components/icons"
import { PrefNotificationLevels, resolveNotificationPause } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { api } from "@/api/client"
import { cn } from "@/lib/utils"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { useIsMobile } from "@/hooks/use-mobile"
import { useCallSurfaceMode, useDesktopSurfaceOverride } from "./call-store-hooks"
import { useWorkspaceUserPreferences } from "@/stores/workspace-store"
import { useIncomingCalls, settleIncomingCall, type IncomingCall } from "@/stores/incoming-call-store"
import { installRingAudioWarmup, startRing, stopRing } from "@/calls/ring-tone"
import { useCallLaunch } from "./call-launch-context"
import { DOCK_BOTTOM, RING_ABOVE_DOCK_BOTTOM } from "./call-dock"
import { placementOverlapsProtected, resolveAvoidanceOffset, type Point } from "./call-surface-geometry"
import { useFloatingSurfaceGeometry } from "@/stores/floating-surface-geometry-store"
import { resolveDesktopSurface, useCallPrefs } from "@/stores/call-prefs-store"

interface RingPlacement {
  offset: Point
  yieldStacking: boolean
}

const NO_PLACEMENT: RingPlacement = { offset: { x: 0, y: 0 }, yieldStacking: false }

function useRingPlacement(containerRef: { current: HTMLElement | null }): RingPlacement {
  const obstacle = useFloatingSurfaceGeometry()
  const appliedRef = useRef<RingPlacement>(NO_PLACEMENT)
  const [placement, setPlacement] = useState<RingPlacement>(NO_PLACEMENT)

  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const applied = appliedRef.current
    const box = el.getBoundingClientRect()
    const anchored = {
      x: box.left - applied.offset.x,
      y: box.top - applied.offset.y,
      width: box.width,
      height: box.height,
    }
    const raw = resolveAvoidanceOffset(anchored, obstacle, {
      width: window.innerWidth,
      height: window.innerHeight,
    })
    const offset = { x: Math.round(raw.x), y: Math.round(raw.y) }
    const yieldStacking = placementOverlapsProtected(anchored, offset, obstacle)
    if (offset.x === applied.offset.x && offset.y === applied.offset.y && yieldStacking === applied.yieldStacking) {
      return
    }
    const next = { offset, yieldStacking }
    appliedRef.current = next
    setPlacement(next)
  }, [containerRef, obstacle])

  useLayoutEffect(measure)

  useEffect(() => {
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [measure])

  return placement
}

function fireLocalRingNotification(call: IncomingCall): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return
  void navigator.serviceWorker.ready
    .then((registration) =>
      registration.showNotification(call.inviterName ? `${call.inviterName} is calling…` : "Incoming call…", {
        body: call.mode === "video" ? "Video call" : "Voice call",
        icon: "/threa-logo-192.png",
        badge: "/threa-logo-192.png",
        tag: `call-${call.attemptId}`,
        data: { kind: "call_ring", callId: call.callId, workspaceId: call.workspaceId, streamId: call.streamId },
      } as NotificationOptions)
    )
    .catch(() => {})
}

export function IncomingCallOverlay({ workspaceId }: { workspaceId: string }) {
  const calls = useIncomingCalls()
  const { launch, callActive } = useCallLaunch()
  const surfaceMode = useCallSurfaceMode()
  const desktopSurfaceOverride = useDesktopSurfaceOverride()
  const { desktopCallSurface, lastDesktopSurface } = useCallPrefs()
  const desktopSurface = resolveDesktopSurface(desktopCallSurface, lastDesktopSurface, desktopSurfaceOverride)
  const isMobile = useIsMobile()
  const [searchParams, setSearchParams] = useSearchParams()
  const notifiedRef = useRef<Set<string>>(new Set())
  const containerRef = useRef<HTMLDivElement>(null)
  const { offset: avoidanceOffset, yieldStacking } = useRingPlacement(containerRef)
  const [mutedAttempts, setMutedAttempts] = useState<Set<string>>(() => new Set())

  const prefs = useWorkspaceUserPreferences(workspaceId)
  const currentUser = useCurrentWorkspaceUser(workspaceId)
  const notificationsSuppressed =
    prefs?.notificationLevel === PrefNotificationLevels.NONE ||
    (currentUser ? resolveNotificationPause(currentUser, new Date()) !== null : false)

  useEffect(() => installRingAudioWarmup(), [])

  const hasAudibleRing = calls.some((c) => !mutedAttempts.has(c.attemptId))
  useEffect(() => {
    if (!hasAudibleRing || callActive || notificationsSuppressed) {
      stopRing()
      return
    }
    const audible = startRing()
    if (!audible) {
      for (const call of calls) {
        if (mutedAttempts.has(call.attemptId) || notifiedRef.current.has(call.attemptId)) continue
        notifiedRef.current.add(call.attemptId)
        fireLocalRingNotification(call)
      }
    }
    return () => stopRing()
  }, [hasAudibleRing, callActive, notificationsSuppressed, calls, mutedAttempts])

  useEffect(() => {
    const live = new Set(calls.map((c) => c.attemptId))
    for (const id of notifiedRef.current) {
      if (!live.has(id)) notifiedRef.current.delete(id)
    }
    setMutedAttempts((prev) => {
      let changed = false
      const next = new Set<string>()
      for (const id of prev) {
        if (live.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [calls])

  const accept = useCallback(
    (call: IncomingCall) => {
      launch({
        workspaceId: call.workspaceId,
        streamId: call.streamId,
        mode: call.mode,
        expectedCallId: call.callId,
      })
      settleIncomingCall(call.attemptId)
    },
    [launch]
  )

  const decline = useCallback((call: IncomingCall) => {
    settleIncomingCall(call.attemptId)
    void api.post(`/api/workspaces/${call.workspaceId}/calls/invitations/${call.attemptId}/decline`, {}).catch(() => {})
  }, [])

  const muteRing = useCallback((attemptId: string) => {
    setMutedAttempts((prev) => {
      if (prev.has(attemptId)) return prev
      const next = new Set(prev)
      next.add(attemptId)
      return next
    })
  }, [])

  const callParam = searchParams.get("call")
  const streamMatch = useMatch("/w/:workspaceId/s/:streamId")
  const streamIdFromUrl = streamMatch?.params.streamId ?? null
  useEffect(() => {
    if (!callParam) return
    const ring = calls.find((c) => c.callId === callParam)
    if (ring) accept(ring)
    else if (streamIdFromUrl) {
      launch({ workspaceId, streamId: streamIdFromUrl, mode: "audio_only", expectedCallId: callParam })
    } else toast.info("Couldn't open this call")
    const next = new URLSearchParams(searchParams)
    next.delete("call")
    setSearchParams(next, { replace: true })
  }, [callParam, calls, accept, launch, workspaceId, streamIdFromUrl, searchParams, setSearchParams])

  if (calls.length === 0) return null

  const liftAboveDock = callActive && (isMobile ? surfaceMode === "full" : desktopSurface === "fullscreen")

  return (
    <div
      ref={containerRef}
      data-testid="incoming-call-overlay"
      className={cn(
        "pointer-events-none fixed flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2",
        yieldStacking ? "z-[49]" : "z-50",
        liftAboveDock ? RING_ABOVE_DOCK_BOTTOM : DOCK_BOTTOM
      )}
      style={{
        right: "calc(1rem + var(--call-dock-inset-right, 0px))",
        transform:
          avoidanceOffset.x || avoidanceOffset.y
            ? `translate(${avoidanceOffset.x}px, ${avoidanceOffset.y}px)`
            : undefined,
      }}
    >
      {calls.map((call) => (
        <div
          key={call.attemptId}
          role="alert"
          className="pointer-events-auto flex items-center gap-3 rounded-surface border bg-popover p-3 text-popover-foreground shadow-lg"
        >
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            {call.mode === "video" ? <Video className="size-4" /> : <Phone className="size-4" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{call.inviterName ?? "Someone"} is calling…</p>
            <p className="text-xs text-muted-foreground">{call.mode === "video" ? "Video call" : "Voice call"}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1" inert={yieldStacking}>
            <Button size="icon-lg" variant="ghost" aria-label="Silence ring" onClick={() => muteRing(call.attemptId)}>
              <BellOff className="size-4" />
            </Button>
            <Button size="icon-lg" variant="destructive" aria-label="Decline call" onClick={() => decline(call)}>
              <PhoneOff className="size-4" />
            </Button>
            <Button size="icon-lg" aria-label="Accept call" onClick={() => accept(call)}>
              <Phone className="size-4" />
            </Button>
          </div>
        </div>
      ))}
    </div>
  )
}
