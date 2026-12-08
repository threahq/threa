import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { tablesWithTenancyColumn, tenancyViolations } from "@threahq/backend-common/test-database"
import { workspaceIdExemptTables, workspaceIdNullableTables } from "../../../../eslint/threa-plugin.js"
import { setupIsolatedTestDatabase } from "./setup"

describe("workspace_id on every table", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("workspace_id_everywhere")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 30_000)

  afterAll(async () => {
    await cleanup()
  }, 30_000)

  test("every table carries workspace_id NOT NULL unless allowlisted", async () => {
    const rows = await tablesWithTenancyColumn(pool, "workspace_id")
    const existing = new Set(rows.map((row) => row.table))
    const violations = [
      ...tenancyViolations(rows, {
        column: "workspace_id",
        exempt: workspaceIdExemptTables,
        nullable: workspaceIdNullableTables.threa,
      }),
      ...Object.keys(workspaceIdExemptTables)
        .filter((table) => !existing.has(table))
        .map((table) => ({ table, problem: "exempt table does not exist" })),
    ]

    expect(violations).toEqual([])
  })
})
