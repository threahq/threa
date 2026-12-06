import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import path from "node:path"
import type { Pool } from "pg"
import { createMigrator } from "@threahq/backend-common"
import { MEMORY_MIGRATIONS_DIR } from "@threahq/memory"
import { BACKEND_MIGRATIONS_DIR, THREA_MIGRATION_DIRS } from "../../src/db/migrations"
import { setupEmptyTestDatabase } from "./setup"

const MEMORY_TABLES = [
  "memos",
  "memo_pending_items",
  "memo_stream_state",
  "conversations",
  "message_conversation_state",
]
const MEMORY_MIGRATIONS = readdirSync(MEMORY_MIGRATIONS_DIR).filter((name) => name.endsWith(".sql"))
/** The memory set Threa's legacy migrations already built; later memory migrations are real changes to both hosts. */
const MEMORY_BASELINE = MEMORY_MIGRATIONS.filter((name) => name.endsWith("_memory_baseline.sql"))
const readMigration = (name: string) => Bun.file(path.join(MEMORY_MIGRATIONS_DIR, name)).text()

/**
 * Every catalog row the memory baseline could touch. An oid or xmin moves when an object is recreated or redefined,
 * even to an identical definition.
 */
async function catalogSnapshot(pool: Pool) {
  const [functions, triggers, constraints, relations, indexes, columns] = await Promise.all([
    pool.query(`
      SELECT p.oid::text AS oid, p.xmin::text AS xmin, p.proname, pg_get_functiondef(p.oid) AS def
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      ORDER BY p.proname, p.oid
    `),
    pool.query(`
      SELECT t.oid::text AS oid, t.xmin::text AS xmin, t.tgname, pg_get_triggerdef(t.oid) AS def
      FROM pg_trigger t
      WHERE NOT t.tgisinternal
      ORDER BY t.tgname, t.oid
    `),
    pool.query(
      `SELECT c.oid::text AS oid, c.xmin::text AS xmin, c.conname, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
       WHERE c.conrelid = ANY (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1))
       ORDER BY c.conname`,
      [MEMORY_TABLES]
    ),
    pool.query(
      `SELECT c.oid::text AS oid, c.relname
       FROM pg_class c
       LEFT JOIN pg_index i ON i.indexrelid = c.oid
       WHERE c.relnamespace = 'public'::regnamespace
         AND (c.relname = ANY($1) OR i.indrelid = ANY (SELECT oid FROM pg_class WHERE relname = ANY($1)))
       ORDER BY c.relname`,
      [MEMORY_TABLES]
    ),
    pool.query(
      `SELECT tablename, indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = ANY($1)
       ORDER BY tablename, indexname`,
      [MEMORY_TABLES]
    ),
    pool.query(
      `SELECT table_name, column_name, ordinal_position, data_type, udt_name, is_nullable, column_default,
              is_generated, generation_expression
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1)
       ORDER BY table_name, ordinal_position`,
      [MEMORY_TABLES]
    ),
  ])
  return {
    functions: functions.rows,
    triggers: triggers.rows,
    constraints: constraints.rows,
    relations: relations.rows,
    indexes: indexes.rows,
    columns: columns.rows,
  }
}

describe("memory migrations on Threa's schema", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const database = await setupEmptyTestDatabase("migration_idempotency")
    pool = database.pool
    cleanup = database.cleanup
    await createMigrator(pool, [BACKEND_MIGRATIONS_DIR], { quiet: true }).up()
  }, 180_000)

  afterAll(async () => {
    await cleanup?.()
  })

  test("should change no function, trigger, constraint, index or column with the memory baseline when Threa's legacy set already built the tables, and record the memory set that a second run leaves unchanged", async () => {
    const legacyOnly = await catalogSnapshot(pool)
    for (const name of MEMORY_BASELINE) await pool.query(await readMigration(name))
    const afterBaseline = await catalogSnapshot(pool)

    await createMigrator(pool, THREA_MIGRATION_DIRS, { quiet: true }).up()
    const afterFirstRun = await catalogSnapshot(pool)
    const recorded = await pool.query<{ name: string }>(
      "SELECT name FROM umzug_migrations WHERE name = ANY($1) ORDER BY name",
      [MEMORY_MIGRATIONS]
    )

    await createMigrator(pool, THREA_MIGRATION_DIRS, { quiet: true }).up()
    for (const name of MEMORY_MIGRATIONS) await pool.query(await readMigration(name))
    const afterSecondRun = await catalogSnapshot(pool)

    expect({
      memoryTablesBuilt: legacyOnly.relations.filter((row) => MEMORY_TABLES.includes(row.relname)).length,
      afterBaseline,
      recorded: recorded.rows.map((row) => row.name),
      afterSecondRun,
    }).toEqual({
      memoryTablesBuilt: MEMORY_TABLES.length,
      afterBaseline: legacyOnly,
      recorded: MEMORY_MIGRATIONS.sort(),
      afterSecondRun: afterFirstRun,
    })
  })

  test("should run the memory baseline to completion without waiting on a session that holds an uncommitted write on each indexed table", async () => {
    const writer = await pool.connect()
    const migrator = await pool.connect()
    try {
      await writer.query("BEGIN")
      await writer.query(`
        INSERT INTO conversations (id, stream_id, workspace_id) VALUES ('conv_lock', 'stream_lock', 'ws_lock');
        INSERT INTO memos (id, workspace_id, memo_type, source_message_id, title, abstract, source_message_ids, participant_ids, knowledge_type)
        VALUES ('memo_lock', 'ws_lock', 'message', 'msg_lock', 'Lock', 'Lock', '{msg_lock}', '{}', 'context');
        INSERT INTO message_conversation_state (message_id, workspace_id, stream_id, conversation_id, state)
        VALUES ('msg_lock', 'ws_lock', 'stream_lock', 'conv_lock', 'settling');
        INSERT INTO memo_pending_items (id, workspace_id, stream_id, item_type, item_id)
        VALUES ('pending_lock', 'ws_lock', 'stream_lock', 'message', 'msg_lock');
      `)

      await migrator.query("SET lock_timeout = '1s'")
      const outcomes: string[] = []
      for (const name of MEMORY_BASELINE) {
        try {
          await migrator.query(await readMigration(name))
          outcomes.push(`${name}: completed`)
        } catch (error) {
          outcomes.push(`${name}: ${(error as Error).message}`)
        }
      }

      expect(outcomes).toEqual(["20261206120002_memory_baseline.sql: completed"])
    } finally {
      await migrator.query("RESET lock_timeout")
      await writer.query("ROLLBACK")
      migrator.release()
      writer.release()
    }
  })
})
