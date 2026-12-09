import { useMemo } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { db } from "@/db"
import { useActors } from "@/hooks/use-actors"
import { formatTime } from "@/lib/dates"

export interface AsideAnchor {
  author: string
  at: string
}

export function useAsideAnchor(
  workspaceId: string,
  hostStreamId: string,
  anchorId?: string | null
): AsideAnchor | null {
  const actors = useActors(workspaceId)
  const anchorEvent = useLiveQuery(
    async () => {
      if (!anchorId) return null
      const events = await db.events.where("[workspaceId+payload.messageId]").equals([workspaceId, anchorId]).toArray()
      return events.find((event) => event.streamId === hostStreamId && event.eventType === "message_created") ?? null
    },
    [workspaceId, anchorId, hostStreamId],
    null
  )

  return useMemo(() => {
    if (!anchorEvent?.actorId) return null
    return {
      author: actors.getActorName(anchorEvent.actorId, anchorEvent.actorType ?? "user"),
      at: formatTime(new Date(anchorEvent.createdAt)),
    }
  }, [anchorEvent, actors])
}
