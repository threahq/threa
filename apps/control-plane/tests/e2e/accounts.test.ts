import { describe, test, expect } from "bun:test"
import { Pool } from "pg"
import { MAX_ACCOUNTS } from "@threahq/backend-common"
import { TestClient, loginAs, createWorkspace } from "../client"

const TEST_DB_URL = process.env.TEST_DATABASE_URL || "postgresql://threa:threa@localhost:5454/threa_control_plane_test"

async function addMembership(workspaceId: string, workosUserId: string): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL })
  try {
    await pool.query(
      `INSERT INTO workspace_memberships (workspace_id, workos_user_id)
       VALUES ($1, $2) ON CONFLICT (workspace_id, workos_user_id) DO NOTHING`,
      [workspaceId, workosUserId]
    )
  } finally {
    await pool.end()
  }
}

let seq = 0
function uniqueEmail(prefix: string): string {
  seq += 1
  return `${prefix}-${Date.now()}-${seq}@example.com`
}

interface MeResponse {
  id: string
  email: string
  name: string
}

interface AccountsResponse {
  accounts: Array<{ id: string; email: string; name: string; state: string }>
  maxAccounts: number
}

async function addAccount(
  main: TestClient,
  email: string,
  name: string
): Promise<{
  user: { id: string; email: string }
  client: TestClient
  res: { status: number; headers: Headers }
}> {
  const sub = new TestClient()
  const user = await loginAs(sub, email, name)
  const state = Buffer.from("add|/").toString("base64")
  const res = await main.get(`/api/auth/callback?code=test_code_${user.id}&state=${state}`)
  return { user, client: sub, res }
}

describe("Multi-account /api/accounts", () => {
  test("adding a second account parks the first", async () => {
    const client = new TestClient()
    const aEmail = uniqueEmail("acc-park-a")
    const bEmail = uniqueEmail("acc-park-b")
    const a = await loginAs(client, aEmail, "Park A")
    const { user: b } = await addAccount(client, bEmail, "Park B")

    const me = await client.get<MeResponse>("/api/auth/me")
    expect(me.data.id).toBe(b.id)

    const res = await client.get<AccountsResponse>("/api/accounts")
    expect(res.data).toEqual({
      accounts: [
        { id: b.id, email: bEmail, name: "Park B", state: "active" },
        { id: a.id, email: aEmail, name: "Park A", state: "parked" },
      ],
      maxAccounts: MAX_ACCOUNTS,
    })
  })

  test("switch promotes a parked account and parks the previously active one", async () => {
    const client = new TestClient()
    const aEmail = uniqueEmail("acc-switch-a")
    const bEmail = uniqueEmail("acc-switch-b")
    const a = await loginAs(client, aEmail, "Switch A")
    const { user: b } = await addAccount(client, bEmail, "Switch B")

    const switched = await client.post<{ activeUserId: string }>("/api/accounts/switch", {
      targetUserId: a.id,
    })
    expect(switched.status).toBe(200)
    expect(switched.data).toEqual({ activeUserId: a.id })

    const me = await client.get<MeResponse>("/api/auth/me")
    expect(me.data.id).toBe(a.id)

    const res = await client.get<AccountsResponse>("/api/accounts")
    expect(res.data).toEqual({
      accounts: [
        { id: a.id, email: aEmail, name: "Switch A", state: "active" },
        { id: b.id, email: bEmail, name: "Switch B", state: "parked" },
      ],
      maxAccounts: MAX_ACCOUNTS,
    })

    const already = await client.post("/api/accounts/switch", { targetUserId: a.id })
    expect(already.status).toBe(409)

    const missing = await client.post("/api/accounts/switch", { targetUserId: "user_does_not_exist" })
    expect(missing.status).toBe(404)
  })

  test("should land on /workspaces?accountAdded=1 when an add completes from a deep state path", async () => {
    const deepState = Buffer.from("add|/w/ws_previous/s/stream_previous?panel=thread").toString("base64")
    const viaCallback = new TestClient()
    await loginAs(viaCallback, uniqueEmail("acc-deep-callback-a"), "Deep Callback A")
    const addedViaCallback = await loginAs(new TestClient(), uniqueEmail("acc-deep-callback-b"), "Deep Callback B")
    const callback = await viaCallback.get(
      `/api/auth/callback?code=test_code_${addedViaCallback.id}&state=${deepState}`
    )

    const viaStubForm = new TestClient()
    await loginAs(viaStubForm, uniqueEmail("acc-deep-form-a"), "Deep Form A")
    const stubForm = await viaStubForm.post("/test-auth-login", {
      email: uniqueEmail("acc-deep-form-b"),
      name: "Deep Form B",
      state: deepState,
    })

    expect({
      callback: { status: callback.status, location: callback.headers.get("location") },
      stubForm: { status: stubForm.status, location: stubForm.headers.get("location") },
    }).toEqual({
      callback: { status: 302, location: "/workspaces?accountAdded=1" },
      stubForm: { status: 302, location: "/workspaces?accountAdded=1" },
    })
  })

  test("reaching MAX_ACCOUNTS refuses the add gracefully (302, no error page)", async () => {
    const client = new TestClient()
    const first = await loginAs(client, uniqueEmail("acc-cap-0"), "Cap 0")
    let lastActiveId = first.id
    for (let i = 1; i < MAX_ACCOUNTS; i++) {
      const { user } = await addAccount(client, uniqueEmail(`acc-cap-${i}`), `Cap ${i}`)
      lastActiveId = user.id
    }

    const before = await client.get<AccountsResponse>("/api/accounts")
    expect(before.data.accounts).toHaveLength(MAX_ACCOUNTS)

    const overflow = await addAccount(client, uniqueEmail("acc-cap-overflow"), "Cap Overflow")
    expect(overflow.res.status).toBe(302)
    expect(overflow.res.headers.get("location")).toContain("accountError=MAX_ACCOUNTS_REACHED")

    const me = await client.get<MeResponse>("/api/auth/me")
    expect(me.data.id).toBe(lastActiveId)
    const after = await client.get<AccountsResponse>("/api/accounts")
    expect(after.data.accounts).toHaveLength(MAX_ACCOUNTS)
    expect(after.data.accounts.some((acc) => acc.id === overflow.user.id)).toBe(false)
  })

  test("removing a parked account revokes its real WorkOS session", async () => {
    const client = new TestClient()
    const aEmail = uniqueEmail("acc-rm-a")
    const bEmail = uniqueEmail("acc-rm-b")
    const a = await loginAs(client, aEmail, "Remove A")
    const { user: b, client: subB } = await addAccount(client, bEmail, "Remove B")

    await client.post("/api/accounts/switch", { targetUserId: a.id })

    const beforeMe = await subB.get("/api/auth/me")
    expect(beforeMe.status).toBe(200)

    const removed = await client.post<{ removedId: string }>("/api/accounts/remove", {
      targetUserId: b.id,
    })
    expect(removed.status).toBe(200)
    expect(removed.data).toEqual({ removedId: b.id })

    const afterMe = await subB.get("/api/auth/me")
    expect(afterMe.status).toBe(401)

    const res = await client.get<AccountsResponse>("/api/accounts")
    expect(res.data).toEqual({
      accounts: [{ id: a.id, email: aEmail, name: "Remove A", state: "active" }],
      maxAccounts: MAX_ACCOUNTS,
    })
  })

  test("removing the active account revokes it and promotes a parked account", async () => {
    const client = new TestClient()
    const aEmail = uniqueEmail("acc-rmactive-a")
    const bEmail = uniqueEmail("acc-rmactive-b")
    const a = await loginAs(client, aEmail, "RmActive A")
    const { user: b, client: subB } = await addAccount(client, bEmail, "RmActive B")

    const removed = await client.post<{ removedId: string }>("/api/accounts/remove", {
      targetUserId: b.id,
    })
    expect(removed.status).toBe(200)
    expect(removed.data).toEqual({ removedId: b.id })

    const subMe = await subB.get("/api/auth/me")
    expect(subMe.status).toBe(401)

    const me = await client.get<MeResponse>("/api/auth/me")
    expect(me.data.id).toBe(a.id)

    const res = await client.get<AccountsResponse>("/api/accounts")
    expect(res.data).toEqual({
      accounts: [{ id: a.id, email: aEmail, name: "RmActive A", state: "active" }],
      maxAccounts: MAX_ACCOUNTS,
    })
  })

  test("unauthenticated requests to every accounts route are rejected", async () => {
    const client = new TestClient()

    expect((await client.get("/api/accounts")).status).toBe(401)
    expect((await client.post("/api/accounts/switch", { targetUserId: "x" })).status).toBe(401)
    expect((await client.post("/api/accounts/remove", { targetUserId: "x" })).status).toBe(401)
  })
})

describe("Cross-account /api/accounts/resolve", () => {
  test("identity form: userId = parked alt resolves to that exact account, not active", async () => {
    const client = new TestClient()
    const a = await loginAs(client, uniqueEmail("res-parked-a"), "ResParkedA")
    const { user: b } = await addAccount(client, uniqueEmail("res-parked-b"), "ResParkedB")

    const r = await client.get<{ ownerUserId: string }>(`/api/accounts/resolve?userId=${a.id}`)
    expect(r.status).toBe(200)
    expect(r.data).toEqual({ ownerUserId: a.id })
    expect(r.data.ownerUserId).not.toBe(b.id)
  })

  test("identity form never substitutes a workspace-readable but not-signed-in account", async () => {
    const client = new TestClient()
    const a = await loginAs(client, uniqueEmail("res-sub-a"), "ResSubA")
    const ws = await createWorkspace(client, "ResSub WS")
    const { user: b } = await addAccount(client, uniqueEmail("res-sub-b"), "ResSubB")

    const cClient = new TestClient()
    const c = await loginAs(cClient, uniqueEmail("res-sub-c"), "ResSubC")
    await addMembership(ws.id, c.id)
    await addMembership(ws.id, b.id)

    const r = await client.get<{ ownerUserId?: string; code?: string; error?: string }>(
      `/api/accounts/resolve?userId=${c.id}&workspaceId=${ws.id}`
    )
    expect(r.status).toBe(404)
    expect(r.data).toEqual({ error: expect.any(String), code: "ACCOUNT_NOT_SIGNED_IN" })
    expect([a.id, b.id]).not.toContain(r.data.ownerUserId)
  })
})
