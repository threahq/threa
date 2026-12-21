import { useState } from "react"
import { CornerDownRight } from "@/components/icons"
import type { StreamEvent, MessagesMovedEventPayload } from "@threahq/types"
import { useActors } from "@/hooks"
import { MovedMessagesDrawer } from "./moved-messages-drawer"

interface MessagesMovedEventProps {
  event: StreamEvent
  workspaceId: string
}

export function MessagesMovedEvent({ event, workspaceId }: MessagesMovedEventProps) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  const actors = useActors(workspaceId)
  const payload = event.payload as MessagesMovedEventPayload
  const moverName = actors.getActorName(event.actorId, event.actorType)

  const count = payload.messages.length
  const noun = count === 1 ? "message" : "messages"

  return (
    <>
      <div className="py-2 px-timeline-gutter text-center">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center justify-center gap-1.5 hover:underline underline-offset-2"
          aria-label={`Show ${count} moved ${noun}`}
        >
          <CornerDownRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            <span className="font-medium">{moverName}</span> moved {count} {noun}
          </span>
        </button>
      </div>
      {drawerOpen && (
        <MovedMessagesDrawer open={drawerOpen} onOpenChange={setDrawerOpen} event={event} workspaceId={workspaceId} />
      )}
    </>
  )
}
