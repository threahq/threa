import { Link } from "react-router-dom"
import { LoaderCircle, MessageSquare, Mic, MicOff, PhoneOff, SwitchCamera, Video, VideoOff } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { createDraftPanelId } from "@/contexts"
import { cn } from "@/lib/utils"
import { readablePanelParam } from "@/lib/panel-tabs"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAsyncAction } from "@/hooks/use-async-action"
import { useAnchoredThreadId } from "@/hooks/use-anchored-thread"
import { useCallManager } from "./call-manager-context"
import {
  useCallCameraOn,
  useCallChatAnchor,
  useCallDevices,
  useCallMode,
  useCallMuted,
  useCallStreamId,
  useCallWorkspaceId,
} from "./call-store-hooks"
import { getCallState, setCallSurfaceMode } from "@/stores/call-store"

export function MuteButton({ className }: { className?: string }) {
  const manager = useCallManager()
  const muted = useCallMuted()
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-9 w-9", muted && "text-destructive", className)}
      aria-label={muted ? "Unmute" : "Mute"}
      aria-pressed={muted}
      onClick={() => manager.setMuted(!muted)}
    >
      {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
    </Button>
  )
}

export function CameraButton({ className }: { className?: string }) {
  const manager = useCallManager()
  const cameraOn = useCallCameraOn()
  const mode = useCallMode()
  const { pending, run } = useAsyncAction(() => manager.setCameraOn(!cameraOn), {
    errorMessage: "Couldn't switch the camera",
  })
  if (mode === "audio_only") return null
  let icon = <VideoOff className="h-4 w-4" />
  let label = "Turn camera on"
  if (pending) {
    icon = <LoaderCircle className="h-4 w-4 animate-spin" />
    label = "Switching camera…"
  } else if (cameraOn) {
    icon = <Video className="h-4 w-4" />
    label = "Turn camera off"
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-9 w-9", className)}
      aria-label={label}
      aria-pressed={cameraOn}
      aria-busy={pending}
      disabled={pending}
      onClick={run}
    >
      {icon}
    </Button>
  )
}

export function FlipButton({ className }: { className?: string }) {
  const manager = useCallManager()
  const mode = useCallMode()
  const devices = useCallDevices()
  const isMobile = useIsMobile()
  const { pending, run } = useAsyncAction(() => manager.flipCamera(), { errorMessage: "Couldn't flip the camera" })
  if (mode === "audio_only" || !isMobile || devices.cameras.length <= 1) return null
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("h-9 w-9", className)}
      aria-label={pending ? "Flipping camera…" : "Flip camera"}
      aria-busy={pending}
      disabled={pending}
      onClick={run}
    >
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <SwitchCamera className="h-4 w-4" />}
    </Button>
  )
}

export function ChatButton({ className }: { className?: string }) {
  const workspaceId = useCallWorkspaceId()
  const streamId = useCallStreamId()
  const chatAnchorId = useCallChatAnchor()
  const isMobile = useIsMobile()
  const threadId = useAnchoredThreadId(workspaceId ?? undefined, streamId, chatAnchorId)
  if (!workspaceId || !streamId || !chatAnchorId) return null
  const panel = threadId ?? createDraftPanelId(streamId, chatAnchorId)
  const search = readablePanelParam(new URLSearchParams({ panel }).toString())
  return (
    <Button asChild variant="ghost" size="icon" className={cn("h-9 w-9", className)}>
      <Link
        to={{ pathname: `/w/${workspaceId}/s/${streamId}`, search }}
        aria-label="Open call chat"
        title="Open call chat"
        onClick={() => {
          if (isMobile && getCallState().surfaceMode === "full") setCallSurfaceMode("standard")
        }}
      >
        <MessageSquare className="h-4 w-4" />
      </Link>
    </Button>
  )
}

export function LeaveButton({ className }: { className?: string }) {
  const manager = useCallManager()
  const { pending, run } = useAsyncAction(() => manager.leaveCall(), { errorMessage: "Couldn't leave the call" })
  return (
    <Button
      variant="destructive"
      size="icon"
      className={cn("h-9 w-9", className)}
      aria-label="Leave call"
      aria-busy={pending}
      disabled={pending}
      onClick={run}
    >
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <PhoneOff className="h-4 w-4" />}
    </Button>
  )
}
