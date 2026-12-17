import { createContext } from "react"
import type {
  UnreadMarkerLatch,
  UnreadMarkerLatchStorage,
} from "@/components/conversations/use-conversation-unread-marker"

export interface BoardUnreadLatchStorage extends UnreadMarkerLatchStorage {
  clear(): void
}

export function createBoardUnreadLatchStorage(): BoardUnreadLatchStorage {
  const latches = new Map<string, UnreadMarkerLatch>()
  return {
    get(conversationId) {
      return latches.get(conversationId)
    },
    set(conversationId, latch) {
      latches.set(conversationId, latch)
    },
    clear() {
      latches.clear()
    },
  }
}

const sharedLatchStorage = createBoardUnreadLatchStorage()

export const BoardUnreadLatchContext = createContext<UnreadMarkerLatchStorage>(sharedLatchStorage)

export function resetBoardUnreadLatches(): void {
  sharedLatchStorage.clear()
}
