import type { WorkspacePermissionSlug } from "@threahq/types"

export function hasPermission(
  viewerPermissions: readonly WorkspacePermissionSlug[] | undefined,
  slug: WorkspacePermissionSlug
): boolean {
  return viewerPermissions?.includes(slug) ?? false
}
