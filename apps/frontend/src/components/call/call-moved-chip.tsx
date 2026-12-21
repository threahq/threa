import { PhoneForwarded, PhoneOff, X, type LucideIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { setDisplacedCall, type DisplacedCallReason } from "@/stores/call-store"
import { useCallLaunch } from "./call-launch-context"
import { useDisplacedCall } from "./call-store-hooks"

const DISPLACED_TEXT: Record<DisplacedCallReason, string> = {
  taken_over: "Call moved to another device",
  ended_while_away: "Call ended while your phone was locked",
  connection_lost: "Call ended — this device lost its connection",
}

const DISPLACED_ICON: Record<DisplacedCallReason, LucideIcon> = {
  taken_over: PhoneForwarded,
  ended_while_away: PhoneOff,
  connection_lost: PhoneOff,
}

export function CallMovedChip() {
  const displaced = useDisplacedCall()
  const { launch } = useCallLaunch()
  if (!displaced) return null
  const Icon = DISPLACED_ICON[displaced.reason]
  return (
    <div className="flex max-w-[calc(100vw-2rem)] items-center gap-1.5 rounded-control border bg-card py-1.5 pl-3 pr-1.5 text-xs shadow-sm">
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate text-muted-foreground">{DISPLACED_TEXT[displaced.reason]}</span>
      <Button
        size="sm"
        variant="secondary"
        className="h-8 shrink-0 px-2 text-[11px]"
        onClick={() =>
          launch({
            workspaceId: displaced.workspaceId,
            streamId: displaced.streamId,
            mode: displaced.mode,
            expectedCallId: displaced.callId,
            takeover: true,
          })
        }
      >
        Rejoin here
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="h-8 w-8 shrink-0"
        aria-label="Dismiss"
        onClick={() => setDisplacedCall(null)}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
