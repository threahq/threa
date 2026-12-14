import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import {
  THREA_APPROVAL_HEADER,
  THREA_CLIENT_HEADER,
  THREA_WEB_CLIENT,
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
  isApiKeyAdminScope,
  permissionsForRole,
} from "@threahq/types"
import { TestClient, createUserKey, createWorkspace, getUserId, joinWorkspace, loginAs } from "../client"
import { createTestServerPool } from "./setup"
import { createApprovalGate, createMemberPublicApiHandlers } from "../../src/features/public-api"
import { StreamService } from "../../src/features/streams"
import { DecisionService } from "../../src/features/decisions"
import { InvitationService } from "../../src/features/invitations"
import { WorkspaceMemberService } from "../../src/features/workspace-members"
import { UserRepository, WorkspaceRepository, type ClaimedUser } from "../../src/features/workspaces"
import type { ControlPlaneClient } from "../../src/lib/control-plane-client"

const runId = Math.random().toString(36).slice(2, 8)
let seedCount = 0

const WEB = { [THREA_CLIENT_HEADER]: THREA_WEB_CLIENT }

interface ApprovalRequiredError {
  status: number
  code: string
  details: { approvalId: string }
}

describe("public API member management", () => {
  let pool: Pool
  let controlPlane: {
    changeWorkspaceMemberRole: ReturnType<typeof mock>
    removeWorkspaceMember: ReturnType<typeof mock>
  }
  let handlers: ReturnType<typeof createMemberPublicApiHandlers>

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(() => {
    controlPlane = {
      changeWorkspaceMemberRole: mock(async () => undefined),
      removeWorkspaceMember: mock(async () => undefined),
    }
    handlers = createMemberPublicApiHandlers({
      invitationService: {} as InvitationService,
      workspaceMemberService: new WorkspaceMemberService({
        pool,
        controlPlaneClient: controlPlane as unknown as ControlPlaneClient,
        streamService: new StreamService(pool),
      }),
      approvalGate: createApprovalGate({
        decisionService: new DecisionService({
          pool,
          botChannelService: { isStreamActionableForBot: async () => false },
        }),
        workspaceService: { getWorkspaceById: (id) => WorkspaceRepository.findById(pool, id) },
      }),
    })
  })

  async function seed() {
    seedCount += 1
    const ownerClient = new TestClient()
    const owner = await loginAs(ownerClient, `members-owner-${seedCount}-${runId}@test.com`, `Owner ${seedCount}`)
    const workspace = await createWorkspace(ownerClient, `Members ${seedCount} ${runId}`)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, owner.id]
    )
    const bobClient = new TestClient()
    const bob = await loginAs(bobClient, `members-bob-${seedCount}-${runId}@test.com`, `Bob ${seedCount}`)
    await joinWorkspace(bobClient, workspace.id, "member")

    const key = await createUserKey(ownerClient, workspace.id, {
      name: "laptop",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    })

    const ownerUser = (await UserRepository.findById(
      pool,
      workspace.id,
      await getUserId(ownerClient, workspace.id, owner.id)
    )) as ClaimedUser
    return {
      ownerClient,
      ownerUser,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      bob: { id: await getUserId(ownerClient, workspace.id, bob.id), workosUserId: bob.id, name: `Bob ${seedCount}` },
      key,
    }
  }

  type Seeded = Awaited<ReturnType<typeof seed>>

  function keyReq(seeded: Seeded, req: { params: Record<string, string>; body?: unknown; token?: string }): Request {
    return {
      workspaceId: seeded.workspaceId,
      userApiKey: {
        id: seeded.key.id,
        workspaceId: seeded.workspaceId,
        userId: seeded.ownerUser.id,
        name: "laptop",
        scopes: new Set([WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE]),
      },
      user: seeded.ownerUser,
      params: req.params,
      query: {},
      body: req.body ?? {},
      headers: req.token ? { [THREA_APPROVAL_HEADER.toLowerCase()]: req.token } : {},
    } as unknown as Request
  }

  function sessionReq(seeded: Seeded, req: { params: Record<string, string>; body?: unknown }): Request {
    return {
      workspaceId: seeded.workspaceId,
      sessionPermissions: new Set([WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE]),
      user: seeded.ownerUser,
      params: req.params,
      query: {},
      body: req.body ?? {},
      headers: {},
    } as unknown as Request
  }

  async function call(handler: (req: Request, res: Response) => Promise<void>, req: Request): Promise<number> {
    let status = 200
    const res = {
      status(code: number) {
        status = code
        return res
      },
      end() {
        return res
      },
    } as unknown as Response
    await handler(req, res)
    return status
  }

  async function approvalRequired(promise: Promise<unknown>): Promise<string> {
    const error = (await promise.then(
      () => null,
      (err: unknown) => err
    )) as ApprovalRequiredError | null
    expect({ status: error?.status, code: error?.code }).toEqual({ status: 403, code: "APPROVAL_REQUIRED" })
    return error!.details.approvalId
  }

  async function cardTitle(workspaceId: string, approvalId: string): Promise<string> {
    const { rows } = await pool.query<{ title: string }>(
      "SELECT title FROM decision_requests WHERE workspace_id = $1 AND id = $2",
      [workspaceId, approvalId]
    )
    return rows[0]!.title
  }

  async function cardApproval(workspaceId: string, approvalId: string): Promise<unknown> {
    const { rows } = await pool.query<{ approval: unknown }>(
      `SELECT payload->'approval' AS approval FROM stream_events
       WHERE workspace_id = $1 AND event_type = 'decision:requested' AND payload->>'decisionId' = $2`,
      [workspaceId, approvalId]
    )
    return rows[0]!.approval
  }

  async function approve(seeded: Seeded, approvalId: string): Promise<string> {
    const answered = await seeded.ownerClient.post(
      `/api/workspaces/${seeded.workspaceId}/decisions/${approvalId}/resolve`,
      { optionId: "approve", version: 1 }
    )
    expect(answered.status).toBe(200)
    const polled = await new TestClient().request<{ data: { token: string } }>(
      "GET",
      `/api/v1/workspaces/${seeded.workspaceId}/approvals/${approvalId}`,
      undefined,
      { Authorization: `Bearer ${seeded.key.value}` }
    )
    return polled.data.data.token
  }

  test("should ask a human before a user key removes a member, then remove them once with the approval", async () => {
    const seeded = await seed()
    const params = { userId: seeded.bob.id }

    const approvalId = await approvalRequired(call(handlers.removeMember, keyReq(seeded, { params })))
    expect(controlPlane.removeWorkspaceMember).not.toHaveBeenCalled()
    expect({
      title: await cardTitle(seeded.workspaceId, approvalId),
      approval: await cardApproval(seeded.workspaceId, approvalId),
    }).toEqual({
      title: `Your agent (key "laptop") wants to remove ${seeded.bob.name} from "${seeded.workspaceName}"`,
      approval: {
        requesterKeyName: "laptop",
        subject: {
          kind: "removeMember",
          member: { userId: seeded.bob.id, name: seeded.bob.name },
          revokedKeys: { names: [], count: 0 },
          messageCount: 0,
          channelCount: 0,
          dmCount: 0,
        },
      },
    })

    const token = await approve(seeded, approvalId)
    const removed = await call(handlers.removeMember, keyReq(seeded, { params, token }))

    expect({ removed, calls: controlPlane.removeWorkspaceMember.mock.calls }).toEqual({
      removed: 204,
      calls: [
        [
          {
            workspaceId: seeded.workspaceId,
            targetUserId: seeded.bob.workosUserId,
            actorWorkosUserId: seeded.ownerUser.workosUserId,
          },
        ],
      ],
    })
    await expect(call(handlers.removeMember, keyReq(seeded, { params, token }))).rejects.toMatchObject({
      status: 403,
      code: "APPROVAL_INVALID",
    })
  })

  test("should ask a human before a user key makes someone an admin, but not before making them a member", async () => {
    const seeded = await seed()
    const params = { userId: seeded.bob.id }

    const approvalId = await approvalRequired(
      call(handlers.changeMemberRole, keyReq(seeded, { params, body: { role: WORKSPACE_ROLE_SLUGS.ADMIN } }))
    )
    const title = await cardTitle(seeded.workspaceId, approvalId)
    const approval = await cardApproval(seeded.workspaceId, approvalId)
    const demoted = await call(
      handlers.changeMemberRole,
      keyReq(seeded, { params, body: { role: WORKSPACE_ROLE_SLUGS.MEMBER } })
    )

    expect({ title, approval, demoted, calls: controlPlane.changeWorkspaceMemberRole.mock.calls }).toEqual({
      title: `Your agent (key "laptop") wants to make ${seeded.bob.name} an admin of "${seeded.workspaceName}"`,
      approval: {
        requesterKeyName: "laptop",
        subject: {
          kind: "changeMemberRole",
          member: { userId: seeded.bob.id, name: seeded.bob.name },
          fromRole: "member",
          toRole: "admin",
          gainedScopes: permissionsForRole("admin").filter(
            (scope) => isApiKeyAdminScope(scope) && !permissionsForRole("member").includes(scope)
          ),
        },
      },
      demoted: 204,
      calls: [
        [
          {
            workspaceId: seeded.workspaceId,
            targetUserId: seeded.bob.workosUserId,
            actorWorkosUserId: seeded.ownerUser.workosUserId,
            roleSlug: WORKSPACE_ROLE_SLUGS.MEMBER,
          },
        ],
      ],
    })
  })

  test("should ask a human before a user key demotes an admin", async () => {
    const seeded = await seed()
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{admin}', 'active', now())
       ON CONFLICT (workspace_id, workos_user_id) DO UPDATE SET role_slugs = '{admin}', status = 'active'`,
      [seeded.workspaceId, seeded.bob.workosUserId]
    )

    const approvalId = await approvalRequired(
      call(
        handlers.changeMemberRole,
        keyReq(seeded, { params: { userId: seeded.bob.id }, body: { role: WORKSPACE_ROLE_SLUGS.MEMBER } })
      )
    )

    expect({
      title: await cardTitle(seeded.workspaceId, approvalId),
      subject: ((await cardApproval(seeded.workspaceId, approvalId)) as { subject: unknown }).subject,
      calls: controlPlane.changeWorkspaceMemberRole.mock.calls,
    }).toEqual({
      title: `Your agent (key "laptop") wants to change ${seeded.bob.name} from admin to member in "${seeded.workspaceName}"`,
      subject: {
        kind: "changeMemberRole",
        member: { userId: seeded.bob.id, name: seeded.bob.name },
        fromRole: "admin",
        toRole: "member",
        gainedScopes: [],
      },
      calls: [],
    })
  })

  test("should not ask a browser session for approval to remove a member or make them an owner", async () => {
    const seeded = await seed()
    const params = { userId: seeded.bob.id }

    const promoted = await call(
      handlers.changeMemberRole,
      sessionReq(seeded, { params, body: { role: WORKSPACE_ROLE_SLUGS.OWNER } })
    )
    const removed = await call(handlers.removeMember, sessionReq(seeded, { params }))

    expect({
      promoted,
      removed,
      roleCalls: controlPlane.changeWorkspaceMemberRole.mock.calls.length,
      removeCalls: controlPlane.removeWorkspaceMember.mock.calls.length,
    }).toEqual({ promoted: 204, removed: 204, roleCalls: 1, removeCalls: 1 })
  })

  test("should refuse the guest role, which a role change cannot assign", async () => {
    const seeded = await seed()

    await expect(
      call(
        handlers.changeMemberRole,
        sessionReq(seeded, { params: { userId: seeded.bob.id }, body: { role: WORKSPACE_ROLE_SLUGS.GUEST } })
      )
    ).rejects.toMatchObject({ status: 400 })
    expect(controlPlane.changeWorkspaceMemberRole).not.toHaveBeenCalled()
  })

  function invite(seeded: Seeded, body: { emails: string[]; role?: string }, headers: Record<string, string>) {
    return new TestClient().request<{ data: { sent: Array<{ email: string; role: string }> } } & ApprovalRequiredError>(
      "POST",
      `/api/v1/workspaces/${seeded.workspaceId}/invitations`,
      body,
      headers
    )
  }

  async function invitedEmails(workspaceId: string): Promise<string[]> {
    const { rows } = await pool.query<{ email: string }>(
      "SELECT email FROM workspace_invitations WHERE workspace_id = $1 ORDER BY email",
      [workspaceId]
    )
    return rows.map((row) => row.email)
  }

  test("should ask a human before a user key invites people as admin, then invite them with the approval", async () => {
    const seeded = await seed()
    const emails = [`members-a-${seedCount}-${runId}@test.com`, `members-b-${seedCount}-${runId}@test.com`]
    const body = { emails, role: WORKSPACE_ROLE_SLUGS.ADMIN }
    const bearer = { Authorization: `Bearer ${seeded.key.value}` }

    const asked = await invite(seeded, body, bearer)
    expect({ status: asked.status, code: asked.data.code }).toEqual({ status: 403, code: "APPROVAL_REQUIRED" })
    const approvalId = asked.data.details.approvalId
    const title = await cardTitle(seeded.workspaceId, approvalId)
    const approval = await cardApproval(seeded.workspaceId, approvalId)
    const beforeApproval = await invitedEmails(seeded.workspaceId)

    const token = await approve(seeded, approvalId)
    const invited = await invite(seeded, body, { ...bearer, [THREA_APPROVAL_HEADER]: token })

    expect({
      title,
      approval,
      beforeApproval,
      invited: invited.status,
      emails: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      title: `Your agent (key "laptop") wants to invite ${emails[0]!.replace(/[.\-]/g, "\\$&")} and 1 other as admin to "${seeded.workspaceName}"`,
      approval: { requesterKeyName: "laptop", subject: { kind: "inviteMembers", emails, role: "admin" } },
      beforeApproval: [],
      invited: 201,
      emails,
    })
  })

  test("should list each invited email once on the card, ignoring case", async () => {
    const seeded = await seed()
    const email = `members-dup-${seedCount}-${runId}@test.com`
    const other = `members-other-${seedCount}-${runId}@test.com`
    const body = { emails: [email, other, email.toUpperCase()], role: WORKSPACE_ROLE_SLUGS.ADMIN }

    const asked = await invite(seeded, body, { Authorization: `Bearer ${seeded.key.value}` })
    const approval = await cardApproval(seeded.workspaceId, asked.data.details.approvalId)

    expect(approval).toEqual({
      requesterKeyName: "laptop",
      subject: { kind: "inviteMembers", emails: [email, other], role: "admin" },
    })
  })

  test("should let a user key invite members, and a browser session invite admins, without asking", async () => {
    const seeded = await seed()
    const member = `members-plain-${seedCount}-${runId}@test.com`
    const admin = `members-admin-${seedCount}-${runId}@test.com`

    const asMember = await invite(seeded, { emails: [member] }, { Authorization: `Bearer ${seeded.key.value}` })
    const asAdmin = await seeded.ownerClient.request(
      "POST",
      `/api/v1/workspaces/${seeded.workspaceId}/invitations`,
      { emails: [admin], role: WORKSPACE_ROLE_SLUGS.ADMIN },
      WEB
    )

    expect({ member: asMember.status, admin: asAdmin.status, emails: await invitedEmails(seeded.workspaceId) }).toEqual(
      { member: 201, admin: 201, emails: [admin, member].sort() }
    )
  })

  test("should list invitations for a members:write key and hide the route from a key without it", async () => {
    const seeded = await seed()
    const sent = await seeded.ownerClient.request<{ data: { sent: Array<{ id: string }> } }>(
      "POST",
      `/api/v1/workspaces/${seeded.workspaceId}/invitations`,
      { emails: [`members-invitee-${seedCount}-${runId}@test.com`] },
      WEB
    )
    const readOnly = await createUserKey(seeded.ownerClient, seeded.workspaceId, {
      name: "reader",
      scopes: [WORKSPACE_PERMISSION_SCOPES.USERS_READ],
    })
    const list = (key: string) =>
      new TestClient().request<{ data: Array<{ id: string; status: string; role: string }> }>(
        "GET",
        `/api/v1/workspaces/${seeded.workspaceId}/invitations`,
        undefined,
        { Authorization: `Bearer ${key}` }
      )

    const withScope = await list(seeded.key.value)
    const withoutScope = await list(readOnly.value)

    expect({
      sent: sent.status,
      listed: withScope.status,
      invitations: withScope.data.data,
      withoutScope: withoutScope.status,
    }).toEqual({
      sent: 201,
      listed: 200,
      invitations: [
        expect.objectContaining({
          id: sent.data.data.sent[0]!.id,
          status: "pending",
          role: WORKSPACE_ROLE_SLUGS.MEMBER,
        }),
      ],
      withoutScope: 403,
    })
    expect(JSON.stringify(withScope.data)).not.toContain("tokenHash")
  })
})
