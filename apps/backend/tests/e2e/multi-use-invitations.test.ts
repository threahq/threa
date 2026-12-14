import { describe, expect, test } from "bun:test"
import {
  THREA_CLIENT_HEADER,
  THREA_WEB_CLIENT,
  type CreateInvitationLinkResponse,
  type SendInvitationsResponse,
  type WorkspaceInvitation,
} from "@threahq/types"
import { createWorkspace, getWorkspaceBootstrap, loginAs, TestClient } from "../client"

const runId = crypto.randomUUID().slice(0, 8)

const WEB = { [THREA_CLIENT_HEADER]: THREA_WEB_CLIENT }

function web<T>(client: TestClient, method: string, path: string, body?: unknown) {
  return client.request<T>(method, `/api/v1${path}`, body, WEB)
}

describe("multi-use invitation API", () => {
  test("should create, claim, accept, inspect, edit, and revoke one link", async () => {
    const admin = new TestClient()
    await loginAs(admin, `invite-admin-${runId}@test.com`, "Invite Admin")
    const workspace = await createWorkspace(admin, `Invite API ${runId}`)

    const created = await web<{ data: CreateInvitationLinkResponse }>(
      admin,
      "POST",
      `/workspaces/${workspace.id}/invitations/links`,
      { role: "member", maxUses: null, expiresAt: null }
    )
    expect(created.status).toBe(201)
    expect(created.data.data.invitation).toMatchObject({
      workspaceId: workspace.id,
      kind: "link",
      email: null,
      maxUses: null,
      useCount: 0,
      expiresAt: null,
    })
    const link = created.data.data

    const pastExpiry = new Date(Date.now() - 1000).toISOString()
    expect(
      (
        await web(admin, "POST", `/workspaces/${workspace.id}/invitations/links`, {
          role: "member",
          expiresAt: pastExpiry,
        })
      ).status
    ).toBe(400)
    expect(
      (
        await web(admin, "PATCH", `/workspaces/${workspace.id}/invitations/${link.invitation.id}`, {
          expiresAt: pastExpiry,
        })
      ).status
    ).toBe(400)

    const updated = await web<{ data: WorkspaceInvitation }>(
      admin,
      "PATCH",
      `/workspaces/${workspace.id}/invitations/${link.invitation.id}`,
      { maxUses: 2, expiresAt: null }
    )
    expect(updated).toMatchObject({
      status: 200,
      data: { data: { id: link.invitation.id, maxUses: 2, useCount: 0, expiresAt: null } },
    })

    const email = `invite-joiner-${runId}@test.com`
    const claimed = await admin.internalRequest<{ ok: true; invitationId: string }>(
      "POST",
      "/internal/invitations/claim-link",
      { token: link.token, email }
    )
    expect(claimed).toMatchObject({ status: 200, data: { ok: true } })
    expect(claimed.data.invitationId).toMatch(/^inv_/)

    const accepted = await admin.internalRequest<{ workspaceId: string }>(
      "POST",
      `/internal/invitations/${claimed.data.invitationId}/accept`,
      { workosUserId: `workos_invite_joiner_${runId}`, email, name: "Invite Joiner" }
    )
    expect(accepted).toEqual(
      expect.objectContaining({ status: 200, data: { workspaceId: workspace.id, needsWorkosMembership: false } })
    )

    const listed = await web<{ data: WorkspaceInvitation[] }>(admin, "GET", `/workspaces/${workspace.id}/invitations`)
    expect(listed.status).toBe(200)
    expect(listed.data.data.find((invitation) => invitation.id === link.invitation.id)).toMatchObject({
      maxUses: 2,
      useCount: 1,
      expiresAt: null,
    })

    const revoked = await web(admin, "POST", `/workspaces/${workspace.id}/invitations/${link.invitation.id}/revoke`)
    expect(revoked.status).toBe(204)

    const editRevoked = await web(admin, "PATCH", `/workspaces/${workspace.id}/invitations/${link.invitation.id}`, {
      maxUses: 3,
    })
    expect(editRevoked).toMatchObject({ status: 409, data: { code: "INVITATION_NOT_EDITABLE" } })
  })

  test("should make the user a guest when an email invitation for the guest role is accepted", async () => {
    const admin = new TestClient()
    await loginAs(admin, `invite-guest-admin-${runId}@test.com`, "Invite Admin")
    const workspace = await createWorkspace(admin, `Invite guest ${runId}`)
    const email = `invite-guest-${runId}@test.com`

    const sent = await web<{ data: SendInvitationsResponse }>(
      admin,
      "POST",
      `/workspaces/${workspace.id}/invitations`,
      {
        emails: [email],
        role: "guest",
      }
    )
    const invitation = sent.data.data.sent[0]
    const accepted = await admin.internalRequest<{ workspaceId: string }>(
      "POST",
      `/internal/invitations/${invitation.id}/accept`,
      { workosUserId: `workos_invite_guest_${runId}`, email, name: "Invite Guest" }
    )
    const joined = (await getWorkspaceBootstrap(admin, workspace.id)).users.find((user) => user.email === email)

    expect({
      sent: sent.status,
      invitedAs: invitation.role,
      accepted: accepted.status,
      joinedAs: joined?.role,
    }).toEqual({
      sent: 201,
      invitedAs: "guest",
      accepted: 200,
      joinedAs: "guest",
    })
  })
})
