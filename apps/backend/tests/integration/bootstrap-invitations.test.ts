import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { WorkspaceBootstrap } from "@threahq/types"
import { InvitationRepository } from "../../src/features/invitations"
import { TestClient, createWorkspace, getUserId, loginAs } from "../client"
import { createTestServerPool } from "./setup"

const runId = Math.random().toString(36).slice(2, 8)

describe("workspace bootstrap invitations", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("lists an invitation link to an admin without its token hash", async () => {
    const owner = new TestClient()
    const login = await loginAs(owner, `bootstrap-invites-${runId}@test.com`, "Bootstrap Invites")
    const workspaceId = (await createWorkspace(owner, `Bootstrap invites ${runId}`)).id
    const invitationId = `inv_bootstrap_${runId}`
    await InvitationRepository.insertLink(pool, {
      id: invitationId,
      workspaceId,
      role: "member",
      invitedBy: await getUserId(owner, workspaceId, login.id),
      tokenHash: `synthetic-token-hash-${runId}`,
      note: null,
      expiresAt: null,
      maxUses: null,
    })

    const { status, data } = await owner.get<{ data: WorkspaceBootstrap }>(`/api/workspaces/${workspaceId}/bootstrap`)
    const listed = data.data.invitations?.find((invitation) => invitation.id === invitationId)

    expect({ status, listed: !!listed, tokenHash: listed && "tokenHash" in listed }).toEqual({
      status: 200,
      listed: true,
      tokenHash: false,
    })
  })
})
