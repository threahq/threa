import { useMemo } from "react"
import { useAuth } from "@/auth"
import { useWorkspaceUsers } from "@/stores/workspace-store"

export function useCurrentWorkspaceUserId(workspaceId: string): string | null {
  const { user } = useAuth()
  const workspaceUsers = useWorkspaceUsers(workspaceId)
  return useMemo(() => {
    if (!user) return null
    return workspaceUsers.find((u) => u.workosUserId === user.id)?.id ?? null
  }, [user, workspaceUsers])
}
