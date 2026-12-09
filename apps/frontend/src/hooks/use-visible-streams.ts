import { useEffect } from "react"
import { createVisibleStreamRegistry, publishVisibleStreams, type VisibleStreamRegistry } from "@/lib/visible-streams"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

let sharedRegistry: VisibleStreamRegistry | null = null
function getRegistry(): VisibleStreamRegistry {
  if (!sharedRegistry) {
    sharedRegistry = createVisibleStreamRegistry((streamKeys) => {
      if (!document.hasFocus()) return
      void publishVisibleStreams(streamKeys)
    })
    window.addEventListener("focus", () => sharedRegistry?.republish())
  }
  return sharedRegistry
}

export function useVisibleStreams(workspaceId: string, streamIds: readonly string[]): void {
  const key = streamIds
    .map((id) => workspaceScopedKey(workspaceId, id))
    .sort()
    .join(" ")
  useEffect(() => {
    if (typeof window === "undefined" || !("caches" in window)) return
    const streamKeys = key ? key.split(" ") : []
    if (streamKeys.length === 0) return
    return getRegistry().register(streamKeys)
  }, [key])
}
