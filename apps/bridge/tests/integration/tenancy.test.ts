import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { PLATFORM_MIGRATIONS_DIR, runMigrations } from "@threahq/backend-common"
import { tablesWithTenancyColumn, tenancyViolations, type TestDatabase } from "@threahq/backend-common/test-database"
import { workspaceIdExemptTables } from "../../../../eslint/threa-plugin.js"
import { BRIDGE_MIGRATION_DIRS } from "../../src/db/migrations"
import { createBridgeTestDatabase } from "../app"

describe("bridge schema", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createBridgeTestDatabase("tenancy", [PLATFORM_MIGRATIONS_DIR])
  })

  afterAll(async () => {
    await db?.cleanup()
  })

  test("every table the bridge migrations create carries tenant_id NOT NULL unless exempt", async () => {
    const platformTables = new Set((await tablesWithTenancyColumn(db.pool, "tenant_id")).map((row) => row.table))
    await runMigrations(db.pool, BRIDGE_MIGRATION_DIRS)
    const bridgeRows = (await tablesWithTenancyColumn(db.pool, "tenant_id")).filter(
      (row) => !platformTables.has(row.table)
    )

    expect(bridgeRows.map((row) => row.table)).toContain("slack_events")
    expect(
      tenancyViolations(bridgeRows, { column: "tenant_id", exempt: workspaceIdExemptTables, nullable: {} })
    ).toEqual([])
  })
})
