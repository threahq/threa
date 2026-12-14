import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash, randomUUID } from "crypto"
import type { Pool } from "pg"
import {
  CURRENT_API_VERSION,
  IDEMPOTENCY_KEY_HEADER,
  THREA_VERSION_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  THREA_APPROVAL_HEADER,
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
} from "@threahq/types"
import { TestClient, createUserKey, createWorkspace, loginAs } from "../client"
import { createTestServerPool } from "./setup"
import { IdempotencyService } from "../../src/features/public-api"

const runId = Math.random().toString(36).slice(2, 8)
let seedCount = 0

interface InviteResponse {
  data?: { sent: Array<{ id: string; email: string }>; skipped: Array<{ email: string; reason: string }> }
  code?: string
  details?: { approvalId: string }
}

describe("public API Idempotency-Key", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed() {
    seedCount += 1
    const ownerClient = new TestClient()
    const owner = await loginAs(ownerClient, `idem-owner-${seedCount}-${runId}@test.com`, `Owner ${seedCount}`)
    const workspace = await createWorkspace(ownerClient, `Idempotency ${seedCount} ${runId}`)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, owner.id]
    )
    const mintKey = (name: string) =>
      createUserKey(ownerClient, workspace.id, {
        name,
        scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE, WORKSPACE_PERMISSION_SCOPES.USERS_READ],
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      })
    return { ownerClient, workspaceId: workspace.id, key: await mintKey("laptop"), otherKey: await mintKey("ci") }
  }

  type Seeded = Awaited<ReturnType<typeof seed>>

  function email(label: string): string {
    return `idem-${label}-${seedCount}-${runId}@test.com`
  }

  function invite(
    seeded: Seeded,
    body: { emails: string[]; role?: string },
    headers: Record<string, string>,
    apiKey = seeded.key.value
  ) {
    return new TestClient().request<InviteResponse>(
      "POST",
      `/api/v1/workspaces/${seeded.workspaceId}/invitations`,
      body,
      {
        Authorization: `Bearer ${apiKey}`,
        ...headers,
      }
    )
  }

  async function invitedEmails(workspaceId: string): Promise<string[]> {
    const { rows } = await pool.query<{ email: string }>(
      "SELECT email FROM workspace_invitations WHERE workspace_id = $1 ORDER BY email",
      [workspaceId]
    )
    return rows.map((row) => row.email)
  }

  function keyRow(seeded: Seeded, idempotencyKey: string, keyId = seeded.key.id) {
    return {
      workspaceId: seeded.workspaceId,
      credential: `user_key:${keyId}`,
      keyHash: createHash("sha256").update(idempotencyKey).digest("hex"),
    }
  }

  async function storedRow(seeded: Seeded, idempotencyKey: string) {
    const ref = keyRow(seeded, idempotencyKey)
    const { rows } = await pool.query<{ status: string; response: unknown }>(
      `SELECT status, response FROM public_api_idempotency_keys
       WHERE workspace_id = $1 AND credential = $2 AND key_hash = $3`,
      [ref.workspaceId, ref.credential, ref.keyHash]
    )
    return rows[0] ?? null
  }

  async function markInProgress(seeded: Seeded, idempotencyKey: string, claimedSecondsAgo: number) {
    const ref = keyRow(seeded, idempotencyKey)
    await pool.query(
      `UPDATE public_api_idempotency_keys
       SET status = 'in_progress', response = NULL, claimed_at = NOW() - $4::int * INTERVAL '1 second'
       WHERE workspace_id = $1 AND credential = $2 AND key_hash = $3`,
      [ref.workspaceId, ref.credential, ref.keyHash, claimedSecondsAgo]
    )
  }

  test("should replay the first response when the same key and body are sent twice", async () => {
    const seeded = await seed()
    const headers = { [IDEMPOTENCY_KEY_HEADER]: randomUUID() }
    const body = { emails: [email("replay")] }

    const first = await invite(seeded, body, headers)
    const second = await invite(seeded, body, headers)

    expect({
      first: { status: first.status, replayed: first.headers.get(IDEMPOTENT_REPLAYED_HEADER) },
      second: { status: second.status, replayed: second.headers.get(IDEMPOTENT_REPLAYED_HEADER), body: second.data },
      invited: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      first: { status: 201, replayed: null },
      second: { status: 201, replayed: "true", body: first.data },
      invited: body.emails,
    })
  })

  test("should refuse a key reused for a different request", async () => {
    const seeded = await seed()
    const headers = { [IDEMPOTENCY_KEY_HEADER]: randomUUID() }

    const first = await invite(seeded, { emails: [email("first")] }, headers)
    const reused = await invite(seeded, { emails: [email("second")] }, headers)

    expect({
      first: first.status,
      reused: { status: reused.status, code: reused.data.code },
      invited: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      first: 201,
      reused: { status: 422, code: "IDEMPOTENCY_KEY_REUSED" },
      invited: [email("first")],
    })
  })

  test("should refuse a key replayed under a different Threa-Version instead of replaying the other version's body", async () => {
    const seeded = await seed()
    const idempotencyKey = randomUUID()
    const body = { emails: [email("versioned")] }

    const first = await invite(seeded, body, {
      [IDEMPOTENCY_KEY_HEADER]: idempotencyKey,
      [THREA_VERSION_HEADER]: CURRENT_API_VERSION,
    })
    const otherVersion = await invite(seeded, body, {
      [IDEMPOTENCY_KEY_HEADER]: idempotencyKey,
      [THREA_VERSION_HEADER]: "2026-12-06",
    })

    expect({
      first: first.status,
      otherVersion: { status: otherVersion.status, code: otherVersion.data.code },
      invited: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      first: 201,
      otherVersion: { status: 422, code: "IDEMPOTENCY_KEY_REUSED" },
      invited: body.emails,
    })
  })

  test("should run the same key from two credentials as two requests", async () => {
    const seeded = await seed()
    const headers = { [IDEMPOTENCY_KEY_HEADER]: "shared-key" }

    const fromLaptop = await invite(seeded, { emails: [email("laptop")] }, headers)
    const fromCi = await invite(seeded, { emails: [email("ci")] }, headers, seeded.otherKey.value)

    expect({
      laptop: { status: fromLaptop.status, replayed: fromLaptop.headers.get(IDEMPOTENT_REPLAYED_HEADER) },
      ci: { status: fromCi.status, replayed: fromCi.headers.get(IDEMPOTENT_REPLAYED_HEADER) },
      invited: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      laptop: { status: 201, replayed: null },
      ci: { status: 201, replayed: null },
      invited: [email("ci"), email("laptop")],
    })
  })

  test("should answer 409 while a request with the key is still running, and rerun it once its lease lapsed", async () => {
    const seeded = await seed()
    const idempotencyKey = randomUUID()
    const headers = { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }
    const body = { emails: [email("lease")] }
    await invite(seeded, body, headers)

    await markInProgress(seeded, idempotencyKey, 0)
    const running = await invite(seeded, body, headers)
    await markInProgress(seeded, idempotencyKey, 120)
    const reclaimed = await invite(seeded, body, headers)

    expect({
      running: { status: running.status, code: running.data.code },
      reclaimed: {
        status: reclaimed.status,
        replayed: reclaimed.headers.get(IDEMPOTENT_REPLAYED_HEADER),
        skipped: reclaimed.data.data?.skipped,
      },
      row: (await storedRow(seeded, idempotencyKey))?.status,
    }).toEqual({
      running: { status: 409, code: "IDEMPOTENCY_KEY_IN_PROGRESS" },
      reclaimed: { status: 201, replayed: null, skipped: [{ email: email("lease"), reason: "pending_invitation" }] },
      row: "completed",
    })
  })

  test("should not keep APPROVAL_REQUIRED, so the approved retry with the same key runs and is then replayed", async () => {
    const seeded = await seed()
    const idempotencyKey = randomUUID()
    const body = { emails: [email("admin")], role: WORKSPACE_ROLE_SLUGS.ADMIN }
    const headers = { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }

    const asked = await invite(seeded, body, headers)
    const rowAfterAsk = await storedRow(seeded, idempotencyKey)
    const answered = await seeded.ownerClient.post(
      `/api/workspaces/${seeded.workspaceId}/decisions/${asked.data.details!.approvalId}/resolve`,
      { optionId: "approve", version: 1 }
    )
    expect(answered.status).toBe(200)
    const polled = await new TestClient().request<{ data: { token: string } }>(
      "GET",
      `/api/v1/workspaces/${seeded.workspaceId}/approvals/${asked.data.details!.approvalId}`,
      undefined,
      { Authorization: `Bearer ${seeded.key.value}` }
    )
    const approved = await invite(seeded, body, { ...headers, [THREA_APPROVAL_HEADER]: polled.data.data.token })
    const replayed = await invite(seeded, body, headers)

    expect({
      asked: { status: asked.status, code: asked.data.code },
      rowAfterAsk,
      approved: { status: approved.status, replayed: approved.headers.get(IDEMPOTENT_REPLAYED_HEADER) },
      replayed: {
        status: replayed.status,
        replayed: replayed.headers.get(IDEMPOTENT_REPLAYED_HEADER),
        body: replayed.data,
      },
      invited: await invitedEmails(seeded.workspaceId),
    }).toEqual({
      asked: { status: 403, code: "APPROVAL_REQUIRED" },
      rowAfterAsk: null,
      approved: { status: 201, replayed: null },
      replayed: { status: 201, replayed: "true", body: approved.data },
      invited: body.emails,
    })
  })

  test("should return a new key's token again on replay, but never store it readable", async () => {
    const seeded = await seed()
    const idempotencyKey = randomUUID()
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    const createKey = () =>
      new TestClient().request<{ data: { key: { id: string }; value: string } }>(
        "POST",
        `/api/v1/workspaces/${seeded.workspaceId}/me/api-keys`,
        { name: "minted", scopes: [WORKSPACE_PERMISSION_SCOPES.USERS_READ], expiresAt },
        { Authorization: `Bearer ${seeded.key.value}`, [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }
      )

    const first = await createKey()
    const second = await createKey()
    const { rows: minted } = await pool.query<{ id: string }>(
      "SELECT id FROM user_api_keys WHERE workspace_id = $1 AND name = 'minted'",
      [seeded.workspaceId]
    )
    const stored = JSON.stringify((await storedRow(seeded, idempotencyKey))?.response)

    expect({
      first: first.status,
      second: { status: second.status, replayed: second.headers.get(IDEMPOTENT_REPLAYED_HEADER), body: second.data },
      minted: minted.map((row) => row.id),
      tokenStoredReadable: stored.includes(first.data.data.value),
    }).toEqual({
      first: 201,
      second: { status: 201, replayed: "true", body: first.data },
      minted: [first.data.data.key.id],
      tokenStoredReadable: false,
    })
  })

  test("should sweep expired keys and keep live ones", async () => {
    const seeded = await seed()
    const expiredKey = randomUUID()
    const liveKey = randomUUID()
    await invite(seeded, { emails: [email("expired")] }, { [IDEMPOTENCY_KEY_HEADER]: expiredKey })
    await invite(seeded, { emails: [email("live")] }, { [IDEMPOTENCY_KEY_HEADER]: liveKey })
    const expired = keyRow(seeded, expiredKey)
    await pool.query(
      `UPDATE public_api_idempotency_keys SET expires_at = NOW() - INTERVAL '1 second'
       WHERE workspace_id = $1 AND credential = $2 AND key_hash = $3`,
      [expired.workspaceId, expired.credential, expired.keyHash]
    )

    await new IdempotencyService({ pool }).deleteExpired()

    expect({
      expired: await storedRow(seeded, expiredKey),
      live: (await storedRow(seeded, liveKey))?.status,
    }).toEqual({ expired: null, live: "completed" })
  })

  test("should ignore the header on a GET and refuse a malformed key on a write", async () => {
    const seeded = await seed()
    const headers = { Authorization: `Bearer ${seeded.key.value}`, [IDEMPOTENCY_KEY_HEADER]: randomUUID() }
    const list = () =>
      new TestClient().request("GET", `/api/v1/workspaces/${seeded.workspaceId}/invitations`, undefined, headers)

    const firstList = await list()
    const secondList = await list()
    const malformed = await invite(seeded, { emails: [email("malformed")] }, { [IDEMPOTENCY_KEY_HEADER]: "é" })
    const { rows } = await pool.query("SELECT 1 FROM public_api_idempotency_keys WHERE workspace_id = $1", [
      seeded.workspaceId,
    ])

    expect({
      lists: [firstList.status, secondList.status],
      replayed: secondList.headers.get(IDEMPOTENT_REPLAYED_HEADER),
      malformed: { status: malformed.status, code: malformed.data.code },
      stored: rows,
    }).toEqual({
      lists: [200, 200],
      replayed: null,
      malformed: { status: 400, code: "INVALID_IDEMPOTENCY_KEY" },
      stored: [],
    })
  })
})
