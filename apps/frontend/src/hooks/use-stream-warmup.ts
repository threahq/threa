import { useEffect, useMemo } from "react"
import { useSyncEngine } from "@/sync/sync-engine"

export function useStreamWarmup(streamIds: string[]): void {
  const syncEngine = useSyncEngine()
  const key = useMemo(() => [...new Set(streamIds)].sort().join(","), [streamIds])

  useEffect(() => {
    if (key) return syncEngine.warmStreams(key.split(","))
  }, [syncEngine, key])
}
