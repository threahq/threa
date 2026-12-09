import type {
  UnreadMarkerLatch,
  UnreadMarkerLatchStorage,
} from "@/components/conversations/use-conversation-unread-marker"

const latches = new Map<string, UnreadMarkerLatch>()

export const boardUnreadLatchStorage: UnreadMarkerLatchStorage = {
  get(conversationId) {
    return latches.get(conversationId)
  },
  set(conversationId, latch) {
    latches.set(conversationId, latch)
  },
}

export function resetBoardUnreadLatches(): void {
  latches.clear()
}
