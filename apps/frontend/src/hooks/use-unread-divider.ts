import { useState, useRef, useMemo, useCallback } from "react"
import type { StreamEvent } from "@threahq/types"
import { useScrollToElement } from "./use-scroll-to-element"

interface UseUnreadDividerOptions {
  events: StreamEvent[]
  lastReadSequence: bigint | null
  currentUserId: string | undefined
  streamId: string
  scrollToUnread?: boolean
  highlightMessageId?: string | null
  isLoading?: boolean
  readStateResolved?: boolean
  overlayReadIds?: ReadonlySet<string>
  anchorableEventIds: ReadonlySet<string>
  isAttentive?: boolean
}

interface UseUnreadDividerResult {
  firstUnreadEventId: string | undefined
  dividerEventId: string | undefined
  dismiss: () => void
}

export function isDividerReadPast(
  events: StreamEvent[],
  dividerEventId: string | undefined,
  lastReadSequence: bigint | null
): boolean {
  if (!dividerEventId || lastReadSequence === null) return false
  const divider = events.find((e) => e.id === dividerEventId)
  if (!divider) return false
  return lastReadSequence >= BigInt(divider.sequence)
}

export function useUnreadDivider({
  events,
  lastReadSequence,
  currentUserId,
  streamId,
  scrollToUnread = true,
  highlightMessageId,
  isLoading = false,
  readStateResolved = false,
  overlayReadIds,
  anchorableEventIds,
  isAttentive = true,
}: UseUnreadDividerOptions): UseUnreadDividerResult {
  const firstUnreadEventId = useMemo(() => {
    if (events.length === 0 || !readStateResolved) return undefined

    for (let i = 0; i < events.length; i++) {
      const event = events[i]
      if (event.actorId === currentUserId || !anchorableEventIds.has(event.id)) continue
      if (lastReadSequence !== null && BigInt(event.sequence) <= lastReadSequence) continue
      const messageId = (event.payload as { messageId?: string } | null)?.messageId
      if (messageId && overlayReadIds?.has(messageId)) continue
      return event.id
    }

    return undefined
  }, [events, lastReadSequence, currentUserId, readStateResolved, overlayReadIds, anchorableEventIds])

  const latchRef = useRef<{ streamId: string; eventId: string | undefined }>({ streamId, eventId: undefined })
  if (latchRef.current.streamId !== streamId) {
    latchRef.current = { streamId, eventId: undefined }
  }
  if (firstUnreadEventId && latchRef.current.eventId !== firstUnreadEventId) {
    const latchedIdx = latchRef.current.eventId ? events.findIndex((e) => e.id === latchRef.current.eventId) : -1
    const firstIdx = events.findIndex((e) => e.id === firstUnreadEventId)
    const movesEarlier = firstIdx >= 0 && (latchedIdx < 0 || firstIdx < latchedIdx)
    if (!latchRef.current.eventId || movesEarlier || !isAttentive) {
      latchRef.current.eventId = firstUnreadEventId
    }
  }

  const [dismissed, setDismissed] = useState<{ streamId: string; eventId: string | undefined } | undefined>(undefined)
  const dismiss = useCallback(() => setDismissed({ streamId, eventId: latchRef.current.eventId }), [streamId])
  const latched = latchRef.current.eventId
  const isDismissed = dismissed?.streamId === streamId && dismissed?.eventId === latched
  const displayedUnreadId = isDismissed ? undefined : latched

  const deepLinkedRef = useRef<{ streamId: string; seen: boolean }>({ streamId, seen: false })
  if (deepLinkedRef.current.streamId !== streamId) {
    deepLinkedRef.current = { streamId, seen: false }
  }
  if (highlightMessageId) {
    deepLinkedRef.current.seen = true
  }

  useScrollToElement({
    enabled: scrollToUnread && !isLoading && !!firstUnreadEventId && !deepLinkedRef.current.seen,
    selector: firstUnreadEventId ? `[data-event-id="${firstUnreadEventId}"]` : undefined,
    resetKey: streamId,
  })

  return {
    firstUnreadEventId,
    dividerEventId: displayedUnreadId,
    dismiss,
  }
}
