import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import {
  TestClient,
  createBot,
  createBotKey,
  createChannel,
  createUserKey,
  createWorkspace,
  loginAs,
  webApi,
} from "../client"
import { createTestServerPool } from "../integration/setup"
import { CURRENT_API_VERSION } from "../../src/features/public-api/versions"

const testRunId = Math.random().toString(36).substring(7)
const baseUrl = () => process.env.TEST_BASE_URL || "http://localhost:3001"

interface Ctx {
  client: TestClient
  workspaceId: string
  botId: string
  botKey: string
  botKeyId: string
  userKey: string
  userKeyId: string
}

let pool: Pool

async function setup(): Promise<Ctx> {
  const client = new TestClient()
  const workosUser = await loginAs(client, `ver-${testRunId}@test.com`, `VerUser ${testRunId}`)
  const workspace = await createWorkspace(client, `Ver WS ${testRunId}`)

  await pool.query(
    `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
     VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
    [workspace.id, workosUser.id]
  )

  const { id: botId } = await createBot(client, workspace.id, {
    type: "shared",
    name: `Ver Bot ${testRunId}`,
    slug: `ver-bot-${testRunId}`,
  })
  const botKey = await createBotKey(client, workspace.id, botId, ["messages:read"], "ver")

  const userKey = await createUserKey(client, workspace.id, {
    name: `ver-user-${testRunId}`,
    scopes: ["messages:search"],
  })

  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM bot_api_keys WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [workspace.id]
  )

  return {
    client,
    workspaceId: workspace.id,
    botId,
    botKey,
    botKeyId: rows[0].id,
    userKey: userKey.value,
    userKeyId: userKey.id,
  }
}

interface MeApiVersion {
  pinned: string | null
  resolved: string
  current: string
  supported: string[]
}

async function fetchMeApiVersion(workspaceId: string, key: string): Promise<MeApiVersion> {
  const res = await fetch(`${baseUrl()}/api/v1/workspaces/${workspaceId}/me`, {
    headers: { Authorization: `Bearer ${key}` },
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { data: { apiVersion: MeApiVersion } }
  return body.data.apiVersion
}

describe("Public API header versioning", () => {
  let ctx: Ctx

  beforeAll(async () => {
    pool = createTestServerPool()
    ctx = await setup()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("echoes the resolved version and defaults to the key pin when no header is sent", async () => {
    const res = await fetch(`${baseUrl()}/api/v1/workspaces/${ctx.workspaceId}/me`, {
      headers: { Authorization: `Bearer ${ctx.botKey}` },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get("Threa-Version")).toBe(CURRENT_API_VERSION)
  })

  test("an unknown version header is rejected with 400 INVALID_API_VERSION", async () => {
    const res = await fetch(`${baseUrl()}/api/v1/workspaces/${ctx.workspaceId}/me`, {
      headers: { Authorization: `Bearer ${ctx.botKey}`, "Threa-Version": "2099-01-01" },
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { code?: string }
    expect(body.code).toBe("INVALID_API_VERSION")
  })

  test("detaching the pin (apiVersion: null) makes the key track current and /me reports pinned: null", async () => {
    const patch = await webApi<{ data: { apiVersion: string | null } }>(
      ctx.client,
      "PATCH",
      ctx.workspaceId,
      `/me/api-keys/${ctx.userKeyId}`,
      { apiVersion: null }
    )
    expect(patch.data.data.apiVersion).toBeNull()

    const info = await fetchMeApiVersion(ctx.workspaceId, ctx.userKey)
    expect(info.pinned).toBeNull()
    expect(info.resolved).toBe(CURRENT_API_VERSION)

    const { rows } = await pool.query<{ api_version: string | null }>(
      `SELECT api_version FROM user_api_keys WHERE id = $1`,
      [ctx.userKeyId]
    )
    expect(rows[0].api_version).toBeNull()
  })

  test("a missing scope is 404 to a pin before 2026-12-14 and 403 INSUFFICIENT_SCOPE naming the scopes from it", async () => {
    const callAt = async (version: string) => {
      const res = await fetch(`${baseUrl()}/api/v1/workspaces/${ctx.workspaceId}/streams`, {
        headers: { Authorization: `Bearer ${ctx.userKey}`, "Threa-Version": version },
      })
      const body = (await res.json()) as { code?: string; details?: unknown }
      return {
        status: res.status,
        code: body.code,
        details: body.details,
        wwwAuthenticate: res.headers.get("WWW-Authenticate"),
      }
    }

    expect({ older: await callAt("2026-12-06"), current: await callAt("2026-12-14") }).toEqual({
      older: { status: 404, code: "NOT_FOUND", details: undefined, wwwAuthenticate: null },
      current: {
        status: 403,
        code: "INSUFFICIENT_SCOPE",
        details: { requiredScopes: ["streams:read"] },
        wwwAuthenticate: 'Bearer error="insufficient_scope", scope="streams:read"',
      },
    })
  })

  test("pinning to an unsupported version is rejected", async () => {
    const res = await webApi(ctx.client, "PATCH", ctx.workspaceId, `/me/api-keys/${ctx.userKeyId}`, {
      apiVersion: "2099-01-01",
    })
    expect(res.status).toBe(400)
  })

  test("a stream created as guest_public reads as public to an older pin on every stream operation and as guest_public at the current version", async () => {
    const channel = await createChannel(ctx.client, ctx.workspaceId, `ver-open-${testRunId}`, "guest_public")
    const { value: key } = await createUserKey(ctx.client, ctx.workspaceId, {
      name: `ver-streams-${testRunId}`,
      scopes: ["streams:read", "streams:write"],
    })
    const streamUrl = `${baseUrl()}/api/v1/workspaces/${ctx.workspaceId}/streams`
    const call = async (version: string, method: string, path: string) => {
      const res = await fetch(`${streamUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, "Threa-Version": version, "Content-Type": "application/json" },
        ...(method === "PATCH" && { body: JSON.stringify({ description: "open" }) }),
      })
      const { data } = (await res.json()) as {
        data: { visibility: string } | Array<{ id: string; visibility: string }>
      }
      return Array.isArray(data) ? data.find((stream) => stream.id === channel.id)?.visibility : data.visibility
    }
    const visibilitiesAt = async (version: string) => ({
      list: await call(version, "GET", "?type=channel"),
      get: await call(version, "GET", `/${channel.id}`),
      update: await call(version, "PATCH", `/${channel.id}`),
      archive: await call(version, "POST", `/${channel.id}/archive`),
      unarchive: await call(version, "POST", `/${channel.id}/unarchive`),
    })

    expect({ older: await visibilitiesAt("2026-10-01"), current: await visibilitiesAt(CURRENT_API_VERSION) }).toEqual({
      older: { list: "public", get: "public", update: "public", archive: "public", unarchive: "public" },
      current: {
        list: "guest_public",
        get: "guest_public",
        update: "guest_public",
        archive: "guest_public",
        unarchive: "guest_public",
      },
    })
  })
})
