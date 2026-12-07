import { useMemo } from "react"
import type { ConnectedWorkspace } from "@threahq/types"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

const NO_WORKSPACES: ConnectedWorkspace[] = []

/**
 * The workspaces this one shares or has shared a channel with, from the persisted workspace metadata: every bootstrap
 * writes it and `workspace:other_workspace_updated` patches it, so it holds offline and on a warm start.
 */
export function useOtherWorkspaces(workspaceId: string): ConnectedWorkspace[] {
  return useWorkspaceMetadata(workspaceId)?.otherWorkspaces ?? NO_WORKSPACES
}

/** A workspace this one shares or has shared a channel with; null when unknown. */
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
