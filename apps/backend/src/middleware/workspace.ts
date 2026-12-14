import type { Request, Response, NextFunction } from "express"
import type { Pool } from "pg"
import { displayNameFromWorkos, logger } from "@threahq/backend-common"
import { WORKSPACE_ROLE_SLUGS, type WorkspacePermissionSlug } from "@threahq/types"
import {
  UserRepository,
  isClaimedUser,
  type ClaimedUser,
  type User,
  type WorkspaceService,
} from "../features/workspaces"
import { resolveSessionPermissions } from "../features/workspace-authz"
import type { ControlPlaneClient } from "../lib/control-plane-client"
import { safeErrorCode } from "../lib/errors"

declare global {
  namespace Express {
    interface Request {
      workspaceId?: string
      user?: ClaimedUser
      sessionPermissions?: ReadonlySet<WorkspacePermissionSlug>
    }
  }
}

interface Dependencies {
  pool: Pool
  workspaceService: WorkspaceService
  controlPlaneClient: ControlPlaneClient | null
}

export function createWorkspaceUserMiddleware({ pool, workspaceService, controlPlaneClient }: Dependencies) {
  return async function workspaceUserMiddleware(req: Request, res: Response, next: NextFunction) {
    const { workspaceId } = req.params

    if (!workspaceId) {
      return next()
    }

    const workosUserId = req.workosUserId
    if (!workosUserId) {
      return res.status(401).json({ error: "Not authenticated" })
    }

    const access = await UserRepository.findWorkspaceUserAccess(pool, workspaceId, workosUserId)
    if (!access.workspaceExists) {
      return res.status(404).json({ error: "Workspace not found" })
    }

    let user = access.user
    if (!user) {
      user = await selfHealMissingUser({
        workspaceService,
        controlPlaneClient,
        workspaceId,
        workosUserId,
        authUser: req.authUser,
      })
    }

    const permissions = user && isClaimedUser(user) ? await resolveSessionPermissions(pool, workspaceId, user) : null
    if (!user || !isClaimedUser(user) || !permissions) {
      return res.status(403).json({ error: "Not a user in this workspace" })
    }

    req.workspaceId = workspaceId
    req.user = user
    req.sessionPermissions = new Set(permissions)
    next()
  }
}

async function selfHealMissingUser(params: {
  workspaceService: WorkspaceService
  controlPlaneClient: ControlPlaneClient | null
  workspaceId: string
  workosUserId: string
  authUser: Request["authUser"]
}): Promise<User | null> {
  const { workspaceService, controlPlaneClient, workspaceId, workosUserId, authUser } = params

  if (!authUser || !controlPlaneClient) {
    return null
  }

  let member: boolean
  try {
    const result = await controlPlaneClient.getWorkspaceMembership({ workspaceId, workosUserId })
    member = result.member
  } catch (error) {
    logger.error(
      { errorCode: safeErrorCode(error) },
      "Self-heal aborted: could not confirm workspace membership with control plane"
    )
    return null
  }

  if (!member) {
    return null
  }

  const user = await workspaceService.ensureUserProvisioned({
    workspaceId,
    workosUserId,
    email: authUser.email,
    emailVerified: authUser.emailVerified,
    name: displayNameFromWorkos(authUser),
    role: WORKSPACE_ROLE_SLUGS.MEMBER,
  })
  logger.info("Self-healed missing regional user from control plane")
  return user
}
