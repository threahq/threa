import { describe, test, expect } from "bun:test"
import { TestClient, loginAs, createShadow, createWorkspace } from "../client"

describe("Invitation Shadows", () => {
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

  describe("Internal API", () => {
    test("POST /internal/invitation-shadows creates a shadow", async () => {
      const client = new TestClient()
      const res = await client.internalRequest("POST", "/internal/invitation-shadows", {
        id: "inv_test_create",
        workspaceId: "ws_test_1",
        email: "shadow@example.com",
        region: "local",
        expiresAt: futureDate,
      })
      expect(res.status).toBe(201)
    })

    test("POST /internal/invitation-shadows returns 401 without API key", async () => {
      const client = new TestClient()
      const res = await client.post("/internal/invitation-shadows", {
        id: "inv_no_auth",
        workspaceId: "ws_test_1",
        email: "noauth@example.com",
        region: "local",
        expiresAt: futureDate,
      })
      expect(res.status).toBe(401)
    })
  })

  describe("Explicit acceptance", () => {
    test("POST /api/invitations/:id/accept accepts a pending shadow", async () => {
      const owner = new TestClient()
      await loginAs(owner, "accept-owner@example.com", "Accept Owner")
      const ws = await createWorkspace(owner, "Accept WS")

      const invitee = new TestClient()
      const email = "accept-user@example.com"
      await createShadow(invitee, {
        id: "inv_accept_explicit",
        workspaceId: ws.id,
        email,
        region: "local",
        expiresAt: futureDate,
      })

      await loginAs(invitee, email, "Accept User")
      const acceptRes = await invitee.post<{ workspaceId: string }>("/api/invitations/inv_accept_explicit/accept")
      expect(acceptRes.status).toBe(200)
      expect(acceptRes.data.workspaceId).toBe(ws.id)

      // Workspace should now appear in list, invitation should be gone
      const listRes = await invitee.get<{
        workspaces: Array<{ id: string }>
        pendingInvitations: unknown[]
      }>("/api/workspaces")
      expect(listRes.status).toBe(200)
      expect(listRes.data.workspaces.some((w) => w.id === ws.id)).toBe(true)
      expect(listRes.data.pendingInvitations).toHaveLength(0)
    })
  })

  describe("Idempotency and replay safety", () => {
    test("second accept of same shadow is idempotent", async () => {
      const owner = new TestClient()
      await loginAs(owner, "idem-owner@example.com", "Idem Owner")
      const ws = await createWorkspace(owner, "Idem Workspace")

      const invitee = new TestClient()
      const email = "idempotent-accept@example.com"
      await createShadow(invitee, {
        id: "inv_idempotent",
        workspaceId: ws.id,
        email,
        region: "local",
        expiresAt: futureDate,
      })

      await loginAs(invitee, email, "Idem User")

      // First accept — succeeds
      const accept1 = await invitee.post<{ workspaceId: string }>("/api/invitations/inv_idempotent/accept")
      expect(accept1.status).toBe(200)
      expect(accept1.data.workspaceId).toBe(ws.id)

      // Second accept — idempotent, returns same workspaceId
      const accept2 = await invitee.post<{ workspaceId: string }>("/api/invitations/inv_idempotent/accept")
      expect(accept2.status).toBe(200)
      expect(accept2.data.workspaceId).toBe(ws.id)
    })

    test("revoking shadow after it was accepted has no effect on membership", async () => {
      const owner = new TestClient()
      await loginAs(owner, "revoke-after-owner@example.com", "Revoke Owner")
      const ws = await createWorkspace(owner, "Revoke After WS")

      const invitee = new TestClient()
      const email = "revoke-after@example.com"
      await createShadow(invitee, {
        id: "inv_revoke_after",
        workspaceId: ws.id,
        email,
        region: "local",
        expiresAt: futureDate,
      })

      await loginAs(invitee, email, "Revoke After")
      await invitee.post("/api/invitations/inv_revoke_after/accept")

      // Try to revoke the already-accepted shadow
      const revokeRes = await invitee.internalRequest("PATCH", "/internal/invitation-shadows/inv_revoke_after", {
        status: "revoked",
      })
      // Should return 404 — shadow is no longer in 'pending' state
      expect(revokeRes.status).toBe(404)

      // Workspace membership should still exist
      const wsRes = await invitee.get<{ workspaces: Array<{ id: string }> }>("/api/workspaces")
      expect(wsRes.status).toBe(200)
      expect(wsRes.data.workspaces.some((w) => w.id === ws.id)).toBe(true)
    })
  })
})
