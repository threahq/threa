import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { Pool } from "pg"
import { InvitationShadowRepository } from "../../src/features/invitation-shadows"
import { TestClient, createWorkspace, loginAs } from "../client"

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex")

async function readShadow(id: string) {
  const pool = new Pool({
    connectionString:
      process.env.TEST_DATABASE_URL || "postgresql://threa:threa@localhost:5454/threa_control_plane_test",
  })
  try {
    return await InvitationShadowRepository.findById(pool, id)
  } finally {
    await pool.end()
  }
}

describe("multi-use invitation shadow protocol", () => {
  test("reconciles accepted membership through the internal protocol after parent revocation", async () => {
    const owner = new TestClient()
    await loginAs(owner, "cp-recovery-owner@example.com", "CP Recovery Owner")
    const workspace = await createWorkspace(owner, "CP Accepted Recovery")
    const invitee = new TestClient()
    const user = await loginAs(invitee, "cp-recovery@example.com", "CP Recovery")

    await owner.internalRequest("POST", "/internal/invitation-shadows", {
      id: "inv_cp_recovery_parent",
      workspaceId: workspace.id,
      region: "local",
      kind: "link",
      email: null,
      tokenHash: tokenHash("cp-recovery-token"),
      roleSlug: "member",
      expiresAt: null,
      maxUses: 2,
      useCount: 0,
      revision: 1,
      status: "pending",
    })
    await owner.internalRequest("POST", "/internal/invitation-shadows/inv_cp_recovery_parent/claim", {
      childInvitationId: "inv_cp_recovery_child",
      email: user.email,
      expiresAt: null,
      maxUses: 2,
      useCount: 0,
      revision: 1,
    })
    const revoked = await owner.internalRequest("PATCH", "/internal/invitation-shadows/inv_cp_recovery_parent", {
      expiresAt: null,
      maxUses: 2,
      useCount: 1,
      revision: 2,
      status: "revoked",
    })
    expect(revoked.status).toBe(200)
    expect(await readShadow("inv_cp_recovery_parent")).toMatchObject({
      expires_at: null,
      max_uses: 2,
      use_count: 1,
      revision: 2,
      status: "revoked",
    })
    const accepted = await owner.internalRequest(
      "POST",
      "/internal/invitation-shadows/inv_cp_recovery_child/accepted",
      {
        workspaceId: workspace.id,
        email: user.email,
        workosUserId: user.id,
        parentInvitationId: "inv_cp_recovery_parent",
        expiresAt: null,
        maxUses: 2,
        useCount: 1,
        revision: 2,
        status: "revoked",
      }
    )

    expect(accepted.status).toBe(200)
    const listed = await invitee.get<{ workspaces: Array<{ id: string }>; pendingInvitations: unknown[] }>(
      "/api/workspaces"
    )
    expect(listed.data.workspaces).toContainEqual(expect.objectContaining({ id: workspace.id }))
    expect(listed.data.pendingInvitations).toEqual([])
  })
})
