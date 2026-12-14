import type { Pool } from "pg"
import type { WorkspaceAssignableRole, WorkspacePermissionSlug } from "@threahq/types"
import type { ApprovalConsumer } from "../public-api"
import { resolveSessionPermissions } from "../workspace-authz"
import { HttpError } from "../../lib/errors"
import type { ControlPlaneClient } from "../../lib/control-plane-client"
import { UserRepository, isClaimedUser, type ClaimedUser } from "../workspaces"

interface Dependencies {
  pool: Pool
  controlPlaneClient: ControlPlaneClient | null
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
