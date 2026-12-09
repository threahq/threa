import { useLayoutEffect, useRef } from "react"

export function useBoardRevealLatch(revealReadyNow: boolean, hasPosts: boolean, workspaceId: string): boolean {
  const hasRevealedRef = useRef(false)
  const workspaceRef = useRef(workspaceId)
  if (workspaceRef.current !== workspaceId) {
    workspaceRef.current = workspaceId
    hasRevealedRef.current = false
  }
  useLayoutEffect(() => {
    if (revealReadyNow && hasPosts) hasRevealedRef.current = true
  }, [revealReadyNow, hasPosts, workspaceId])
  return revealReadyNow || hasRevealedRef.current
}
