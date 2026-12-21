import { ChevronDown, Phone, PhoneForwarded, Video } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { useActiveCallsForStream } from "@/stores/active-calls-store"
import { useCallLaunch } from "./call-launch-context"
import { useCallOnAnotherDevice } from "./use-call-on-another-device"

const CALL_START_WIDTH = 48
const CALL_TAKE_OVER_WIDTH = 92

export function useCallStart(workspaceId: string, streamId: string, expectedCallId?: string) {
  const { launch, callActive } = useCallLaunch()
  const liveHere = useActiveCallsForStream(workspaceId, streamId).find((call) => call.streamId === streamId)
  const liveCallId = expectedCallId ?? liveHere?.callId
  const onAnotherDevice = useCallOnAnotherDevice(workspaceId, liveCallId)
  return {
    callActive,
    width: onAnotherDevice ? CALL_TAKE_OVER_WIDTH : CALL_START_WIDTH,
    start: (cameraOn: boolean) => launch({ workspaceId, streamId, mode: "video", expectedCallId, cameraOn }),
    takeOver: onAnotherDevice
      ? () => launch({ workspaceId, streamId, mode: "video", expectedCallId: liveCallId, takeover: true })
      : null,
  }
}

export function CallStartMenu({
  workspaceId,
  streamId,
  expectedCallId,
  startLabel = "Start call",
  className,
}: {
  workspaceId: string
  streamId: string
  expectedCallId?: string
  startLabel?: string
  className?: string
}) {
  const { callActive, start, takeOver } = useCallStart(workspaceId, streamId, expectedCallId)

  if (takeOver) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className={cn("h-8 gap-1 px-2", className)}
        disabled={callActive}
        title={callActive ? "You're already in a call" : "Move this call to this device"}
        aria-label="Take over call on this device"
        onClick={takeOver}
      >
        <PhoneForwarded className="h-4 w-4" />
        <span className="text-xs">Take over</span>
      </Button>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn("h-8 gap-1 px-2", className)}
          disabled={callActive}
          title={callActive ? "You're already in a call" : startLabel}
          aria-label={callActive ? "You're already in a call" : startLabel}
        >
          <Phone className="h-4 w-4" />
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => start(false)}>
          <Phone className="mr-2 h-4 w-4" />
          Start voice call
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => start(true)}>
          <Video className="mr-2 h-4 w-4" />
          Start video call
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
