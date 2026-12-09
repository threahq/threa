import { useRef, useCallback, useMemo } from "react"
import type { StreamEvent } from "@threahq/types"
import type { EditLastMessageContextValue } from "@/components/timeline/edit-last-message-context"

export function useEditLastMessageTrigger(
  events: StreamEvent[],
  currentUserId: string | null
): EditLastMessageContextValue {
  const editRegistryRef = useRef(new Map<string, () => void>())

  const eventsRef = useRef(events)
  eventsRef.current = events

  const currentUserIdRef = useRef(currentUserId)
  currentUserIdRef.current = currentUserId

  const registerMessage = useCallback((messageId: string, openEdit: () => void) => {
    editRegistryRef.current.set(messageId, openEdit)
    return () => editRegistryRef.current.delete(messageId)
  }, [])

  const triggerEditLast = useCallback((): string | null => {
    const userId = currentUserIdRef.current
    if (!userId) return null

    const deletedIds = new Set<string>()
    for (const event of eventsRef.current) {
      if (event.eventType === "message_deleted") {
        const p = event.payload as { messageId?: string }
        if (p.messageId) deletedIds.add(p.messageId)
      }
    }

    for (let i = eventsRef.current.length - 1; i >= 0; i--) {
      const event = eventsRef.current[i]
      if (event.eventType !== "message_created") continue
      if (event.actorType !== "user") continue
      if (event.actorId !== userId) continue
      const payload = event.payload as { messageId?: string; deletedAt?: string }
      if (!payload.messageId) continue
      if (payload.deletedAt || deletedIds.has(payload.messageId)) continue

      const handler = editRegistryRef.current.get(payload.messageId)
      if (handler) {
        handler()
        return null
      }
      return payload.messageId
    }
    return null
  }, [])

  return useMemo(() => ({ registerMessage, triggerEditLast }), [registerMessage, triggerEditLast])
}
