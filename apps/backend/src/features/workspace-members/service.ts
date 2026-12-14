import type { Pool } from "pg"
import {
  AGENT_APPROVAL_NAMES_MAX,
  type NamedSample,
  type WorkspaceAssignableRole,
  type WorkspacePermissionSlug,
} from "@threahq/types"
import type { ApprovalConsumer } from "../public-api"
import { resolveSessionPermissions } from "../workspace-authz"
import { HttpError } from "../../lib/errors"
import type { ControlPlaneClient } from "../../lib/control-plane-client"
import { UserRepository, isClaimedUser, type ClaimedUser } from "../workspaces"
import { UserApiKeyRepository } from "../user-api-keys"
import { MessageRepository } from "../messaging"
import type { StreamService } from "../streams"

interface Dependencies {
  pool: Pool
  controlPlaneClient: ControlPlaneClient | null
  streamService: StreamService
}

export interface RemovalImpact {
  revokedKeys: NamedSample
  messageCount: number
  channelCount: number
  dmCount: number
}

interface MemberChange {
  workspaceId: string
  actorWorkosUserId: string
  target: ClaimedUser
}

export class WorkspaceMemberService {
  constructor(private readonly deps: Dependencies) {}

  async resolveTarget(workspaceId: string, userId: string): Promise<ClaimedUser> {
    this.controlPlane()
    const user = await UserRepository.findById(this.deps.pool, workspaceId, userId)
    if (!user) {
      throw new HttpError("User not found in workspace", { status: 404, code: "NOT_FOUND" })
    }
    if (!isClaimedUser(user)) {
      throw new HttpError("User has not claimed their account", { status: 409, code: "USER_UNCLAIMED" })
    }
    return user
  }

  async removalImpact(workspaceId: string, target: ClaimedUser): Promise<RemovalImpact> {
    const now = Date.now()
    const [keys, messageCount, participation] = await Promise.all([
      UserApiKeyRepository.listByUser(this.deps.pool, workspaceId, target.id),
      MessageRepository.countByAuthor(this.deps.pool, workspaceId, target.id),
      this.deps.streamService.countParticipationByType(workspaceId, target.id),
    ])
    const liveKeys = keys.filter((key) => !key.revokedAt && (!key.expiresAt || key.expiresAt.getTime() > now))
    return {
      revokedKeys: {
        names: liveKeys.slice(0, AGENT_APPROVAL_NAMES_MAX).map((key) => key.name),
        count: liveKeys.length,
      },
      messageCount,
      channelCount: participation.channels,
      dmCount: participation.dms,
    }
  }

  async currentPermissions(workspaceId: string, target: ClaimedUser): Promise<WorkspacePermissionSlug[]> {
    return (await resolveSessionPermissions(this.deps.pool, workspaceId, target)) ?? []
  }

  async changeRole(
    params: MemberChange & { roleSlug: WorkspaceAssignableRole },
    consumeApproval?: ApprovalConsumer
  ): Promise<void> {
    const cp = this.controlPlane()
    await this.consumingApprovalOnSuccess(consumeApproval, () =>
      cp.changeWorkspaceMemberRole({
        workspaceId: params.workspaceId,
        targetUserId: params.target.workosUserId,
        actorWorkosUserId: params.actorWorkosUserId,
        roleSlug: params.roleSlug,
      })
    )
  }

  async remove(params: MemberChange, consumeApproval?: ApprovalConsumer): Promise<void> {
    const cp = this.controlPlane()
    await this.consumingApprovalOnSuccess(consumeApproval, () =>
      cp.removeWorkspaceMember({
        workspaceId: params.workspaceId,
        targetUserId: params.target.workosUserId,
        actorWorkosUserId: params.actorWorkosUserId,
      })
    )
  }

  private async consumingApprovalOnSuccess(
    consumeApproval: ApprovalConsumer | undefined,
    change: () => Promise<void>
  ): Promise<void> {
    await change()
    await consumeApproval?.(this.deps.pool)
  }

  private controlPlane(): ControlPlaneClient {
    if (!this.deps.controlPlaneClient) {
      throw new HttpError("Control plane is not configured for this regional backend", {
        status: 503,
        code: "CONTROL_PLANE_UNAVAILABLE",
      })
    }
    return this.deps.controlPlaneClient
  }
}
