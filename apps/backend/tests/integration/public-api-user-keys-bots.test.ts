import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { THREA_APPROVAL_HEADER, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import {
  TestClient,
  createBot,
  createChannel,
  createUserKey,
  createWorkspace,
  getBaseUrl,
  joinWorkspace,
  loginAs,
  webApi,
} from "../client"
import { createTestServerPool, withTransaction } from "./setup"
import { UserApiKeyRepository } from "../../src/features/user-api-keys"

const runId = Math.random().toString(36).slice(2, 8)
let seedCount = 0

const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString()

interface ErrorBody {
  code?: string
  details?: { approvalId: string }
}

interface MintedKey {
  data: { key: { id: string }; value: string }
}

interface KeyRow {
  id: string
  created_by_key_id: string | null
  revoked: boolean
}

describe("public API personal keys and bot management", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed() {
    seedCount += 1
    const client = new TestClient()
    const user = await loginAs(client, `keys-${seedCount}-${runId}@test.com`, `Keys ${seedCount}`)
    const workspace = await createWorkspace(client, `Keys ${seedCount} ${runId}`)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, user.id]
    )
    const parent = await createUserKey(client, workspace.id, {
      name: "laptop",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE],
      expiresAt: inDays(30),
    })
    return { client, workspaceId: workspace.id, parent }
  }

  function asKey<T = ErrorBody>(
    workspaceId: string,
    key: string,
    method: string,
    path: string,
    body?: unknown,
    approvalToken?: string
  ) {
    return new TestClient().request<T>(method, `/api/v1/workspaces/${workspaceId}${path}`, body, {
      Authorization: `Bearer ${key}`,
      ...(approvalToken ? { [THREA_APPROVAL_HEADER]: approvalToken } : {}),
    })
  }

  async function approve(client: TestClient, workspaceId: string, approvalId: string, key: string): Promise<string> {
    const resolved = await client.post(`/api/workspaces/${workspaceId}/decisions/${approvalId}/resolve`, {
      optionId: "approve",
      version: 1,
    })
    expect(resolved.status).toBe(200)
    const polled = await asKey<{ data: { token: string } }>(workspaceId, key, "GET", `/approvals/${approvalId}`)
    return polled.data.data.token
  }

  async function keyRows(workspaceId: string, ids: string[]): Promise<KeyRow[]> {
    const { rows } = await pool.query<KeyRow>(
      `SELECT id, created_by_key_id, revoked_at IS NOT NULL AS revoked
       FROM user_api_keys WHERE workspace_id = $1 AND id = ANY($2) ORDER BY created_at`,
      [workspaceId, ids]
    )
    return rows
  }

  test("should refuse a key minting a child with a scope it lacks, no expiry, or an expiry past its own", async () => {
    const { workspaceId, parent } = await seed()
    const mint = (scopes: string[], expiresAt?: string) =>
      asKey(workspaceId, parent.value, "POST", "/me/api-keys", { name: "child", scopes, expiresAt })

    const missingScope = await mint([WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE], inDays(1))
    const noExpiry = await mint([WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ])
    const laterExpiry = await mint([WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ], inDays(60))

    expect({
      missingScope: [missingScope.status, missingScope.data.code],
      noExpiry: [noExpiry.status, noExpiry.data.code],
      laterExpiry: [laterExpiry.status, laterExpiry.data.code],
    }).toEqual({
      missingScope: [403, "SCOPE_NOT_HELD"],
      noExpiry: [400, "EXPIRY_REQUIRED"],
      laterExpiry: [400, "EXPIRY_AFTER_CALLING_KEY"],
    })
  })

  test("should ask a human before a key mints an admin-scoped key, then mint it once with the approval", async () => {
    const { client, workspaceId, parent } = await seed()
    const body = { name: "admin child", scopes: [WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE], expiresAt: inDays(7) }

    const asked = await asKey(workspaceId, parent.value, "POST", "/me/api-keys", body)
    expect({ status: asked.status, code: asked.data.code }).toEqual({ status: 403, code: "APPROVAL_REQUIRED" })
    expect(await keyRows(workspaceId, [parent.id])).toHaveLength(1)

    const token = await approve(client, workspaceId, asked.data.details!.approvalId, parent.value)
    const minted = await asKey<MintedKey>(workspaceId, parent.value, "POST", "/me/api-keys", body, token)
    expect(minted.status).toBe(201)

    const child = minted.data.data
    expect(await keyRows(workspaceId, [child.key.id])).toEqual([
      { id: child.key.id, created_by_key_id: parent.id, revoked: false },
    ])
    const usable = await asKey(workspaceId, child.value, "GET", "/me/api-keys")
    expect(usable.status).toBe(200)
  })

  test("should name the key in the card when a key asks to give another key admin scopes", async () => {
    const { workspaceId, parent } = await seed()
    const minted = await asKey<MintedKey>(workspaceId, parent.value, "POST", "/me/api-keys", {
      name: "ci *runner*",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      expiresAt: inDays(7),
    })
    const asked = await asKey(workspaceId, parent.value, "PATCH", `/me/api-keys/${minted.data.data.key.id}`, {
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE],
    })
    const { rows } = await pool.query<{ title: string }>(
      "SELECT title FROM decision_requests WHERE workspace_id = $1 AND id = $2",
      [workspaceId, asked.data.details?.approvalId]
    )

    expect({ status: asked.status, code: asked.data.code, titles: rows.map((row) => row.title) }).toEqual({
      status: 403,
      code: "APPROVAL_REQUIRED",
      titles: ['Your agent (key "laptop") wants to give the API key "ci \\*runner\\*" admin scopes bots:manage'],
    })
  })

  test("should revoke a key's children and grandchildren with it and leave unrelated keys alone", async () => {
    const { client, workspaceId, parent } = await seed()
    const mintFrom = async (key: string, name: string, days: number) => {
      const minted = await asKey<MintedKey>(workspaceId, key, "POST", "/me/api-keys", {
        name,
        scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
        expiresAt: inDays(days),
      })
      expect(minted.status).toBe(201)
      return { id: minted.data.data.key.id, value: minted.data.data.value }
    }
    const child = await mintFrom(parent.value, "child", 10)
    const grandchild = await mintFrom(child.value, "grandchild", 5)
    const unrelated = await createUserKey(client, workspaceId, {
      name: "unrelated",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    })

    const revoked = await webApi(client, "POST", workspaceId, `/me/api-keys/${parent.id}/revoke`)
    expect(revoked.status).toBe(204)

    expect(await keyRows(workspaceId, [parent.id, child.id, grandchild.id, unrelated.id])).toEqual([
      { id: parent.id, created_by_key_id: null, revoked: true },
      { id: child.id, created_by_key_id: parent.id, revoked: true },
      { id: grandchild.id, created_by_key_id: child.id, revoked: true },
      { id: unrelated.id, created_by_key_id: null, revoked: false },
    ])
    expect((await asKey(workspaceId, grandchild.value, "GET", "/me/api-keys")).status).toBe(401)
  })

  test("should refuse a child key whose parent is revoked while the child is being minted", async () => {
    const { workspaceId, parent } = await seed()
    const { rows: owners } = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM user_api_keys WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, parent.id]
    )
    const ownerId = owners[0]!.user_id
    const minting = await withTransaction(pool, async (revoker) => {
      await UserApiKeyRepository.lockUnrevokedByUser(revoker, workspaceId, ownerId)
      const pending = asKey(workspaceId, parent.value, "POST", "/me/api-keys", {
        name: "racing child",
        scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
        expiresAt: inDays(1),
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      await UserApiKeyRepository.revokeOwnedWithDescendants(revoker, workspaceId, ownerId, parent.id)
      return { pending }
    })
    const minted = await minting.pending

    const { rows: children } = await pool.query(
      `SELECT 1 FROM user_api_keys WHERE workspace_id = $1 AND created_by_key_id = $2`,
      [workspaceId, parent.id]
    )
    expect({ status: minted.status, children }).toEqual({ status: 401, children: [] })
  })

  async function seedPersonalBot(client: TestClient, workspaceId: string) {
    const bot = await createBot(client, workspaceId, { type: "personal", name: "Helper", slug: `helper-${runId}` })
    const channel = await createChannel(client, workspaceId, `hooks-${seedCount}-${runId}`, "public")
    return { botId: bot.id, streamId: channel.id }
  }

  const botManagerScopes = [
    WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE,
    WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_PERSONAL,
  ]

  test("should revoke the bot keys and webhooks a key or its descendants created when the key is revoked", async () => {
    const { client, workspaceId } = await seed()
    const { botId, streamId } = await seedPersonalBot(client, workspaceId)
    const parent = await createUserKey(client, workspaceId, {
      name: "manager",
      scopes: botManagerScopes,
      expiresAt: inDays(30),
    })
    const minted = await asKey<MintedKey>(workspaceId, parent.value, "POST", "/me/api-keys", {
      name: "child",
      scopes: botManagerScopes,
      expiresAt: inDays(10),
    })
    const child = minted.data.data
    const mintBotKey = async (key: string | null, name: string) => {
      const body = { name, scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE], expiresAt: inDays(5) }
      const res = key
        ? await asKey<MintedKey>(workspaceId, key, "POST", `/bots/${botId}/keys`, body)
        : await webApi<MintedKey>(client, "POST", workspaceId, `/bots/${botId}/keys`, body)
      expect(res.status).toBe(201)
      return res.data.data.key.id
    }
    const createHook = async (key: string | null, name: string) => {
      const res = key
        ? await asKey<{ data: { webhook: { id: string } } }>(workspaceId, key, "POST", `/bots/${botId}/webhooks`, {
            name,
            streamId,
          })
        : await webApi<{ data: { webhook: { id: string } } }>(client, "POST", workspaceId, `/bots/${botId}/webhooks`, {
            name,
            streamId,
          })
      expect(res.status).toBe(201)
      return res.data.data.webhook.id
    }

    const botKeys = {
      byParent: await mintBotKey(parent.value, "by parent"),
      byChild: await mintBotKey(child.value, "by child"),
      bySession: await mintBotKey(null, "by session"),
    }
    const hooks = {
      byParent: await createHook(parent.value, "by parent"),
      byChild: await createHook(child.value, "by child"),
      bySession: await createHook(null, "by session"),
    }

    const revoked = await webApi(client, "POST", workspaceId, `/me/api-keys/${parent.id}/revoke`)
    expect(revoked.status).toBe(204)

    const revokedIds = async (table: "bot_api_keys" | "incoming_webhooks", ids: Record<string, string>) => {
      const { rows } = await pool.query<{ id: string; created_by_key_id: string | null; revoked: boolean }>(
        `SELECT id, created_by_key_id, revoked_at IS NOT NULL AS revoked FROM ${table}
         WHERE workspace_id = $1 AND id = ANY($2)`,
        [workspaceId, Object.values(ids)]
      )
      return Object.fromEntries(
        Object.entries(ids).map(([label, id]) => {
          const row = rows.find((candidate) => candidate.id === id)!
          return [label, { createdByKeyId: row.created_by_key_id, revoked: row.revoked }]
        })
      )
    }

    const expected = {
      byParent: { createdByKeyId: parent.id, revoked: true },
      byChild: { createdByKeyId: child.key.id, revoked: true },
      bySession: { createdByKeyId: null, revoked: false },
    }
    expect({
      botKeys: await revokedIds("bot_api_keys", botKeys),
      hooks: await revokedIds("incoming_webhooks", hooks),
    }).toEqual({ botKeys: expected, hooks: expected })
  })

  test("should stop a key-minted bot key and webhook while the minting key's owner is inactive or the key has expired", async () => {
    const { client, workspaceId } = await seed()
    const { botId, streamId } = await seedPersonalBot(client, workspaceId)
    const parent = await createUserKey(client, workspaceId, {
      name: "manager",
      scopes: botManagerScopes,
      expiresAt: inDays(30),
    })
    const botKey = await asKey<MintedKey>(workspaceId, parent.value, "POST", `/bots/${botId}/keys`, {
      name: "minted",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
      expiresAt: inDays(5),
    })
    const hook = await asKey<{ data: { webhook: { id: string }; secret: string } }>(
      workspaceId,
      parent.value,
      "POST",
      `/bots/${botId}/webhooks`,
      { name: "minted", streamId }
    )
    expect([botKey.status, hook.status]).toEqual([201, 201])
    const hookUrl = `${getBaseUrl()}/api/v1/workspaces/${workspaceId}/hooks/${hook.data.data.webhook.id}/${hook.data.data.secret}`

    const attempt = async () => {
      const sent = await asKey(workspaceId, botKey.data.data.value, "POST", `/streams/${streamId}/messages`, {
        content: "from the bot key",
      })
      const posted = await fetch(hookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "from the webhook" }),
      })
      return { botKey: [sent.status, sent.data.code], webhook: posted.status }
    }
    const setOwnerStatus = (status: string) =>
      pool.query(
        `UPDATE workspace_user_permissions SET status = $3
         WHERE workspace_id = $1 AND workos_user_id = (
           SELECT u.workos_user_id FROM users u JOIN bots b ON b.owner_user_id = u.id AND b.workspace_id = u.workspace_id
           WHERE b.workspace_id = $1 AND b.id = $2
         )`,
        [workspaceId, botId, status]
      )

    const live = await attempt()
    await setOwnerStatus("inactive")
    const ownerInactive = await attempt()
    await setOwnerStatus("active")
    const ownerBack = await attempt()
    await pool.query(
      `UPDATE user_api_keys SET expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, parent.id]
    )
    const keyExpired = await attempt()

    const accepted = { botKey: [201, undefined], webhook: 201 }
    const refused = { botKey: [401, "UNAUTHORIZED"], webhook: 404 }
    expect({ live, ownerInactive, ownerBack, keyExpired }).toEqual({
      live: accepted,
      ownerInactive: refused,
      ownerBack: accepted,
      keyExpired: refused,
    })

    const { rows: audited } = await pool.query<{ on_behalf_of_user_id: string | null; owner_user_id: string }>(
      `SELECT a.on_behalf_of_user_id, b.owner_user_id
       FROM access_log a JOIN bots b ON b.workspace_id = a.workspace_id AND b.id = a.actor_id
       WHERE a.workspace_id = $1 AND a.auth_ref = $2 AND a.outcome = 'success'
       LIMIT 1`,
      [workspaceId, hook.data.data.webhook.id]
    )
    expect(audited.map((row) => row.on_behalf_of_user_id === row.owner_user_id)).toEqual([true])
  })

  test("should hold a key-minted bot key to the calling key's expiry, or 90 days when the calling key never expires", async () => {
    const { client, workspaceId } = await seed()
    const { botId } = await seedPersonalBot(client, workspaceId)
    const expiring = await createUserKey(client, workspaceId, {
      name: "expiring",
      scopes: botManagerScopes,
      expiresAt: inDays(30),
    })
    const lasting = await createUserKey(client, workspaceId, { name: "lasting", scopes: botManagerScopes })
    const mint = async (key: string, expiresAt?: string) => {
      const res = await asKey(workspaceId, key, "POST", `/bots/${botId}/keys`, {
        name: "bot key",
        scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
        expiresAt,
      })
      return [res.status, res.data.code]
    }

    expect({
      noExpiry: await mint(lasting.value),
      pastCallingKey: await mint(expiring.value, inDays(60)),
      pastNinetyDays: await mint(lasting.value, inDays(120)),
      withinNinetyDays: await mint(lasting.value, inDays(60)),
    }).toEqual({
      noExpiry: [400, "EXPIRY_REQUIRED"],
      pastCallingKey: [400, "EXPIRY_AFTER_CALLING_KEY"],
      pastNinetyDays: [400, "EXPIRY_TOO_LONG"],
      withinNinetyDays: [201, undefined],
    })
  })

  test("should refuse a key without messages:write creating or retargeting a webhook", async () => {
    const { client, workspaceId } = await seed()
    const { botId, streamId } = await seedPersonalBot(client, workspaceId)
    const otherChannel = await createChannel(client, workspaceId, `hooks-other-${seedCount}-${runId}`, "public")
    const reader = await createUserKey(client, workspaceId, {
      name: "reader",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.BOTS_CREATE_PERSONAL],
    })
    const existing = await webApi<{ data: { webhook: { id: string } } }>(
      client,
      "POST",
      workspaceId,
      `/bots/${botId}/webhooks`,
      { name: "by session", streamId }
    )
    expect(existing.status).toBe(201)

    const create = await asKey(workspaceId, reader.value, "POST", `/bots/${botId}/webhooks`, {
      name: "sneaky",
      streamId,
    })
    const retarget = await asKey(
      workspaceId,
      reader.value,
      "PATCH",
      `/bots/${botId}/webhooks/${existing.data.data.webhook.id}`,
      { streamId: otherChannel.id }
    )
    const { rows } = await pool.query<{ stream_id: string }>(
      `SELECT stream_id FROM incoming_webhooks WHERE workspace_id = $1 AND bot_id = $2`,
      [workspaceId, botId]
    )

    expect({
      create: [create.status, create.data.code],
      retarget: [retarget.status, retarget.data.code],
      hookStreams: rows.map((row) => row.stream_id),
    }).toEqual({
      create: [403, "INSUFFICIENT_SCOPE"],
      retarget: [403, "INSUFFICIENT_SCOPE"],
      hookStreams: [streamId],
    })
  })

  test("should let a key touch only itself and keys it created, while a session reaches every key the user owns", async () => {
    const { client, workspaceId, parent } = await seed()
    const readOnly = { scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ] }
    const sibling = await createUserKey(client, workspaceId, { name: "sibling", ...readOnly })
    const otherSibling = await createUserKey(client, workspaceId, { name: "other sibling", ...readOnly })
    const mintChild = async (name: string) => {
      const minted = await asKey<MintedKey>(workspaceId, parent.value, "POST", "/me/api-keys", {
        name,
        ...readOnly,
        expiresAt: inDays(10),
      })
      return minted.data.data.key.id
    }
    const child = await mintChild("child")
    const sessionRevokedChild = await mintChild("child for the session")

    const siblingRevoke = await asKey(workspaceId, parent.value, "POST", `/me/api-keys/${sibling.id}/revoke`)
    const siblingRename = await asKey(workspaceId, parent.value, "PATCH", `/me/api-keys/${sibling.id}`, {
      apiVersion: null,
    })
    const childRevoke = await asKey(workspaceId, parent.value, "POST", `/me/api-keys/${child}/revoke`)
    const sessionSibling = await webApi(client, "POST", workspaceId, `/me/api-keys/${otherSibling.id}/revoke`)
    const sessionChild = await webApi(client, "POST", workspaceId, `/me/api-keys/${sessionRevokedChild}/revoke`)

    expect({
      siblingRevoke: [siblingRevoke.status, siblingRevoke.data.code],
      siblingRename: [siblingRename.status, siblingRename.data.code],
      childRevoke: childRevoke.status,
      sessionSibling: sessionSibling.status,
      sessionChild: sessionChild.status,
      rows: await keyRows(workspaceId, [sibling.id, otherSibling.id, child, sessionRevokedChild]),
    }).toEqual({
      siblingRevoke: [404, "NOT_FOUND"],
      siblingRename: [404, "NOT_FOUND"],
      childRevoke: 204,
      sessionSibling: 204,
      sessionChild: 204,
      rows: [
        { id: sibling.id, created_by_key_id: null, revoked: false },
        { id: otherSibling.id, created_by_key_id: null, revoked: true },
        { id: child, created_by_key_id: parent.id, revoked: true },
        { id: sessionRevokedChild, created_by_key_id: parent.id, revoked: true },
      ],
    })
  })

  test("should ask a human before a user key archives a bot, and let a browser session archive directly", async () => {
    const { client, workspaceId, parent } = await seed()
    const bot = await createBot(client, workspaceId, { type: "shared", name: "Deploys", slug: `deploys-${runId}` })
    const archivedAt = async () => {
      const { rows } = await pool.query<{ archived: boolean }>(
        `SELECT archived_at IS NOT NULL AS archived FROM bots WHERE workspace_id = $1 AND id = $2`,
        [workspaceId, bot.id]
      )
      return rows[0]!.archived
    }

    const byKey = await asKey(workspaceId, parent.value, "POST", `/bots/${bot.id}/archive`)
    const archivedAfterKey = await archivedAt()
    const bySession = await webApi<{ data: { archivedAt: string | null } }>(
      client,
      "POST",
      workspaceId,
      `/bots/${bot.id}/archive`
    )

    expect({
      byKey: [byKey.status, byKey.data.code],
      archivedAfterKey,
      bySession: [bySession.status, typeof bySession.data.data.archivedAt],
      archivedAfterSession: await archivedAt(),
    }).toEqual({
      byKey: [403, "APPROVAL_REQUIRED"],
      archivedAfterKey: false,
      bySession: [200, "string"],
      archivedAfterSession: true,
    })
  })

  test("should refuse a member's session a personal key with an admin scope the member does not hold", async () => {
    const { workspaceId } = await seed()
    const member = new TestClient()
    await loginAs(member, `keys-admin-member-${seedCount}-${runId}@test.com`, `Member ${seedCount}`)
    await joinWorkspace(member, workspaceId, "member")

    const refused = await webApi<ErrorBody>(member, "POST", workspaceId, "/me/api-keys", {
      name: "would-be admin",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
      expiresAt: inDays(7),
    })
    const allowed = await webApi(member, "POST", workspaceId, "/me/api-keys", {
      name: "reader",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    })

    expect({ refused: [refused.status, refused.data.code], allowed: allowed.status }).toEqual({
      refused: [403, "SCOPE_NOT_HELD"],
      allowed: 201,
    })
  })

  test("should forbid a member from managing a shared bot", async () => {
    const { client, workspaceId } = await seed()
    const bot = await createBot(client, workspaceId, { type: "shared", name: "Shared", slug: `shared-${runId}` })
    const member = new TestClient()
    await loginAs(member, `keys-member-${seedCount}-${runId}@test.com`, `Member ${seedCount}`)
    await joinWorkspace(member, workspaceId, "member")

    const rename = await webApi<ErrorBody>(member, "PATCH", workspaceId, `/bots/${bot.id}`, { name: "Mine now" })
    const mintKey = await webApi<ErrorBody>(member, "POST", workspaceId, `/bots/${bot.id}/keys`, {
      name: "sneaky",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    })
    const archive = await webApi<ErrorBody>(member, "POST", workspaceId, `/bots/${bot.id}/archive`)

    expect({
      rename: [rename.status, rename.data.code],
      mintKey: [mintKey.status, mintKey.data.code],
      archive: [archive.status, archive.data.code],
    }).toEqual({
      rename: [403, "FORBIDDEN"],
      mintKey: [403, "FORBIDDEN"],
      archive: [403, "FORBIDDEN"],
    })
  })
})
