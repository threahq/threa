import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import { Pool } from "pg"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { createTestServerPool, setupTestDatabase } from "./setup"
import { TestClient, createBot, createBotKey, createWorkspace, getUserId, loginAs } from "../client"
import { AccessLogRepository } from "../../src/features/access-log"
import { createPublicApiHandlers, type PublicApiDeps } from "../../src/features/public-api"
import { createRequireWorkspacePermission } from "../../src/middleware/workspace-permission"
import { accessLogId, botId, userId, workspaceId } from "../../src/lib/id"

interface WireAuditEvent {
  id: string
  actor: { id: string }
  onBehalfOfUserId: string | null
  ip: string | null
  userAgent: string | null
}

interface Page {
  data: WireAuditEvent[]
  hasMore: boolean
  cursor: string | null
}

describe("public API listAuditEvents", () => {
  let pool: Pool
  let handlers: ReturnType<typeof createPublicApiHandlers>
  const ws = workspaceId()
  const admin = userId()
  const member = userId()
  const other = userId()
  const bot = botId()
  const ids = { memberOwn: accessLogId(), botForMember: accessLogId(), others: accessLogId(), adminOwn: accessLogId() }

  const userReq = (id: string, scopes: string[], query: Record<string, unknown> = {}) =>
    ({
      workspaceId: ws,
      userApiKey: { id: "key_1", scopes: new Set(scopes) },
      user: { id },
      query,
    }) as unknown as Request

  async function list(req: Request): Promise<Page> {
    let payload: Page | undefined
    const res = {
      locals: {},
      json: (body: Page) => {
        payload = body
        return res
      },
    } as unknown as Response
    await handlers.listAuditEvents(req, res)
    return payload!
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    handlers = createPublicApiHandlers({ pool } as unknown as PublicApiDeps)

    const now = new Date()
    const at = (minute: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15, 12, minute))
    const row = (id: string, minute: number, actorType: "user" | "bot", actorId: string, onBehalfOf?: string) => ({
      id,
      workspaceId: ws,
      occurredAt: at(minute),
      actorType,
      actorId,
      onBehalfOfUserId: onBehalfOf ?? null,
      operation: "streams.read",
      accessKind: "read" as const,
      outcome: "success" as const,
      subjects: [{ type: "stream", id: "stream_a", fromSeq: 1, toSeq: 5 }],
      ip: "203.0.113.7",
      userAgent: "agent",
    })
    await AccessLogRepository.insertMany(pool, [
      row(ids.memberOwn, 1, "user", member),
      row(ids.botForMember, 2, "bot", bot, member),
      row(ids.others, 3, "user", other),
      row(ids.adminOwn, 4, "user", admin),
    ] as Parameters<typeof AccessLogRepository.insertMany>[1])
  })

  afterAll(async () => {
    await pool.query("DELETE FROM access_log WHERE workspace_id = $1", [ws])
    await pool.end()
  })

  test("should show a workspace:admin key every row, newest first, with ip only on its own rows", async () => {
    const page = await list(userReq(admin, [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]))

    expect(page.data.map((e) => [e.id, e.ip, e.userAgent])).toEqual([
      [ids.adminOwn, "203.0.113.7", "agent"],
      [ids.others, null, null],
      [ids.botForMember, null, null],
      [ids.memberOwn, null, null],
    ])
  })

  test("should show a member key only rows it acted in or was acted for", async () => {
    const page = await list(userReq(member, [WORKSPACE_PERMISSION_SCOPES.AUDIT_READ]))

    expect(page.data.map((e) => [e.id, e.ip])).toEqual([
      [ids.botForMember, null],
      [ids.memberOwn, "203.0.113.7"],
    ])
  })

  test("should page with after into disjoint pages", async () => {
    const scopes = [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]
    const first = await list(userReq(admin, scopes, { limit: "2" }))
    const second = await list(userReq(admin, scopes, { limit: "2", after: first.cursor }))

    expect({
      first: first.data.map((e) => e.id),
      firstHasMore: first.hasMore,
      second: second.data.map((e) => e.id),
      secondHasMore: second.hasMore,
    }).toEqual({
      first: [ids.adminOwn, ids.others],
      firstHasMore: true,
      second: [ids.botForMember, ids.memberOwn],
      secondHasMore: false,
    })
  })

  test("should page through rows that share a millisecond without skipping any", async () => {
    const wsBurst = workspaceId()
    const burst = [accessLogId(), accessLogId(), accessLogId()]
    const now = new Date()
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15, 13)).toISOString().slice(0, 19)
    try {
      for (const [i, id] of burst.entries()) {
        await AccessLogRepository.insertMany(pool, [
          {
            id,
            workspaceId: wsBurst,
            actorType: "user",
            actorId: admin,
            operation: "streams.read",
            accessKind: "read",
            outcome: "success",
          },
        ] as Parameters<typeof AccessLogRepository.insertMany>[1])
        await pool.query("UPDATE access_log SET occurred_at = $1::timestamptz WHERE id = $2", [
          `${day}.000${3 - i}00Z`,
          id,
        ])
      }

      const seen: string[] = []
      let after: string | null = null
      do {
        const query: Record<string, unknown> = after ? { limit: "1", after } : { limit: "1" }
        const req = {
          workspaceId: wsBurst,
          userApiKey: { id: "key_1", scopes: new Set([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN]) },
          user: { id: admin },
          query,
        } as unknown as Request
        const page = await list(req)
        seen.push(...page.data.map((e) => e.id))
        after = page.hasMore ? page.cursor : null
      } while (after)

      expect(seen).toEqual(burst)
    } finally {
      await pool.query("DELETE FROM access_log WHERE workspace_id = $1", [wsBurst])
    }
  })

  test("should log a personal bot's requests on behalf of its owner, and a shared bot's on behalf of no one", async () => {
    const serverPool = createTestServerPool()
    try {
      const client = new TestClient()
      const owner = await loginAs(client, `audit-bot-owner-${ws}@test.com`, "Bot Owner")
      const workspace = await createWorkspace(client, `Audit bots ${ws}`)
      const ownerId = await getUserId(client, workspace.id, owner.id)
      const personal = await createBot(client, workspace.id, { type: "personal", name: "Mine", slug: "mine" })
      const shared = await createBot(client, workspace.id, { type: "shared", name: "Ours", slug: "ours" })
      for (const bot of [personal, shared]) {
        const key = await createBotKey(client, workspace.id, bot.id, [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ])
        const res = await new TestClient().request("GET", `/api/v1/workspaces/${workspace.id}/streams`, undefined, {
          Authorization: `Bearer ${key}`,
        })
        expect(res.status).toBe(200)
      }

      let rows: { actor_id: string; on_behalf_of_user_id: string | null }[] = []
      for (let attempt = 0; attempt < 120 && rows.length < 2; attempt++) {
        ;({ rows } = await serverPool.query(
          `SELECT actor_id, on_behalf_of_user_id FROM access_log
           WHERE workspace_id = $1 AND actor_type = 'bot' AND operation = 'public_api.listStreams'
           ORDER BY actor_id`,
          [workspace.id]
        ))
        if (rows.length < 2) await new Promise((r) => setTimeout(r, 50))
      }

      expect(rows).toEqual(
        [
          { actor_id: personal.id, on_behalf_of_user_id: ownerId },
          { actor_id: shared.id, on_behalf_of_user_id: null },
        ].sort((a, b) => a.actor_id.localeCompare(b.actor_id))
      )
    } finally {
      await serverPool.end()
    }
  })

  test("should refuse a key without audit:read", () => {
    const requirePermission = createRequireWorkspacePermission()(WORKSPACE_PERMISSION_SCOPES.AUDIT_READ)
    let error: unknown
    requirePermission(
      userReq(member, [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ]),
      {} as Response,
      ((err?: unknown) => {
        error = err
      }) as NextFunction
    )

    expect(error).toMatchObject({ status: 403 })
  })
})
