import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { runMigrations } from "@threahq/backend-common"
import { MEMORY_SERVICE_MIGRATION_DIRS } from "../../src/db/migrations"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { createTestDatabase } from "../database"

describe("memory service migrations", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase("migrations")
  })

  afterAll(async () => {
    await db?.cleanup()
  })

  test("a fresh database migrates from all four sources, and again without error", async () => {
    await runMigrations(db.pool, MEMORY_SERVICE_MIGRATION_DIRS)
    await runMigrations(db.pool, MEMORY_SERVICE_MIGRATION_DIRS)

    const tables = await db.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1)
       ORDER BY table_name`,
      [
        [
          "ai_daily_spend",
          "device_authorizations",
          "ingest_refs",
          "ingest_users",
          "integration_keys",
          "personal_keys",
          "messages",
          "memos",
          "outbox",
          "queue_messages",
        ],
      ]
    )
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "ai_daily_spend",
      "device_authorizations",
      "ingest_refs",
      "ingest_users",
      "integration_keys",
      "memos",
      "messages",
      "outbox",
      "personal_keys",
      "queue_messages",
    ])
  })
})
