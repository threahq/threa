import type { Pool } from "pg"
import {
  permissionsForRole,
  WORKSPACE_USER_ROLES,
  type WorkspacePermissionSlug,
  type WorkspaceRoleSlug,
} from "@threahq/types"
import { logger, serializeBigInt, type WorkosMembershipStatus } from "@threahq/backend-common"
import { withTransaction, type Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { UserRepository, isClaimedUser, type ClaimedUser } from "../workspaces"
import { WorkspaceUserPermissionsRepository } from "./repository"

export interface ApplyMembershipChangeInput {
  workspaceId: string
  workosUserId: string
  roleSlugs: string[]
  status: WorkosMembershipStatus
  lastEventAt: Date
}

export interface ApplyMembershipRemovalInput {
  workspaceId: string
  workosUserId: string
  eventCreatedAt: Date
}

interface Dependencies {
  pool: Pool
}

const KNOWN_ROLE_SLUGS: ReadonlySet<string> = new Set(WORKSPACE_USER_ROLES)

function isWorkspaceRoleSlug(value: string): value is WorkspaceRoleSlug {
  return KNOWN_ROLE_SLUGS.has(value)
}

export function expandRoleSlugs(roleSlugs: readonly string[]): WorkspacePermissionSlug[] {
  const union = new Set<WorkspacePermissionSlug>()
  for (const slug of roleSlugs) {
    if (!isWorkspaceRoleSlug(slug)) continue
    for (const perm of permissionsForRole(slug)) {
      union.add(perm)
    }
  }
  return [...union]
}

export class WorkspaceAuthzService {
  private pool: Pool

  constructor({ pool }: Dependencies) {
    this.pool = pool
  }

  async applyMembershipChange(input: ApplyMembershipChangeInput): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const updated = await WorkspaceUserPermissionsRepository.upsert(client, input)
      if (!updated) {
        logger.debug(
          { workspaceId: input.workspaceId, workosUserId: input.workosUserId },
          "workspace_user_permissions upsert ignored as stale"
        )
        return
      }

      if (updated.status !== "active") {
        logger.debug(
          { workspaceId: input.workspaceId, workosUserId: input.workosUserId, status: updated.status },
          "workspace_user_permissions upsert is non-active; skipping broadcast"
        )
        return
      }

      const user = await UserRepository.findByWorkosUserIdInWorkspace(client, input.workspaceId, input.workosUserId)
      if (!user) {
        logger.debug(
          { workspaceId: input.workspaceId, workosUserId: input.workosUserId },
          "workspace_user_permissions upsert applied before user row exists; skipping broadcast"
        )
        return
      }

      await OutboxRepository.insert(client, "workspace_user:updated", {
        workspaceId: input.workspaceId,
        user: serializeBigInt(user),
      })
    })
  }

  async applyMembershipRemoval(input: ApplyMembershipRemovalInput): Promise<void> {
    const removed = await WorkspaceUserPermissionsRepository.markRemoved(this.pool, input)
    if (!removed) {
      logger.debug(
        { workspaceId: input.workspaceId, workosUserId: input.workosUserId },
        "workspace_user_permissions removal ignored as stale"
      )
    }
  }

  async resolveUserMembership(workspaceId: string, userId: string): Promise<UserMembership> {
    const user = await UserRepository.findById(this.pool, workspaceId, userId)
    if (!user || !isClaimedUser(user)) return { status: "unclaimed" }
    const membership = await resolveMembershipPermissions(this.pool, workspaceId, user.workosUserId)
    if (membership.status !== "active") return { status: "inactive" }
    return { status: "active", user, permissions: membership.permissions }
  }
}

export type UserMembership =
  | { status: "active"; user: ClaimedUser; permissions: WorkspacePermissionSlug[] }
  | { status: "unclaimed" }
  | { status: "inactive" }

export type MembershipPermissions =
  | { status: "active"; permissions: WorkspacePermissionSlug[] }
  | { status: "inactive" }
  | { status: "pending" }
  | { status: "missing" }

export async function resolveMembershipPermissions(
  db: Querier,
  workspaceId: string,
  workosUserId: string
): Promise<MembershipPermissions> {
  const mirror = await WorkspaceUserPermissionsRepository.getByWorkspaceAndUser(db, workspaceId, workosUserId)
  if (!mirror) return { status: "missing" }
  if (mirror.status === "pending") return { status: "pending" }
  if (mirror.status !== "active") return { status: "inactive" }
  return { status: "active", permissions: expandRoleSlugs(mirror.roleSlugs) }
}

export async function resolveSessionPermissions(
  db: Querier,
  workspaceId: string,
  user: { workosUserId: string; role: WorkspaceRoleSlug }
): Promise<WorkspacePermissionSlug[]> {
  const membership = await resolveMembershipPermissions(db, workspaceId, user.workosUserId)
  switch (membership.status) {
    case "active":
      return membership.permissions
    case "inactive":
      return []
    case "pending":
    case "missing":
      return permissionsForRole(user.role)
  }
}
