import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import type { Pool } from "pg"
import type { ControlPlaneClient } from "../../lib/control-plane-client"
import { UserRepository, type ClaimedUser } from "../workspaces"
import { WorkspaceMemberService } from "./service"

function createControlPlaneClientStub() {
  return {
    changeWorkspaceMemberRole: mock(async () => undefined),
    removeWorkspaceMember: mock(async () => undefined),
  } as unknown as ControlPlaneClient & {
    changeWorkspaceMemberRole: ReturnType<typeof mock>
    removeWorkspaceMember: ReturnType<typeof mock>
  }
}

const target = {
  id: "usr_target",
  workspaceId: "ws_1",
  workosUserId: "workos_target",
  email: "target@example.com",
  role: "member" as const,
  slug: "target",
  name: "Target User",
  description: null,
  avatarUrl: null,
  timezone: null,
  locale: null,
  pronouns: null,
  phone: null,
  githubUsername: null,
  statusEmoji: null,
  statusText: null,
  statusExpiresAt: null,
  statusPausesNotifications: false,
  notificationsPausedUntil: null,
  notificationsPausedIndefinitely: false,
  setupCompleted: true,
  joinedAt: new Date(),
  originWorkspaceId: null,
} satisfies ClaimedUser

describe("WorkspaceMemberService", () => {
  afterEach(() => {
    mock.restore()
  })

  test("should forward a role change to the control plane by the target's and actor's WorkOS ids", async () => {
    const controlPlaneClient = createControlPlaneClientStub()
    const service = new WorkspaceMemberService({ pool: {} as Pool, controlPlaneClient, streamService: {} as never })

    await service.changeRole({
      workspaceId: "ws_1",
      actorWorkosUserId: "workos_caller",
      target,
      roleSlug: WORKSPACE_ROLE_SLUGS.ADMIN,
    })

    expect(controlPlaneClient.changeWorkspaceMemberRole.mock.calls[0][0]).toEqual({
      workspaceId: "ws_1",
      targetUserId: "workos_target",
      actorWorkosUserId: "workos_caller",
      roleSlug: WORKSPACE_ROLE_SLUGS.ADMIN,
    })
  })

  test("should leave an approval unconsumed when the control plane refuses the change", async () => {
    const controlPlaneClient = createControlPlaneClientStub()
    controlPlaneClient.changeWorkspaceMemberRole.mockImplementation(async () => {
      throw new Error("control plane unavailable")
    })
    controlPlaneClient.removeWorkspaceMember.mockImplementation(async () => {
      throw new Error("control plane unavailable")
    })
    const consumeApproval = mock(async () => undefined)
    const service = new WorkspaceMemberService({ pool: {} as Pool, controlPlaneClient, streamService: {} as never })
    const change = { workspaceId: "ws_1", actorWorkosUserId: "workos_caller", target }

    await expect(
      service.changeRole({ ...change, roleSlug: WORKSPACE_ROLE_SLUGS.ADMIN }, consumeApproval)
    ).rejects.toThrow("control plane unavailable")
    await expect(service.remove(change, consumeApproval)).rejects.toThrow("control plane unavailable")

    expect(consumeApproval).not.toHaveBeenCalled()
  })

  test("should consume the approval on the pool only after the control plane accepts the change", async () => {
    const order: string[] = []
    const controlPlaneClient = createControlPlaneClientStub()
    controlPlaneClient.removeWorkspaceMember.mockImplementation(async () => {
      order.push("control-plane")
    })
    const pool = {} as Pool
    const consumeApproval = mock(async (querier: unknown) => {
      expect(querier).toBe(pool)
      order.push("consume")
    })
    const service = new WorkspaceMemberService({ pool, controlPlaneClient, streamService: {} as never })

    await service.remove({ workspaceId: "ws_1", actorWorkosUserId: "workos_caller", target }, consumeApproval)

    expect(order).toEqual(["control-plane", "consume"])
  })

  test("should resolve a target with 404 when the user is not in the workspace", async () => {
    spyOn(UserRepository, "findById").mockResolvedValue(null)
    const service = new WorkspaceMemberService({
      pool: {} as Pool,
      controlPlaneClient: createControlPlaneClientStub(),
      streamService: {} as never,
    })

    await expect(service.resolveTarget("ws_1", "usr_unknown")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    })
  })

  test("should resolve a target with 409 USER_UNCLAIMED when the user has not claimed an account", async () => {
    spyOn(UserRepository, "findById").mockResolvedValue({ ...target, workosUserId: null, email: null })
    const service = new WorkspaceMemberService({
      pool: {} as Pool,
      controlPlaneClient: createControlPlaneClientStub(),
      streamService: {} as never,
    })

    await expect(service.resolveTarget("ws_1", "usr_target")).rejects.toMatchObject({
      status: 409,
      code: "USER_UNCLAIMED",
    })
  })

  test("should resolve a target with 503 when no control plane is configured, before looking the user up", async () => {
    const findById = spyOn(UserRepository, "findById").mockResolvedValue(target)
    const service = new WorkspaceMemberService({
      pool: {} as Pool,
      controlPlaneClient: null,
      streamService: {} as never,
    })

    await expect(service.resolveTarget("ws_1", "usr_target")).rejects.toMatchObject({
      status: 503,
      code: "CONTROL_PLANE_UNAVAILABLE",
    })
    expect(findById).not.toHaveBeenCalled()
  })
})
