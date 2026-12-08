import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { startMemoryTestApp, type MemoryTestApp } from "../app"

async function call(app: MemoryTestApp, path: string, key?: string) {
  const response = await fetch(`${app.baseUrl}${path}`, {
    headers: key ? { authorization: `Bearer ${key}` } : {},
  })
  return { status: response.status, body: await response.json() }
}

describe("memory service auth", () => {
  let app: MemoryTestApp
  let workspaceId: string
  let integrationKey: string
  let userId: string
  let personalKey: string

  beforeAll(async () => {
    app = await startMemoryTestApp("auth")
    ;({ workspaceId, integrationKey } = await app.createWorkspace())
    userId = await app.seedUser({ workspaceId, name: "Synthetic Ada", externalUserId: "U0SYNTHA1" })
    personalKey = await app.personalKeyFor(workspaceId, userId)
  })

  afterAll(async () => {
    await app?.stop()
  })

  test("1. a personal key reads its own workspace's /me", async () => {
    expect(await call(app, `/api/v1/workspaces/${workspaceId}/me`, personalKey)).toEqual({
      status: 200,
      body: { data: { kind: "user", workspaceId, userId } },
    })
  })

  test("2. no bearer token or an unknown key is 401", async () => {
    expect([
      await call(app, `/api/v1/workspaces/${workspaceId}/me`),
      await call(app, `/api/v1/workspaces/${workspaceId}/me`, "mem_pk_notarealkeyatall"),
      await call(app, "/api/ingest/v1/batch", "mem_ik_notarealkeyatall"),
    ]).toEqual([
      { status: 401, body: { error: "Missing bearer token", code: "UNAUTHORIZED" } },
      { status: 401, body: { error: "Invalid key", code: "UNAUTHORIZED" } },
      { status: 401, body: { error: "Invalid key", code: "UNAUTHORIZED" } },
    ])
  })

  test("3. the wrong key kind is 403 both ways; an integration key passes /api/ingest", async () => {
    expect([
      await call(app, `/api/v1/workspaces/${workspaceId}/me`, integrationKey),
      await call(app, "/api/ingest/v1/batch", personalKey),
      await call(app, "/api/ingest/v1/batch", integrationKey),
    ]).toEqual([
      { status: 403, body: { error: "Wrong key kind for this route", code: "FORBIDDEN" } },
      { status: 403, body: { error: "Wrong key kind for this route", code: "FORBIDDEN" } },
      { status: 404, body: { error: "Not found", code: "NOT_FOUND" } },
    ])
  })

  test("4. a key used on another workspace's path is 403", async () => {
    const other = await app.createWorkspace()
    expect(await call(app, `/api/v1/workspaces/${other.workspaceId}/me`, personalKey)).toEqual({
      status: 403,
      body: { error: "Key belongs to another workspace", code: "FORBIDDEN" },
    })
  })

  test("5. rotation revokes the old integration key (401) and the new one works", async () => {
    const workspace = await app.createWorkspace()
    const { integrationKey: rotated } = await app.memory.keys.rotateIntegrationKey({
      workspaceId: workspace.workspaceId,
      source: "slack",
    })
    expect([
      (await call(app, "/api/ingest/v1/batch", workspace.integrationKey)).status,
      (await call(app, "/api/ingest/v1/batch", rotated)).status,
    ]).toEqual([401, 404])
  })

  test("6. a revoked personal key is 401", async () => {
    const revokedUser = await app.seedUser({ workspaceId, name: "Synthetic Bea" })
    const key = await app.personalKeyFor(workspaceId, revokedUser)
    await app.db.pool.query(sql`
      UPDATE personal_keys SET revoked_at = NOW() WHERE workspace_id = ${workspaceId} AND user_id = ${revokedUser}
    `)
    expect((await call(app, `/api/v1/workspaces/${workspaceId}/me`, key)).status).toBe(401)
  })

  test("7. a key held by a user who became guest, external or deactivated is 401, its key row untouched", async () => {
    const demote = async (column: "guest" | "external" | "deactivated_at") => {
      const user = await app.seedUser({ workspaceId, name: `Synthetic ${column}` })
      const key = await app.personalKeyFor(workspaceId, user)
      await app.db.pool.query(sql`
        UPDATE ingest_users
        SET guest = guest OR ${column === "guest"},
            external = external OR ${column === "external"},
            deactivated_at = CASE WHEN ${column === "deactivated_at"} THEN NOW() ELSE deactivated_at END
        WHERE workspace_id = ${workspaceId} AND user_id = ${user}
      `)
      return (await call(app, `/api/v1/workspaces/${workspaceId}/me`, key)).status
    }
    expect({
      guest: await demote("guest"),
      external: await demote("external"),
      deactivated: await demote("deactivated_at"),
    }).toEqual({ guest: 401, external: 401, deactivated: 401 })
  })

  test("8. personal keys resolve <source>:<external id> and refuse guests, external, deactivated and unknown users", async () => {
    const guest = await app.seedUser({ workspaceId, name: "Synthetic Guest", guest: true })
    const external = await app.seedUser({ workspaceId, name: "Synthetic Partner", external: true })
    const deactivated = await app.seedUser({ workspaceId, name: "Synthetic Gone", deactivated: true })
    const create = (user: string) => app.memory.keys.createPersonalKey({ workspaceId, user, createdVia: "setup" })
    const notEligible = { status: 403, code: "USER_NOT_ELIGIBLE" }

    expect((await create("slack:U0SYNTHA1")).userId).toBe(userId)
    await expect(create(guest)).rejects.toMatchObject(notEligible)
    await expect(create(external)).rejects.toMatchObject(notEligible)
    await expect(create(deactivated)).rejects.toMatchObject(notEligible)
    await expect(create("usr_unknown")).rejects.toMatchObject({ status: 404, code: "USER_NOT_FOUND" })
    await expect(create("slack:U0SYNTHZ9")).rejects.toMatchObject({ status: 404, code: "USER_NOT_FOUND" })
  })

  test("9. rotating a workspace with no active key is 404", async () => {
    await expect(
      app.memory.keys.rotateIntegrationKey({ workspaceId: "ws_unknown", source: "slack" })
    ).rejects.toMatchObject({ status: 404, code: "INTEGRATION_KEY_NOT_FOUND" })
  })

  test("10. a personal key revokes itself and nothing else: 204, then 401, while the owner's other key works", async () => {
    const going = await app.personalKeyFor(workspaceId, userId)
    const staying = await app.personalKeyFor(workspaceId, userId)
    const revoke = (key: string) =>
      fetch(`${app.baseUrl}/api/v1/workspaces/${workspaceId}/keys/current`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${key}` },
      }).then((response) => response.status)

    const revoked = await revoke(going)

    expect({
      revoked,
      again: await revoke(going),
      going: (await call(app, `/api/v1/workspaces/${workspaceId}/me`, going)).status,
      staying: (await call(app, `/api/v1/workspaces/${workspaceId}/me`, staying)).status,
    }).toEqual({ revoked: 204, again: 401, going: 401, staying: 200 })
  })
})
