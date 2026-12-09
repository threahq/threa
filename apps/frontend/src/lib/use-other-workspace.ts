import { useMemo } from "react"
import type { ConnectedWorkspace } from "@threahq/types"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

const NO_WORKSPACES: ConnectedWorkspace[] = []

export function useOtherWorkspaces(workspaceId: string): ConnectedWorkspace[] {
  return useWorkspaceMetadata(workspaceId)?.otherWorkspaces ?? NO_WORKSPACES
}

export function useOtherWorkspace(
  workspaceId: string,
  otherWorkspaceId: string | null | undefined
): ConnectedWorkspace | null {
  const otherWorkspaces = useOtherWorkspaces(workspaceId)
  return useMemo(
    () => otherWorkspaces.find((workspace) => workspace.id === otherWorkspaceId) ?? null,
    [otherWorkspaces, otherWorkspaceId]
  )
}
