import { useMemo } from "react"
import type { ConnectedWorkspace, WorkspaceBootstrap } from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

const NO_WORKSPACES: ConnectedWorkspace[] = []

const selectOtherWorkspaces = (bootstrap: WorkspaceBootstrap) => bootstrap.otherWorkspaces ?? NO_WORKSPACES

/**
 * The workspaces this one shares or has shared a channel with. A cached bootstrap wins; before one arrives (a warm or
 * offline start) the persisted metadata row stands in.
 */
export function useOtherWorkspaces(workspaceId: string): ConnectedWorkspace[] {
  const cached = useCachedWorkspaceBootstrap(workspaceId, selectOtherWorkspaces)
  const persisted = useWorkspaceMetadata(workspaceId)?.otherWorkspaces
  return cached ?? persisted ?? NO_WORKSPACES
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
