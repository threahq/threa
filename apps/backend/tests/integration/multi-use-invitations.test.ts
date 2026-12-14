import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { InvitationRepository } from "../../src/features/invitations/repository"
import { InvitationService, hashInvitationToken } from "../../src/features/invitations/service"
import { InvitationShadowSyncHandler } from "../../src/features/invitations/shadow-sync-outbox-handler"
import type { ControlPlaneClient } from "../../src/lib/control-plane-client"
import type { OutboxEvent } from "../../src/lib/outbox"
import { UserRepository, WorkspaceRepository, WorkspaceService } from "../../src/features/workspaces"
import { userId, workspaceId } from "../../src/lib/id"
import { setupIsolatedTestDatabase } from "./setup"

interface Fixture {
  pool: Pool
  cleanup: () => Promise<void>
  workspaceId: string
  inviterId: string
  service: InvitationService
}

async function createFixture(): Promise<Fixture> {
  const isolated = await setupIsolatedTestDatabase("multi_use_invites")
  const workspace = workspaceId()
  const inviter = userId()
  await WorkspaceRepository.insert(isolated.pool, {
    id: workspace,
    name: "Invite test workspace",
    slug: `invite-${workspace}`,
    createdBy: inviter,
  })
  await UserRepository.insert(isolated.pool, {
    id: inviter,
    workspaceId: workspace,
    workosUserId: `workos_${inviter}`,
    email: `${inviter.toLowerCase()}@example.com`,
    name: "Invite admin",
    role: "admin",
    slug: `invite-admin-${inviter}`,
  })
  return {
    pool: isolated.pool,
    cleanup: isolated.cleanup,
    workspaceId: workspace,
    inviterId: inviter,
    service: new InvitationService(isolated.pool, new WorkspaceService(isolated.pool, {} as never, {} as never)),
  }
}

async function claim(fixture: Fixture, token: string, email: string): Promise<string> {
  const result = await fixture.service.claimLinkByToken(token, email)
  if (!result.invitationId) throw new Error(`claim did not create a child for ${email}`)
  return result.invitationId
}

class TestShadowSyncHandler extends InvitationShadowSyncHandler {
  process(event: OutboxEvent) {
    return this.processEvent(event)
  }
}

function identity(index: number) {
  return {
    workosUserId: `workos_joiner_${index}`,
    email: `joiner-${index}@example.com`,
    name: `Joiner ${index}`,
  }
}

describe("multi-use invitation lifecycle", () => {
  let fixture: Fixture

  beforeAll(
    async () => {
      fixture = await createFixture()
    },
    { timeout: 120_000 }
  )

  afterAll(async () => {
    if (fixture) await fixture.cleanup()
  })

  test("caps unaccepted link claims and frees slots when a join completes", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: null,
      expiresAt: null,
    })
    const childIds: string[] = []
    for (let i = 0; i < 10; i++) {
      childIds.push(await claim(fixture, created.token, `cap-claim-${i}@example.com`))
    }

    await expect(fixture.service.claimLinkByToken(created.token, "cap-claim-over@example.com")).rejects.toMatchObject({
      code: "INVITATION_CLAIM_LIMIT",
    })
    await expect(fixture.service.claimLinkByToken(created.token, "cap-claim-3@example.com")).resolves.toMatchObject({
      invitationId: childIds[3],
    })

    await fixture.service.acceptInvitation(childIds[0], {
      workosUserId: "workos_cap_joiner",
      email: "cap-claim-0@example.com",
      name: "Cap Joiner",
    })
    await expect(fixture.service.claimLinkByToken(created.token, "cap-claim-over@example.com")).resolves.toMatchObject({
      invitationId: expect.any(String),
    })
  })

  test("should allow exactly two successful concurrent joins when maxUses is two", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 2,
      expiresAt: null,
    })
    const identities = [identity(1), identity(2), identity(3)]
    const children = await Promise.all(identities.map((candidate) => claim(fixture, created.token, candidate.email)))
    const results = await Promise.allSettled(
      children.map((childId, index) => fixture.service.acceptInvitation(childId, identities[index]))
    )

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(2)
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1)
    expect(
      (await InvitationRepository.findById(fixture.pool, fixture.workspaceId, created.invitation.id))?.useCount
    ).toBe(2)
  })

  test("should reject a limit below completed joins without changing the link", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 3,
      expiresAt: null,
    })
    const candidates = [identity(50), identity(51)]
    const children = await Promise.all(candidates.map((candidate) => claim(fixture, created.token, candidate.email)))
    await Promise.all(children.map((id, index) => fixture.service.acceptInvitation(id, candidates[index])))
    const before = await InvitationRepository.findById(fixture.pool, fixture.workspaceId, created.invitation.id)
    await expect(
      fixture.service.updateLink({
        workspaceId: fixture.workspaceId,
        invitationId: created.invitation.id,
        maxUses: 1,
      })
    ).resolves.toBeNull()
    expect(await InvitationRepository.findById(fixture.pool, fixture.workspaceId, created.invitation.id)).toEqual(
      before
    )
    expect(before).toMatchObject({ maxUses: 3, useCount: 2 })
  })

  test("should count one join when the same user accepts children from two links concurrently", async () => {
    const first = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 2,
      expiresAt: null,
    })
    const second = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 2,
      expiresAt: null,
    })
    const candidate = identity(30)
    const [firstChild, secondChild] = await Promise.all([
      claim(fixture, first.token, candidate.email),
      claim(fixture, second.token, candidate.email),
    ])

    await Promise.all([
      fixture.service.acceptInvitation(firstChild, candidate),
      fixture.service.acceptInvitation(secondChild, candidate),
    ])
    const [firstRoot, secondRoot] = await Promise.all([
      InvitationRepository.findById(fixture.pool, fixture.workspaceId, first.invitation.id),
      InvitationRepository.findById(fixture.pool, fixture.workspaceId, second.invitation.id),
    ])
    expect((firstRoot?.useCount ?? 0) + (secondRoot?.useCount ?? 0)).toBe(1)
  })

  test("should serialize simultaneous accept, revoke, and edit without partial capacity state", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 1,
      expiresAt: null,
    })
    const candidate = identity(40)
    const childId = await claim(fixture, created.token, candidate.email)

    const [acceptResult, revokeResult] = await Promise.allSettled([
      fixture.service.acceptInvitation(childId, candidate),
      fixture.service.revokeInvitation(created.invitation.id, fixture.workspaceId),
      fixture.service.updateLink({
        workspaceId: fixture.workspaceId,
        invitationId: created.invitation.id,
        maxUses: 2,
      }),
    ])

    expect(revokeResult).toEqual({ status: "fulfilled", value: true })
    const [parent, acceptedChild] = await Promise.all([
      InvitationRepository.findById(fixture.pool, fixture.workspaceId, created.invitation.id),
      InvitationRepository.findById(fixture.pool, fixture.workspaceId, childId),
    ])
    expect(parent?.status).toBe("revoked")
    if (acceptResult.status === "fulfilled") {
      expect(acceptResult.value).toEqual({
        workspaceId: fixture.workspaceId,
        needsWorkosMembership: false,
      })
      expect(parent?.useCount).toBe(1)
      expect(acceptedChild?.status).toBe("accepted")
    } else {
      expect(acceptResult.reason).toMatchObject({ code: "INVITATION_REVOKED" })
      expect(parent?.useCount).toBe(0)
      expect(acceptedChild?.status).toBe("pending")
    }
  })

  test("should keep the token hash off link-created events and still shadow-sync it from the row", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 2,
      expiresAt: null,
    })
    await fixture.service.updateLink({
      workspaceId: fixture.workspaceId,
      invitationId: created.invitation.id,
      maxUses: 3,
    })
    const events = await fixture.pool.query<{ id: string; payload: Record<string, unknown> }>(
      `SELECT id, payload FROM outbox
       WHERE event_type = 'invitation:link-created' AND payload->>'invitationId' = $1 ORDER BY id`,
      [created.invitation.id]
    )
    expect(events.rows).toHaveLength(2)
    for (const row of events.rows) expect(row.payload).not.toHaveProperty("tokenHash")

    const calls: Array<{ tokenHash: string | null }> = []
    const handler = new TestShadowSyncHandler(
      fixture.pool,
      {
        createInvitationShadow: async (params: { tokenHash: string | null }) => calls.push(params),
      } as unknown as ControlPlaneClient,
      "local"
    )
    await handler.process({
      id: BigInt(events.rows[0].id),
      eventType: "invitation:link-created",
      createdAt: new Date(),
      payload: events.rows[0].payload,
    } as OutboxEvent)

    expect(calls).toEqual([expect.objectContaining({ tokenHash: hashInvitationToken(created.token) })])
  })

  test("should send accepted identity with the current parent snapshot after reordered revocation", async () => {
    const created = await fixture.service.createLink({
      workspaceId: fixture.workspaceId,
      invitedBy: fixture.inviterId,
      role: "member",
      note: null,
      maxUses: 2,
      expiresAt: null,
    })
    const email = "accepted-ack@example.com"
    const childId = await claim(fixture, created.token, email)
    await fixture.service.acceptInvitation(childId, {
      workosUserId: "workos_accepted_ack",
      email,
      name: "Accepted Ack",
    })
    await fixture.service.revokeInvitation(created.invitation.id, fixture.workspaceId)
    const calls: unknown[] = []
    const handler = new TestShadowSyncHandler(
      fixture.pool,
      { acknowledgeInvitationAccepted: async (params: unknown) => calls.push(params) } as unknown as ControlPlaneClient,
      "local"
    )

    await handler.process({
      id: 3n,
      eventType: "invitation:accepted",
      createdAt: new Date(),
      payload: {
        workspaceId: fixture.workspaceId,
        invitationId: childId,
        email,
        workosUserId: "workos_accepted_ack",
        userName: "Accepted Ack",
      },
    } as OutboxEvent)

    expect(calls).toEqual([
      {
        invitationId: childId,
        workspaceId: fixture.workspaceId,
        email,
        workosUserId: "workos_accepted_ack",
        needsWorkosMembership: false,
        parentInvitationId: created.invitation.id,
        expiresAt: null,
        maxUses: 2,
        useCount: 1,
        revision: 3,
        status: "revoked",
      },
    ])

    await expect(
      handler.process({
        id: 4n,
        eventType: "invitation:accepted",
        createdAt: new Date(),
        payload: {
          workspaceId: fixture.workspaceId,
          invitationId: childId,
          email,
          workosUserId: "workos_pending_attacker",
          userName: "Pending Attacker",
        },
      } as OutboxEvent)
    ).rejects.toThrow("acceptance identity does not match accepted delivery")
    expect(calls).toHaveLength(1)
  })
})
