import { useCallback, useRef } from "react"
import { onboardingApi } from "@/api"
import { getActiveDb } from "@/db"

export function useMeetAriadne(workspaceId: string): () => Promise<string> {
  const inFlight = useRef<{ workspaceId: string; request: Promise<string> } | null>(null)
  return useCallback(() => {
    if (inFlight.current?.workspaceId === workspaceId) return inFlight.current.request
    const database = getActiveDb()
    const request = (async () => {
      const { streamId } = await onboardingApi.meetAriadne(workspaceId)
      await database.workspaceMetadata
        .update(workspaceId, { onboardingStreamId: streamId })
        .catch((error) => console.warn("Failed to cache the Meet Ariadne stream", error))
      return streamId
    })().finally(() => {
      if (inFlight.current?.request === request) inFlight.current = null
    })
    inFlight.current = { workspaceId, request }
    return request
  }, [workspaceId])
}
