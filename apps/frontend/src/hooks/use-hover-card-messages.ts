import { useMemo } from "react"
import type { StreamEvent } from "@threahq/types"
import type { CachedEvent } from "@/db"
import { useStreamEvents } from "@/stores/stream-store"

const CARD_MESSAGE_LIMIT = 8

export interface HoverCardMessage {
  messageId: string
  sequence: bigint
  event: StreamEvent
}

function isCardMessage(row: CachedEvent): boolean {
  if (row.eventType !== "message_created" || row._status === "pending" || row._status === "failed") return false
  const payload = row.payload as { messageId?: string; deletedAt?: string | null } | null
  return !!payload?.messageId && !payload.deletedAt
}

export function useHoverCardMessages(workspaceId: string, streamId: string): HoverCardMessage[] | undefined {
  const events = useStreamEvents(workspaceId, streamId)
  return useMemo(() => {
    if (!events) return undefined
    return events
      .filter(isCardMessage)
      .slice(-CARD_MESSAGE_LIMIT)
      .map((row) => ({
        messageId: (row.payload as { messageId: string }).messageId,
        sequence: BigInt(row.sequence),
        event: row as StreamEvent,
      }))
  }, [events])
}
