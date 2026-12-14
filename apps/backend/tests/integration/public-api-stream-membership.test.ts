import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { TestClient, createChannel, createUserKey, createWorkspace, getUserId, joinWorkspace, loginAs } from "../client"
import { createTestServerPool } from "./setup"

const runId = Math.random().toString(36).slice(2, 8)
let seedCount = 0

const inThirtyDays = () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()

interface WireStream {
  id: string
  type: string
  slug?: string
  visibility: string
}

interface Body {
  data?: WireStream
  code?: string
}

describe("public API stream creation and membership", () => {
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
    const owner = await loginAs(ownerClient, `stream-owner-${seedCount}-${runId}@test.com`, `Owner ${seedCount}`)
    const workspace = await createWorkspace(ownerClient, `Streams ${seedCount} ${runId}`)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, owner.id]
    )
    const bobClient = new TestClient()
    const bob = await loginAs(bobClient, `stream-bob-${seedCount}-${runId}@test.com`, `Bob ${seedCount}`)
    await joinWorkspace(bobClient, workspace.id, "member")

    const key = await createUserKey(ownerClient, workspace.id, {
      name: "laptop",
      scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE, WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
      expiresAt: inThirtyDays(),
    })
    return {
      ownerClient,
      bobClient,
      workspaceId: workspace.id,
      ownerId: await getUserId(ownerClient, workspace.id, owner.id),
      bobId: await getUserId(ownerClient, workspace.id, bob.id),
      key: key.value,
    }
  }

  type Seeded = Awaited<ReturnType<typeof seed>>

  function asKey(seeded: Seeded, method: string, path: string, body?: unknown, key = seeded.key) {
    return new TestClient().request<Body>(method, `/api/v1/workspaces/${seeded.workspaceId}${path}`, body, {
      Authorization: `Bearer ${key}`,
    })
  }

  async function memberIds(streamId: string): Promise<string[]> {
    const { rows } = await pool.query<{ member_id: string }>(
      "SELECT member_id FROM stream_members WHERE stream_id = $1 ORDER BY member_id",
      [streamId]
    )
    return rows.map((row) => row.member_id)
  }

  test("should create a public channel with the caller as member", async () => {
    const seeded = await seed()
    const created = await asKey(seeded, "POST", "/streams", {
      type: "channel",
      slug: `general-${runId}`,
      visibility: "public",
    })

    expect(created.status).toBe(201)
    expect(created.data.data).toMatchObject({ type: "channel", slug: `general-${runId}`, visibility: "public" })
    expect(await memberIds(created.data.data!.id)).toEqual([seeded.ownerId])
  })

  test("should open a DM once and return the same stream on repeat", async () => {
    const seeded = await seed()
    const first = await asKey(seeded, "POST", "/streams", { type: "dm", userId: seeded.bobId })
    const again = await asKey(seeded, "POST", "/streams", { type: "dm", userId: seeded.bobId })

    expect(first.status).toBe(201)
    expect(first.data.data?.type).toBe("dm")
    expect(again.data.data?.id).toBe(first.data.data!.id)
    expect(await memberIds(first.data.data!.id)).toEqual([seeded.ownerId, seeded.bobId].sort())
  })

  test("should join a public channel and refuse a private one the caller cannot see", async () => {
    const seeded = await seed()
    const open = await createChannel(seeded.bobClient, seeded.workspaceId, `open-${runId}`, "public")
    const closed = await createChannel(seeded.bobClient, seeded.workspaceId, `closed-${runId}`, "private")

    const joined = await asKey(seeded, "POST", `/streams/${open.id}/join`)
    const refused = await asKey(seeded, "POST", `/streams/${closed.id}/join`)

    expect(joined.status).toBe(200)
    expect(joined.data.data?.id).toBe(open.id)
    expect(await memberIds(open.id)).toContain(seeded.ownerId)
    expect(refused.status).toBe(404)
    expect(await memberIds(closed.id)).not.toContain(seeded.ownerId)
  })

  test("should add and remove a channel member", async () => {
    const seeded = await seed()
    const channel = await createChannel(seeded.ownerClient, seeded.workspaceId, `team-${runId}`, "private")

    const added = await asKey(seeded, "POST", `/streams/${channel.id}/members`, { userId: seeded.bobId })
    expect(added.status).toBe(204)
    expect(await memberIds(channel.id)).toContain(seeded.bobId)

    const removed = await asKey(seeded, "DELETE", `/streams/${channel.id}/members/${seeded.bobId}`)
    expect(removed.status).toBe(204)
    expect(await memberIds(channel.id)).not.toContain(seeded.bobId)
  })

  test("should refuse a key without streams:write", async () => {
    const seeded = await seed()
    const readOnly = await createUserKey(seeded.ownerClient, seeded.workspaceId, {
      name: "reader",
      scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ],
      expiresAt: inThirtyDays(),
    })

    const refused = await asKey(
      seeded,
      "POST",
      "/streams",
      { type: "channel", slug: `nope-${runId}`, visibility: "public" },
      readOnly.value
    )

    expect({ status: refused.status, code: refused.data.code }).toEqual({ status: 403, code: "INSUFFICIENT_SCOPE" })
    const { rows } = await pool.query("SELECT 1 FROM streams WHERE workspace_id = $1 AND slug = $2", [
      seeded.workspaceId,
      `nope-${runId}`,
    ])
    expect(rows).toHaveLength(0)
  })
})
