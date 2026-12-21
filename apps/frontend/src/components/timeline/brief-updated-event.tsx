import { BookText } from "@/components/icons"
import type { BriefUpdatedEventPayload, StreamEvent } from "@threahq/types"
import { useActors } from "@/hooks"
import { useStreamSettings } from "@/components/stream-settings/use-stream-settings"

interface BriefUpdatedEventProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
}

export function BriefUpdatedEvent({ event, workspaceId, streamId }: BriefUpdatedEventProps) {
  const { getActorName } = useActors(workspaceId)
  const { openStreamSettings } = useStreamSettings()
  const payload = event.payload as BriefUpdatedEventPayload | undefined
  if (!payload) return null

  const actorName = getActorName(event.actorId, event.actorType)
  const action = payload.version <= 1 ? "created" : "updated"

  return (
    <div className="py-2 px-timeline-gutter text-center">
      <p className="text-sm text-muted-foreground">
        <BookText className="inline-block h-3.5 w-3.5 mr-1.5 -mt-0.5 text-primary" aria-hidden="true" />
        {actorName} {action} the{" "}
        <button
          type="button"
          onClick={() => openStreamSettings(streamId, "companion")}
          className="font-medium text-foreground/80 underline-offset-2 hover:underline"
        >
          stream brief
        </button>
        {payload.reason ? <> — {payload.reason}</> : null}
      </p>
    </div>
  )
}
