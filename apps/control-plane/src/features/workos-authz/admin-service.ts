import type { Pool } from "pg"
import { HttpError, logger, type WorkosOrganizationMembership, type WorkosOrgService } from "@threahq/backend-common"
import {
  rolesGrant,
  WORKSPACE_ASSIGNABLE_ROLES,
  WORKSPACE_PERMISSION_SCOPES,
  type WorkspaceAssignableRole,
} from "@threahq/types"
import { withOrganizationAdminLock } from "./org-admin-lock"

interface Dependencies {
  pool: Pool
  workosOrgService: WorkosOrgService
}

export interface AdminActor {
  workosUserId: string
  isPlatformAdmin: boolean
}

export interface AssignRoleParams {
  actor: AdminActor
  organizationId: string
  targetUserId: string
  roleSlug: WorkspaceAssignableRole
}

export interface ChangeRoleParams {
  actor: AdminActor
  organizationId: string
  targetUserId: string
  roleSlug: WorkspaceAssignableRole
}

export interface RemoveMemberParams {
  actor: AdminActor
  organizationId: string
  targetUserId: string
}

export class WorkosAuthzAdminService {
  private pool: Pool
  private workosOrgService: WorkosOrgService

  constructor({ pool, workosOrgService }: Dependencies) {
    this.pool = pool
    this.workosOrgService = workosOrgService
  }

  async assignRole(params: AssignRoleParams): Promise<void> {
    assertAssignableRole(params.roleSlug)
    await withOrganizationAdminLock(this.pool, params.organizationId, async () => {
      const memberships = await this.workosOrgService.listOrganizationMemberships(params.organizationId)
      this.assertActorMayManage(params.actor, memberships)

      await this.workosOrgService.ensureOrganizationMembership({
        organizationId: params.organizationId,
        userId: params.targetUserId,
        roleSlug: params.roleSlug,
      })
      logger.info(
        {
          actor: params.actor.workosUserId,
          organizationId: params.organizationId,
          targetUserId: params.targetUserId,
          roleSlug: params.roleSlug,
        },
        "WorkosAuthzAdminService: assignRole"
      )
    })
  }

  async changeRole(params: ChangeRoleParams): Promise<void> {
    assertAssignableRole(params.roleSlug)
    await withOrganizationAdminLock(this.pool, params.organizationId, async () => {
      const memberships = await this.workosOrgService.listOrganizationMemberships(params.organizationId)
      this.assertActorMayManage(params.actor, memberships)

      const target = requireTargetMembership(memberships, params.targetUserId)
      const targetIsOwner = rolesGrant(target.roleSlugs, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)
      const newRoleIsOwner = rolesGrant([params.roleSlug], WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)

      if (targetIsOwner || newRoleIsOwner) {
        this.assertActorMayTouchOwnership(params.actor, memberships)
      }

      if (targetIsOwner && !newRoleIsOwner) {
        this.assertNotSelfDemote(params.actor, params.targetUserId)
        this.assertNotLastOwner(memberships, params.targetUserId)
      }

      await this.workosOrgService.changeOrganizationMembershipRole({
        organizationMembershipId: target.id,
        roleSlug: params.roleSlug,
      })
      logger.info(
        {
          actor: params.actor.workosUserId,
          organizationId: params.organizationId,
          targetUserId: params.targetUserId,
          fromRoles: target.roleSlugs,
          toRole: params.roleSlug,
        },
        "WorkosAuthzAdminService: changeRole"
      )
    })
  }

  async removeMember(params: RemoveMemberParams): Promise<void> {
    await withOrganizationAdminLock(this.pool, params.organizationId, async () => {
      const memberships = await this.workosOrgService.listOrganizationMemberships(params.organizationId)
      this.assertActorMayManage(params.actor, memberships)

      const target = requireTargetMembership(memberships, params.targetUserId)
      this.assertNotSelfDemote(params.actor, params.targetUserId)
      if (rolesGrant(target.roleSlugs, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)) {
        this.assertActorMayTouchOwnership(params.actor, memberships)
        this.assertNotLastOwner(memberships, params.targetUserId)
      }

      await this.workosOrgService.removeOrganizationMembership(target.id)
      logger.info(
        {
          actor: params.actor.workosUserId,
          organizationId: params.organizationId,
          targetUserId: params.targetUserId,
        },
        "WorkosAuthzAdminService: removeMember"
      )
    })
  }

  private assertActorMayManage(actor: AdminActor, memberships: WorkosOrganizationMembership[]): void {
    if (actor.isPlatformAdmin) return
    const actorMembership = memberships.find((m) => m.userId === actor.workosUserId)
    if (!actorMembership || !rolesGrant(actorMembership.roleSlugs, WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)) {
      throw new HttpError("Actor lacks members:write permission", {
        status: 403,
        code: "FORBIDDEN",
      })
    }
  }

  private assertActorMayTouchOwnership(actor: AdminActor, memberships: WorkosOrganizationMembership[]): void {
    if (actor.isPlatformAdmin) return
    const actorMembership = memberships.find((m) => m.userId === actor.workosUserId)
    if (!actorMembership || !rolesGrant(actorMembership.roleSlugs, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)) {
      throw new HttpError("Actor lacks workspace:owner permission", {
        status: 403,
        code: "OWNER_ACTION",
      })
    }
  }

  private assertNotSelfDemote(actor: AdminActor, targetUserId: string): void {
    if (actor.workosUserId === targetUserId) {
      throw new HttpError("Owners cannot demote or remove themselves; transfer ownership first", {
        status: 422,
        code: "SELF_DEMOTE",
      })
    }
  }

  private assertNotLastOwner(memberships: WorkosOrganizationMembership[], targetUserId: string): void {
    const remainingOwners = memberships.filter(
      (m) => m.userId !== targetUserId && rolesGrant(m.roleSlugs, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_OWNER)
    ).length
    if (remainingOwners === 0) {
      throw new HttpError("Cannot leave the workspace without an owner", {
        status: 422,
        code: "LAST_OWNER",
      })
    }
  }
}

function requireTargetMembership(
  memberships: WorkosOrganizationMembership[],
  targetUserId: string
): WorkosOrganizationMembership {
  const target = memberships.find((m) => m.userId === targetUserId)
  if (!target) {
    throw new HttpError("Target member not found", { status: 404, code: "NOT_FOUND" })
  }
  return target
}

function assertAssignableRole(slug: string): asserts slug is WorkspaceAssignableRole {
  if (!(WORKSPACE_ASSIGNABLE_ROLES as readonly string[]).includes(slug)) {
    throw new HttpError(`Workspace role is not assignable: ${slug}`, { status: 400, code: "INVALID_ROLE" })
  }
}
