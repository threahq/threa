import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { useViewerPermissions } from "@/hooks/use-workspaces"
import { hasPermission } from "./permissions"

/** Guests (no `workspace:browse`) neither create channels nor change their settings. */
export function useCanManageChannels(workspaceId: string): boolean {
  return hasPermission(useViewerPermissions(workspaceId), WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)
}
