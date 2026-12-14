import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  MissingDbScopeError,
  sql,
  withSystemScope,
  withWorkspaceScope,
  type DatabasePools,
} from "@threahq/backend-common"
import {
  assertSystemScopeSeesEveryRow,
  assertWorkspaceScopeCanQuery,
  createMemoryDatabasePools,
} from "../../src/db/pools"
import { startMemoryTestApp, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

const conversation = [
  author("U0SYNTHA1", "Synthetic Ada"),
  container("C0SYNTH01", "public", { name: "general" }),
  message("C0SYNTH01", 10, "U0SYNTHA1", "Synthetic launch moves to the second week of March"),
]

describe("memory service tenant isolation under row-level security", () => {
  let app: MemoryTestApp
  let pools: DatabasePools
  let workspaceA: string
  let workspaceB: string

  beforeAll(async () => {
    app = await startMemoryTestApp("tenant_isolation")
    pools = createMemoryDatabasePools(app.db.connectionString, { mainMax: 2, enforceRls: true })
    for (const workspace of [await app.createWorkspace(), await app.createWorkspace()]) {
      expect((await app.ingest(workspace.integrationKey, conversation)).status).toBe(200)
    }
    const workspaces = await app.db.pool.query<{ workspace_id: string }>(
      "SELECT DISTINCT workspace_id FROM messages ORDER BY 1"
    )
    ;[workspaceA, workspaceB] = workspaces.rows.map((row) => row.workspace_id)
  }, 60_000)

  afterAll(async () => {
    await Promise.all(Object.values(pools ?? {}).map((pool) => pool.end()))
    await app?.stop()
  })

  test("every table carrying workspace_id has row-level security and the isolation policy, and nothing else", async () => {
    const result = await app.db.pool.query<{ table: string; protected: boolean }>(`
      SELECT c.relname AS table,
        coalesce(c.relrowsecurity AND p.cmd = 'ALL' AND p.qual = p.with_check
          AND p.qual = '(workspace_id = current_setting(''app.workspace_id''::text, true))', false) AS protected
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
      LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'workspace_isolation'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
    `)
    const others = await app.db.pool.query<{ policy: string }>(
      "SELECT tablename || '.' || policyname AS policy FROM pg_policies WHERE schemaname = 'public' AND policyname <> 'workspace_isolation'"
    )

    expect({
      tables: result.rows.length > 20,
      unprotected: result.rows.filter((row) => !row.protected).map((row) => row.table),
      others: others.rows.map((row) => row.policy),
    }).toEqual({ tables: true, unprotected: [], others: [] })
  })

  test("a workspace-scoped query with no workspace filter sees and changes only its own workspace's rows", async () => {
    const outcome = await withWorkspaceScope(workspaceA, async () => {
      const visible = await pools.main.query<{ workspace_id: string }>("SELECT DISTINCT workspace_id FROM messages")
      const updated = await pools.main.query(
        sql`UPDATE messages SET content_markdown = 'x' WHERE workspace_id = ${workspaceB}`
      )
      const inserted = await pools.main
        .query(
          sql`INSERT INTO ai_daily_spend (workspace_id, day, spent_micro_usd) VALUES (${workspaceB}, CURRENT_DATE, 1)`
        )
        .then(
          () => "inserted",
          (error: { code?: string }) => error.code
        )
      return { visible: visible.rows.map((row) => row.workspace_id), updated: updated.rowCount, inserted }
    })
    const systemSees = await withSystemScope(() =>
      pools.main.query<{ count: number }>("SELECT count(DISTINCT workspace_id)::int AS count FROM messages")
    )

    expect({ ...outcome, systemSees: systemSees.rows[0]!.count }).toEqual({
      visible: [workspaceA],
      updated: 0,
      inserted: "42501",
      systemSees: 2,
    })
  })

  test("boot refuses a table whose policy would bind system scope", async () => {
    await app.db.superuserPool.query("ALTER TABLE ai_daily_spend FORCE ROW LEVEL SECURITY")
    try {
      await expect(withSystemScope(() => assertSystemScopeSeesEveryRow(pools.main))).rejects.toThrow(
        "Row-level security binds system scope on ai_daily_spend"
      )
    } finally {
      await app.db.superuserPool.query("ALTER TABLE ai_daily_spend NO FORCE ROW LEVEL SECURITY")
    }
    await withSystemScope(() => assertSystemScopeSeesEveryRow(pools.main))
  })

  test("boot refuses a login that cannot switch to the workspace role", async () => {
    const login = new URL(app.db.connectionString).username
    await app.db.superuserPool.query(`REVOKE threa_app FROM "${login}"`)
    try {
      const fresh = createMemoryDatabasePools(app.db.connectionString, { mainMax: 1, enforceRls: true })
      try {
        await expect(assertWorkspaceScopeCanQuery(fresh.main)).rejects.toThrow(
          'permission denied to set role "threa_app"'
        )
      } finally {
        await Promise.all(Object.values(fresh).map((pool) => pool.end()))
      }
    } finally {
      await app.db.superuserPool.query(`GRANT threa_app TO "${login}"`)
    }
    await assertWorkspaceScopeCanQuery(pools.main)
  })

  test("a checkout with no database scope is refused", async () => {
    const checkout = pools.main.query("SELECT 1")
    await expect(checkout).rejects.toBeInstanceOf(MissingDbScopeError)
  })
})
