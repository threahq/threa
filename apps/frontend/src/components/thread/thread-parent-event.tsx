import type { ReactNode } from "react"
import { RollingNumber } from "@/components/rolling-number"
import { Separator } from "@/components/ui/separator"
import { EventItem } from "@/components/timeline"
import type { StreamEvent, SubagentSummary } from "@threahq/types"

interface ThreadParentEventProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
  replyCount: number
  subagentStatusPatches?: Map<string, StreamEvent>
  subagentRunFallback?: SubagentSummary
}

export function ThreadParentEvent({
  event,
  workspaceId,
  streamId,
  replyCount,
  subagentStatusPatches,
  subagentRunFallback,
}: ThreadParentEventProps) {
  return (
    <ThreadAnchorFrame replyCount={replyCount}>
      <EventItem
        event={event}
        workspaceId={workspaceId}
        streamId={streamId}
        isThreadParent
        subagentStatusPatches={subagentStatusPatches}
        subagentRunFallback={subagentRunFallback}
      />
    </ThreadAnchorFrame>
  )
}

export function ThreadAnchorFrame({ replyCount, children }: { replyCount: number; children: ReactNode }) {
  return (
    <div className="border-b">
      <div className="pt-4 pb-2">
        <div className="mx-auto max-w-[800px] w-full min-w-0">{children}</div>
      </div>
      <Separator />
      <div className="py-2 bg-muted/30 text-xs text-muted-foreground">
        <div className="px-timeline-gutter mx-auto max-w-[800px] w-full min-w-0">
          <RollingNumber value={replyCount} /> {replyCount === 1 ? "reply" : "replies"}
        </div>
      </div>
    </div>
  )
}
