import { useCallback, useMemo } from "react"
import {
  DEFAULT_WORKSPACE_SETTINGS,
  WORKSPACE_PERMISSION_SCOPES,
  isGuestDmOpen,
  rolesGrant,
  type DmParty,
} from "@threahq/types"
import { useCachedWorkspaceBootstrap, useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { useWorkspaceUsers } from "@/stores/workspace-store"

const NOT_A_GUEST: DmParty = { guest: false, admin: false }

export function useGuestDmOpen(workspaceId: string): (peerUserIds: readonly string[]) => boolean {
  const policy = useCachedWorkspaceBootstrap(
    workspaceId,
    (bootstrap) => bootstrap.workspaceSettings?.guestDmPolicy ?? DEFAULT_WORKSPACE_SETTINGS.guestDmPolicy
  )
  const viewerId = useCurrentWorkspaceUser(workspaceId)?.id ?? null
  const users = useWorkspaceUsers(workspaceId)
  const partyById = useMemo(
    () =>
      new Map<string, DmParty>(
        users.map((user) => [
          user.id,
          {
            guest: !rolesGrant([user.role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_BROWSE),
            admin: rolesGrant([user.role], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
          },
        ])
      ),
    [users]
  )

  return useCallback(
    (peerUserIds) => {
      const parties = [viewerId, ...peerUserIds].map((id) => (id && partyById.get(id)) || NOT_A_GUEST)
      return isGuestDmOpen(policy ?? DEFAULT_WORKSPACE_SETTINGS.guestDmPolicy, parties)
    },
    [policy, viewerId, partyById]
  )
}
