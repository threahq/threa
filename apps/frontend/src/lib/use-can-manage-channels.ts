import { rolesGrant, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { useCurrentWorkspaceUser, useViewerPermissions } from "@/hooks/use-workspaces"
import { hasPermission } from "./permissions"

export function useCanManageChannels(workspaceId: string): boolean {
  const viewerPermissions = useViewerPermissions(workspaceId)
  const viewer = useCurrentWorkspaceUser(workspaceId)
  if (viewerPermissions) return hasPermission(viewerPermissions, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)
  return viewer !== null && rolesGrant([viewer.role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE)
}
