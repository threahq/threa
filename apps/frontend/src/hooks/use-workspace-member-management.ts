import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { MembershipEndings, type User, type WorkspaceBootstrap, type WorkspaceRoleSlug } from "@threahq/types"
import { workspaceMembersApi } from "@/api/workspace-members"
import { db } from "@/db"
import { readCachedWorkspaceBootstrap, workspaceKeys } from "@/hooks/use-workspaces"
import { workspaceHydrationFallback } from "@/sync/bootstrap-contract"

function patchBootstrapUsers(queryClient: QueryClient, workspaceId: string, update: (users: User[]) => User[]): void {
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (prev) =>
    prev ? { ...prev, users: update(prev.users) } : prev
  )
}

export function useChangeWorkspaceMemberRole(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: async (params: { userId: string; roleSlug: WorkspaceRoleSlug }) => {
      await workspaceMembersApi.changeRole(workspaceId, params.userId, params.roleSlug)
      return params
    },
    onMutate: async ({ userId, roleSlug }) => {
      const current = await db.workspaceUsers.get([workspaceId, userId])
      if (!current || current.role === roleSlug) {
        return { previousRole: current?.role ?? null }
      }
      await db.workspaceUsers.put({ ...current, role: roleSlug, _cachedAt: Date.now() })
      patchBootstrapUsers(queryClient, workspaceId, (users) =>
        users.map((user) => (user.id === userId ? { ...user, role: roleSlug } : user))
      )
      return { previousRole: current.role }
    },
    onError: async (_err, { userId }, context) => {
      if (!context?.previousRole) return
      const previousRole = context.previousRole
      const current = await db.workspaceUsers.get([workspaceId, userId])
      if (current) {
        void db.workspaceUsers.put({ ...current, role: previousRole, _cachedAt: Date.now() })
      }
      patchBootstrapUsers(queryClient, workspaceId, (users) =>
        users.map((user) => (user.id === userId ? { ...user, role: previousRole } : user))
      )
    },
  })
}

export function useRemoveWorkspaceMember(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: async (params: { userId: string }) => {
      await workspaceMembersApi.remove(workspaceId, params.userId)
      return params
    },
    onMutate: async ({ userId }) => {
      const snapshot = await db.workspaceUsers.get([workspaceId, userId])
      if (snapshot) {
        await db.workspaceUsers.put({ ...snapshot, membershipEnded: MembershipEndings.REMOVED, _cachedAt: Date.now() })
      }
      const previousUser = readCachedWorkspaceBootstrap(
        queryClient,
        workspaceId,
        workspaceHydrationFallback(["users"])
      )?.users.find((user) => user.id === userId)
      patchBootstrapUsers(queryClient, workspaceId, (users) =>
        users.map((user) => (user.id === userId ? { ...user, membershipEnded: MembershipEndings.REMOVED } : user))
      )
      return { snapshot, previousUser }
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshot) {
        void db.workspaceUsers.put(context.snapshot)
      }
      const previousUser = context?.previousUser
      if (previousUser) {
        patchBootstrapUsers(queryClient, workspaceId, (users) =>
          users.map((user) => (user.id === previousUser.id ? previousUser : user))
        )
      }
    },
  })
}
