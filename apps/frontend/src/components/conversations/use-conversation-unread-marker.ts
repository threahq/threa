import { useCallback, useMemo, useRef, useState } from "react"
import type { ConversationRowRead } from "@/components/message/conversation-read-context"
import type { RenderableMessage } from "@/components/message/message-item"
import { useWorkspaceStreamReadStates, useWorkspaceUnreadState, type CachedUnreadState } from "@/stores/workspace-store"

const pickUnreadCounts = (state: CachedUnreadState) => ({ unreadCounts: state.unreadCounts })

export function useConversationReadStateDecidable(
  workspaceId: string,
  rows: RenderableMessage[],
  rootStreamId: string
): boolean {
  const unreadState = useWorkspaceUnreadState(workspaceId, pickUnreadCounts)
  const streamReadStates = useWorkspaceStreamReadStates(workspaceId)
  return useMemo(() => {
    if (unreadState === undefined) return false
    const decidable = new Set(streamReadStates.map((row) => row.streamId))
    for (const [streamId, count] of Object.entries(unreadState.unreadCounts ?? {})) {
      if (count === 0) decidable.add(streamId)
    }
    for (const row of rows) {
      if (!decidable.has(row.streamId ?? rootStreamId)) return false
    }
    return true
  }, [unreadState, streamReadStates, rows, rootStreamId])
}

export interface UnreadMarkerLatch {
  messageId: string | null
  dimmed: boolean
}

export interface UnreadMarkerLatchStorage {
  get(conversationId: string): UnreadMarkerLatch | undefined
  set(conversationId: string, latch: UnreadMarkerLatch): void
}

interface UseConversationUnreadMarkerOptions {
  conversationId: string
  rows: RenderableMessage[]
  rootStreamId: string
  rowState: ConversationRowRead["state"]
  currentUserId: string | null
  readStateResolved: boolean
  renderedMessageIds?: ReadonlySet<string> | null
  latchStorage?: UnreadMarkerLatchStorage
}

interface UseConversationUnreadMarkerResult {
  markerMessageId: string | null
  unreadCount: number
  isDimmed: boolean
  dismiss: () => void
}

export function useConversationUnreadMarker({
  conversationId,
  rows,
  rootStreamId,
  rowState,
  currentUserId,
  readStateResolved,
  renderedMessageIds = null,
  latchStorage,
}: UseConversationUnreadMarkerOptions): UseConversationUnreadMarkerResult {
  const firstUnreadId = useMemo(() => {
    if (!readStateResolved) return null
    for (const row of rows) {
      if (row.authorId === currentUserId) continue
      if (renderedMessageIds && !renderedMessageIds.has(row.id)) continue
      if (rowState(row.streamId ?? rootStreamId, row.id, row.sequence, row.createdAt) !== "unread") continue
      return row.id
    }
    return null
  }, [rows, rowState, currentUserId, rootStreamId, readStateResolved, renderedMessageIds])

  const latchRef = useRef<{ conversationId: string; messageId: string | null; dimmed: boolean }>({
    conversationId,
    messageId: null,
    dimmed: false,
  })
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (latchRef.current.conversationId !== conversationId) {
    latchRef.current = { conversationId, messageId: null, dimmed: false }
    if (dismissed !== null) setDismissed(null)
  }
  let latch: UnreadMarkerLatch = latchRef.current
  if (latchStorage) {
    const stored = latchStorage.get(conversationId)
    if (stored) latch = stored
    else {
      latch = { messageId: null, dimmed: false }
      latchStorage.set(conversationId, latch)
    }
  }
  if (latchStorage && latch.dimmed && latch.messageId !== null && firstUnreadId !== null) {
    const latchedIndex = rows.findIndex((row) => row.id === latch.messageId)
    const firstUnreadIndex = rows.findIndex((row) => row.id === firstUnreadId)
    if (latchedIndex < 0 || firstUnreadIndex > latchedIndex) {
      latch = { messageId: null, dimmed: false }
      latchStorage.set(conversationId, latch)
    }
  }
  if (firstUnreadId && latch.messageId === null) {
    latch.messageId = firstUnreadId
  }

  const dismiss = useCallback(() => setDismissed(conversationId), [conversationId])

  const latched = latch.messageId
  const markerMessageId = dismissed === conversationId ? null : latched

  const unreadCount = useMemo(() => {
    if (!markerMessageId) return 0
    const start = rows.findIndex((row) => row.id === markerMessageId)
    if (start < 0) return 0
    let count = 0
    for (let i = start; i < rows.length; i++) {
      const row = rows[i]
      if (row.authorId === currentUserId) continue
      if (rowState(row.streamId ?? rootStreamId, row.id, row.sequence, row.createdAt) === "unread") count += 1
    }
    return count
  }, [markerMessageId, rows, rowState, currentUserId, rootStreamId])

  if (markerMessageId != null && unreadCount === 0) latch.dimmed = true
  const isDimmed = markerMessageId != null && latch.dimmed

  return { markerMessageId, unreadCount, isDimmed, dismiss }
}
