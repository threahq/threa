import { v1 } from "./v1"
import type { WorkspaceRoleSlug } from "@threahq/types"

export const workspaceMembersApi = {
  async changeRole(workspaceId: string, userId: string, roleSlug: WorkspaceRoleSlug): Promise<void> {
    await v1.put(workspaceId, `/users/${userId}/role`, { role: roleSlug })
  },

  async remove(workspaceId: string, userId: string): Promise<void> {
    await v1.delete(workspaceId, `/users/${userId}`)
  },
}
