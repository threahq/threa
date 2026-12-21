import { useState } from "react"
import { Phone, Video } from "@/components/icons"
import { api } from "@/api/client"
import { Button } from "@/components/ui/button"
import { useStreamBootstrap } from "@/hooks"
import { useActiveCall } from "@/stores/active-calls-store"
import { useCallLaunch } from "./call-launch-context"
import { useCallPhase, useCallStreamId } from "./call-store-hooks"

export function RejoinBar({ workspaceId, streamId }: { workspaceId: string; streamId: string }) {
  const { data: activeCall } = useStreamBootstrap(workspaceId, streamId, {
    select: (bootstrap) => bootstrap.activeCall,
  })
  const live = useActiveCall(workspaceId, activeCall?.callId)
  const { launch } = useCallLaunch()
  const callPhase = useCallPhase()
  const inCallStreamId = useCallStreamId()
  const [dismissed, setDismissed] = useState(false)

  if (!activeCall || !activeCall.selfLiveParticipant || !live) return null
  if (callPhase !== "idle" && inCallStreamId === streamId) return null
  if (dismissed) return null

  const ModeIcon = activeCall.mode === "audio_only" ? Phone : Video

  function handleLeave() {
    setDismissed(true)
    void api.post(`/api/workspaces/${workspaceId}/calls/${activeCall!.callId}/leave`, {}).catch(() => {})
  }

  return (
    <div className="flex items-center gap-3 border-b border-primary/30 bg-primary/10 px-4 py-2">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/20 text-primary">
        <ModeIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground/90">
        You&rsquo;re still in this call
      </p>
      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={handleLeave}>
          Leave
        </Button>
        <Button
          size="sm"
          className="h-7 px-3 text-[12px]"
          title="Move this call to this device"
          onClick={() =>
            launch({
              workspaceId,
              streamId,
              mode: activeCall.mode,
              expectedCallId: activeCall.callId,
              takeover: true,
            })
          }
        >
          Take over
        </Button>
      </div>
    </div>
  )
}
