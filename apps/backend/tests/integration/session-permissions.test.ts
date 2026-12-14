import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import type { Pool } from "pg"
import { THREA_CLIENT_HEADER, THREA_WEB_CLIENT, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { createWorkspaceUserMiddleware } from "../../src/middleware/workspace"
import { createRequireWorkspacePermission } from "../../src/middleware/workspace-permission"
import {
  TestClient,
  connectSocket,
  createSocket,
  createWorkspace,
  getUserId,
  joinAck,
  joinWorkspace,
  loginAs,
} from "../client"
import { createTestServerPool } from "./setup"

const runId = Math.random().toString(36).slice(2, 8)
let personCount = 0

const WEB = { [THREA_CLIENT_HEADER]: THREA_WEB_CLIENT }

describe("browser session permissions", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function person(label: string) {
    personCount += 1
    const client = new TestClient()
    const user = await loginAs(client, `${label}-${personCount}-${runId}@test.com`, `${label} ${personCount}`)
    return { client, workosUserId: user.id }
  }

  async function setMirror(workspaceId: string, workosUserId: string, roleSlugs: string[], status = "active") {
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (workspace_id, workos_user_id) DO UPDATE SET role_slugs = $3, status = $4`,
      [workspaceId, workosUserId, roleSlugs, status]
    )
  }

  async function setRole(workspaceId: string, workosUserId: string, role: string) {
    await pool.query("UPDATE users SET role = $3 WHERE workspace_id = $1 AND workos_user_id = $2", [
      workspaceId,
      workosUserId,
      role,
    ])
  }

  async function adminInAMemberInB() {
    const alice = await person("alice")
    const bob = await person("bob")
    const a = (await createWorkspace(alice.client, `A ${runId}`)).id
    const b = (await createWorkspace(bob.client, `B ${runId}`)).id
    await joinWorkspace(alice.client, b, "member")
    await setMirror(a, alice.workosUserId, ["admin"])
    await setMirror(b, alice.workosUserId, ["member"])
    await setRole(b, alice.workosUserId, "admin")
    return { alice, bob, a, b }
  }

  const rename = (client: TestClient, workspaceId: string) =>
    client.patch(`/api/workspaces/${workspaceId}`, { name: `Renamed ${runId}` })

  test("the URL workspace's permission row decides a cookie route, not another workspace's grant or a stale role", async () => {
    const { alice, a, b } = await adminInAMemberInB()

    expect({ a: (await rename(alice.client, a)).status, b: (await rename(alice.client, b)).status }).toEqual({
      a: 200,
      b: 403,
    })
  })

  test("a user with no permission row or a pending one falls back to their workspace role; an inactive row grants nothing", async () => {
    const owner = await person("owner")
    const member = await person("member")
    const ws = (await createWorkspace(owner.client, `Fallback ${runId}`)).id
    await joinWorkspace(member.client, ws, "member")

    const ownerNoRow = (await rename(owner.client, ws)).status
    const memberNoRow = (await rename(member.client, ws)).status
    await setMirror(ws, owner.workosUserId, [], "pending")
    await setMirror(ws, member.workosUserId, [], "pending")
    const ownerPending = (await rename(owner.client, ws)).status
    const memberPending = (await rename(member.client, ws)).status
    await setMirror(ws, owner.workosUserId, ["owner"], "inactive")
    const ownerInactive = (await rename(owner.client, ws)).status

    expect({ ownerNoRow, memberNoRow, ownerPending, memberPending, ownerInactive }).toEqual({
      ownerNoRow: 200,
      memberNoRow: 403,
      ownerPending: 200,
      memberPending: 403,
      ownerInactive: 403,
    })
  })

  test("a removed or inactive member is refused sync catch-up and the workspace socket room; an active member is not", async () => {
    const owner = await person("owner")
    const active = await person("active")
    const removed = await person("removed")
    const inactive = await person("inactive")
    const ws = (await createWorkspace(owner.client, `Revoked ${runId}`)).id
    for (const member of [active, removed, inactive]) await joinWorkspace(member.client, ws, "member")
    await setMirror(ws, active.workosUserId, ["member"])
    await setMirror(ws, removed.workosUserId, [], "removed")
    await setMirror(ws, inactive.workosUserId, ["member"], "inactive")

    const outcome = async ({ client }: { client: TestClient }) => {
      const socket = createSocket(client)
      try {
        await connectSocket(socket)
        return {
          sync: (await client.get(`/api/workspaces/${ws}/sync`)).status,
          join: await joinAck(socket, `ws:${ws}`),
        }
      } finally {
        socket.disconnect()
      }
    }

    expect({
      active: await outcome(active),
      removed: await outcome(removed),
      inactive: await outcome(inactive),
    }).toEqual({
      active: { sync: 200, join: { ok: true } },
      removed: { sync: 403, join: { ok: false, error: "Not authorized to join this workspace" } },
      inactive: { sync: 403, join: { ok: false, error: "Not authorized to join this workspace" } },
    })
  })

  test("a session's WorkOS permission claim never grants anything in a workspace", async () => {
    const { alice, b } = await adminInAMemberInB()
    const requireAdmin = createRequireWorkspacePermission()(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
    const workspaceUser = createWorkspaceUserMiddleware({
      pool,
      workspaceService: {} as never,
      controlPlaneClient: null,
    })
    const req = {
      params: { workspaceId: b },
      workosUserId: alice.workosUserId,
      authUser: { id: alice.workosUserId, permissions: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN] },
    } as unknown as Request

    let passedWorkspaceUser = false
    await workspaceUser(req, {} as Response, () => {
      passedWorkspaceUser = true
    })
    let outcome: unknown
    requireAdmin(
      req,
      {} as Response,
      ((err?: { status: number }) => {
        outcome = err?.status ?? "next"
      }) as NextFunction
    )

    expect({ passedWorkspaceUser, outcome }).toEqual({ passedWorkspaceUser: true, outcome: 403 })
  })

  describe("public API through the web client's session", () => {
    test("a cookie call needs the web-client header", async () => {
      const { alice, a } = await adminInAMemberInB()
      const userId = await getUserId(alice.client, a, alice.workosUserId)

      const withHeader = await alice.client.request<{ data: { kind: string; userId: string } }>(
        "GET",
        `/api/v1/workspaces/${a}/me`,
        undefined,
        WEB
      )
      const withoutHeader = await alice.client.get(`/api/v1/workspaces/${a}/me`)

      expect({
        withHeader: { status: withHeader.status, kind: withHeader.data.data.kind, userId: withHeader.data.data.userId },
        withoutHeader: withoutHeader.status,
      }).toEqual({ withHeader: { status: 200, kind: "user", userId }, withoutHeader: 401 })
    })

    test("a session is held to the URL workspace's permissions; v1 refuses an op the caller lacks", async () => {
      const { alice, a, b } = await adminInAMemberInB()
      const list = (ws: string) =>
        alice.client.request("GET", `/api/v1/workspaces/${ws}/integrations`, undefined, WEB).then((r) => r.status)

      expect({ admin: await list(a), member: await list(b) }).toEqual({ admin: 200, member: 403 })
    })

    test("a session caller is logged as the user, with no key and on behalf of no one", async () => {
      const { alice, a } = await adminInAMemberInB()
      const userId = await getUserId(alice.client, a, alice.workosUserId)
      await alice.client.request("GET", `/api/v1/workspaces/${a}/me`, undefined, WEB)

      let rows: {
        actor_type: string
        actor_id: string
        auth_ref: string | null
        on_behalf_of_user_id: string | null
      }[] = []
      for (let attempt = 0; attempt < 120 && rows.length === 0; attempt++) {
        ;({ rows } = await pool.query(
          `SELECT actor_type, actor_id, auth_ref, on_behalf_of_user_id FROM access_log
           WHERE workspace_id = $1 AND operation = 'public_api.getMe'`,
          [a]
        ))
        if (rows.length === 0) await new Promise((r) => setTimeout(r, 50))
      }

      expect(rows).toEqual([{ actor_type: "user", actor_id: userId, auth_ref: null, on_behalf_of_user_id: null }])
    })
  })
})
