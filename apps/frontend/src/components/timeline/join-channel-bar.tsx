import { useState } from "react"
import { Button } from "@/components/ui/button"
import { streamsApi } from "@/api"
import { useComposerHeightPublish } from "@/hooks"
import { StreamTypes, type StreamMember } from "@threahq/types"
import { getStreamTypeLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"

interface JoinChannelBarProps {
  workspaceId: string
  streamId: string
  streamName: string
  streamType?: typeof StreamTypes.CHANNEL | typeof StreamTypes.DOC
  onJoined: (membership: StreamMember) => void
  onHeightChange?: (px: number, opts: { initial: boolean }) => void
}

export function JoinChannelBar({
  workspaceId,
  streamId,
  streamName,
  streamType = StreamTypes.CHANNEL,
  onJoined,
  onHeightChange,
}: JoinChannelBarProps) {
  const Icon = STREAM_ICONS[streamType]
  const noun = getStreamTypeLabel(streamType)
  const [isJoining, setIsJoining] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const composerHeightRef = useComposerHeightPublish({ onHeightChange })

  const handleJoin = async () => {
    setIsJoining(true)
    setError(null)
    try {
      const membership = await streamsApi.join(workspaceId, streamId)
      onJoined(membership)
    } catch (e) {
      setError(e instanceof Error ? e.message : `Failed to join ${noun.toLowerCase()}`)
    } finally {
      setIsJoining(false)
    }
  }

  return (
    <div ref={composerHeightRef} className="flex flex-col items-center gap-3 border-t bg-background px-4 py-6">
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <span>You're viewing</span>
        <span className="inline-flex items-center gap-0.5 font-medium text-foreground">
          <Icon className="h-3.5 w-3.5" />
          {streamName}
        </span>
      </div>
      <Button onClick={handleJoin} disabled={isJoining} size="sm">
        {isJoining ? "Joining..." : `Join ${noun}`}
      </Button>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  )
}
