import { useEffect } from "react"
import { useStreamName } from "@/hooks/use-stream-name"
import { useCallManager } from "./call-manager-context"

export function useCallMediaSessionTitle(workspaceId: string | null, streamId: string | null): void {
  const manager = useCallManager()
  const name = useStreamName(workspaceId ?? "", streamId ?? "", "generic")
  useEffect(() => {
    if (!name) return
    manager.setCallTitle(name)
  }, [manager, name])
}
