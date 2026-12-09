import { useEffect, useMemo } from "react"
import { useSyncEngine } from "@/sync/sync-engine"

export function usePanelStreamSubscriptions(streamIds: string[]): void {
  const syncEngine = useSyncEngine()

  const key = useMemo(() => [...new Set(streamIds)].sort().join(","), [streamIds])
  const ids = useMemo(() => (key ? key.split(",") : []), [key])

  useEffect(() => {
    syncEngine.setPanelStreamIds(ids)
  }, [syncEngine, ids])

  useEffect(() => {
    return () => syncEngine.setPanelStreamIds([])
  }, [syncEngine])
}
