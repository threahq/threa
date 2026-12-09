import { useEffect, useRef } from "react"
import { useStreamUnreadState } from "./use-unread-counts"
import { usePageActivity } from "./use-page-activity"
import { computeAutoReadAttention } from "@/lib/auto-read-attention"
import { useReadCommitQueue } from "@/sync/read-commit-queue"
import { useIsMobile } from "./use-mobile"
import { useCoarsePointer } from "./use-pointer"

interface UseAutoMarkAsReadOptions {
  enabled?: boolean
  covered?: boolean
  partial?: boolean
  readPointerEventId?: string | null
  activityHealEnabled?: boolean
}

export function useAutoReadAttention(): boolean {
  const { isVisible, isFocused } = usePageActivity()
  const isMobile = useIsMobile()
  const isCoarsePointer = useCoarsePointer()
  return computeAutoReadAttention({ isVisible, isFocused, isMobile, isCoarsePointer })
}

export function useAutoMarkAsRead(
  workspaceId: string,
  streamId: string,
  lastEventId: string | undefined,
  options: UseAutoMarkAsReadOptions = {}
) {
  const {
    enabled = true,
    covered = false,
    partial = false,
    readPointerEventId = null,
    activityHealEnabled = true,
  } = options
  const { unreadCount, activityCount } = useStreamUnreadState(workspaceId, streamId)
  const canAutoRead = useAutoReadAttention()
  const queue = useReadCommitQueue()

  const streamIdRef = useRef(streamId)
  streamIdRef.current = streamId

  useEffect(() => {
    queue.resetCommitted(streamId)
  }, [queue, streamId])

  useEffect(() => {
    const healEventId =
      activityHealEnabled && !lastEventId && activityCount > 0 && unreadCount === 0 && readPointerEventId
        ? readPointerEventId
        : undefined
    const reportEventId = lastEventId ?? healEventId
    const reportPartial = lastEventId ? partial : true
    if (!enabled || !canAutoRead) {
      if (covered) queue.flush(streamId)
      else queue.cancel(streamId)
      return
    }
    if (!reportEventId) return

    if (unreadCount === 0 && activityCount === 0 && reportPartial) return

    const committed = queue.lastCommitted(streamId)
    if (
      committed &&
      committed.lastEventId === reportEventId &&
      committed.partial === reportPartial &&
      activityCount === 0
    ) {
      return
    }

    queue.report(streamId, reportEventId, reportPartial)

    return () => {
      if (streamIdRef.current !== streamId) queue.flush(streamId)
    }
  }, [
    enabled,
    covered,
    streamId,
    lastEventId,
    partial,
    queue,
    unreadCount,
    activityCount,
    canAutoRead,
    readPointerEventId,
    activityHealEnabled,
  ])

  useEffect(() => {
    return () => {
      queue.flush(streamIdRef.current)
    }
  }, [queue])
}
