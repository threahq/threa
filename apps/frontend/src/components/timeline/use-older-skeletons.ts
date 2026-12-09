import { useEffect, useRef, useState } from "react"

export const OLDER_SKELETON_APPEAR_DELAY_MS = 150

export const OLDER_SKELETON_SETTLE_GRACE_MS = 1000

export function shouldShowOlderSkeletons(args: {
  trackedOldestEventId: string | null
  currentOldestEventId: string | null
  appearDelayElapsed: boolean
}): boolean {
  if (args.trackedOldestEventId === null || !args.appearDelayElapsed) return false
  return args.currentOldestEventId === args.trackedOldestEventId
}

export function useOlderSkeletons(args: { oldestEventId: string | null; isFetchingOlder: boolean; enabled: boolean }): {
  showSkeletons: boolean
  prependLanded: boolean
} {
  const { oldestEventId, isFetchingOlder, enabled } = args
  const oldestEventIdRef = useRef(oldestEventId)
  oldestEventIdRef.current = oldestEventId
  const [trackedId, setTrackedId] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!isFetchingOlder || !enabled || trackedId !== null) return
    setTrackedId(oldestEventIdRef.current)
  }, [isFetchingOlder, enabled, trackedId])

  useEffect(() => {
    if (trackedId === null) {
      setReady(false)
      return
    }
    if (!isFetchingOlder) return
    const timer = window.setTimeout(() => setReady(true), OLDER_SKELETON_APPEAR_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [trackedId, isFetchingOlder])

  const prependLanded = trackedId !== null && oldestEventId !== trackedId
  useEffect(() => {
    if (prependLanded) setTrackedId(null)
  }, [prependLanded])

  useEffect(() => {
    if (trackedId === null || isFetchingOlder) return
    const timer = window.setTimeout(() => setTrackedId(null), OLDER_SKELETON_SETTLE_GRACE_MS)
    return () => window.clearTimeout(timer)
  }, [trackedId, isFetchingOlder])

  const showSkeletons =
    enabled &&
    shouldShowOlderSkeletons({
      trackedOldestEventId: trackedId,
      currentOldestEventId: oldestEventId,
      appearDelayElapsed: ready,
    })
  return { showSkeletons, prependLanded }
}
