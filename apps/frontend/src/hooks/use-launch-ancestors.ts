import { useEffect, useRef } from "react"
import { useLocation, useMatch, useNavigate, useNavigationType } from "react-router-dom"
import { isDraftId } from "@/hooks/use-coordinated-stream-queries"
import { launchAncestors } from "@/lib/launch-ancestors"
import { isJournaledPath } from "@/lib/navigation-journal"
import { useWorkspaceStreams, useWorkspaceStreamsLoaded } from "@/stores/workspace-store"

let launchHandled = false

export function hasHistoryBeneath(): boolean {
  const state: unknown = typeof window === "undefined" ? null : window.history.state
  const idx = (state as { idx?: unknown } | null)?.idx
  return typeof idx === "number" && idx > 0
}

export function resetLaunchAncestorsForTests(): void {
  launchHandled = false
}

export function useRebuildLaunchAncestors(workspaceId: string | undefined): void {
  const location = useLocation()
  const navigate = useNavigate()
  const navigationType = useNavigationType()
  const streamMatch = useMatch("/w/:workspaceId/s/:streamId")
  const pageStreamId = streamMatch?.params.streamId
  const streams = useWorkspaceStreams(workspaceId)
  const streamsLoaded = useWorkspaceStreamsLoaded(workspaceId)
  const launchKey = useRef<string | null>(null)

  const pageRowCached =
    pageStreamId === undefined || isDraftId(pageStreamId) || streams.some((s) => s.id === pageStreamId)

  useEffect(() => {
    if (launchHandled || !workspaceId) return
    if (!isJournaledPath(location.pathname, workspaceId)) return
    if (launchKey.current === null && hasHistoryBeneath()) {
      launchHandled = true
      return
    }
    if (launchKey.current === null || navigationType === "REPLACE") launchKey.current = location.key
    if (location.key !== launchKey.current) {
      launchHandled = true
      return
    }
    if (!streamsLoaded || !pageRowCached) return
    launchHandled = true
    const hops = launchAncestors(location, workspaceId, streams)
    if (hops.length < 2) return
    navigate(hops[0].to, { replace: true })
    for (const hop of hops.slice(1)) navigate(hop.to, { state: hop.state })
  }, [workspaceId, location, navigationType, navigate, streamsLoaded, pageRowCached, streams])
}
