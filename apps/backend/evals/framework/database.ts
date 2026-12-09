import { Pool } from "pg"
import { createMigrator } from "@threahq/backend-common"
import { createDatabasePool } from "../../src/db"
import { THREA_MIGRATION_DIRS } from "../../src/db/migrations"
import type { DatabaseOptions } from "./types"
import { SIM_CLOCK_POOL_CONFIG, SimClock, assertClockMatches } from "./sim-clock"

const ADMIN_DATABASE_URL = "postgresql://threa:threa@localhost:5454/postgres"
const DATABASE_HOST = "postgresql://threa:threa@localhost:5454"

function createQuietMigrator(pool: Pool) {
  return createMigrator(pool, THREA_MIGRATION_DIRS, { quiet: true })
}

const EVAL_DATABASE_PREFIX = "threa_eval_"

function generateEvalDatabaseName(label?: string): string {
  const timestamp = Date.now()
  const suffix = label ? `_${label.replace(/[^a-z0-9]/gi, "_").toLowerCase()}` : ""
  return `${EVAL_DATABASE_PREFIX}${timestamp}${suffix}`
}

async function createEvalDatabase(name: string): Promise<void> {
  const adminPool = new Pool({ connectionString: ADMIN_DATABASE_URL })

  try {
    const result = await adminPool.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])

    if (result.rows.length === 0) {
      await adminPool.query(`CREATE DATABASE "${name}" TEMPLATE template0`)
    }
  } finally {
    await adminPool.end()
  }
}

async function dropEvalDatabase(name: string): Promise<void> {
  const adminPool = new Pool({ connectionString: ADMIN_DATABASE_URL })

  try {
    await adminPool.query(
      `
      SELECT pg_terminate_backend(pg_stat_activity.pid)
      FROM pg_stat_activity
      WHERE pg_stat_activity.datname = $1
        AND pid <> pg_backend_pid()
    `,
      [name]
    )

    await adminPool.query(`DROP DATABASE IF EXISTS "${name}"`)
  } finally {
    await adminPool.end()
  }
}

async function cloneFromTemplate(templateName: string, newName: string): Promise<void> {
  const adminPool = new Pool({ connectionString: ADMIN_DATABASE_URL })

  try {
    await adminPool.query(
      `
      SELECT pg_terminate_backend(pg_stat_activity.pid)
      FROM pg_stat_activity
      WHERE pg_stat_activity.datname = $1
        AND pid <> pg_backend_pid()
    `,
      [templateName]
    )

    await adminPool.query(`CREATE DATABASE "${newName}" TEMPLATE "${templateName}"`)
  } finally {
    await adminPool.end()
  }
}

export interface EvalTemplateResult {
  templateName: string
  clone: (label: string) => Promise<EvalDatabaseResult>
  cleanup: () => Promise<void>
}

export async function setupEvalTemplate(
  label: string,
  options: Pick<DatabaseOptions, "simClock"> = {}
): Promise<EvalTemplateResult> {
  const templateName = `threa_eval_template_${Date.now()}_${label.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`
  const poolConfig = options.simClock ? SIM_CLOCK_POOL_CONFIG : undefined

  await createEvalDatabase(templateName)
  const templatePool = createDatabasePool(`${DATABASE_HOST}/${templateName}`, poolConfig)
  try {
    if (options.simClock) await SimClock.install(templatePool, options.simClock)
    await createQuietMigrator(templatePool).up()
  } finally {
    await templatePool.end()
  }

  let cloneCounter = 0

  return {
    templateName,
    clone: async (cloneLabel: string): Promise<EvalDatabaseResult> => {
      const cloneName = `${templateName}_${++cloneCounter}_${cloneLabel.replace(/[^a-z0-9]/gi, "_").toLowerCase()}`
      await cloneFromTemplate(templateName, cloneName)

      const connectionString = `${DATABASE_HOST}/${cloneName}`
      const pool = createDatabasePool(connectionString, poolConfig)
      const clock = options.simClock ? await SimClock.attach(pool, options.simClock) : undefined

      return {
        pool,
        databaseName: cloneName,
        connectionString,
        clock,
        cleanup: async () => {
          await pool.end()
          await dropEvalDatabase(cloneName)
        },
      }
    },
    cleanup: async () => {
      await dropEvalDatabase(templateName)
    },
  }
}

export interface EvalDatabaseResult {
  pool: Pool
  databaseName: string
  connectionString: string
  clock: SimClock | undefined
  cleanup: () => Promise<void>
}

export async function setupEvalDatabase(options: DatabaseOptions = {}): Promise<EvalDatabaseResult> {
  if (options.from && !options.from.startsWith(EVAL_DATABASE_PREFIX)) {
    throw new Error(`--from-db must name a kept eval database (${EVAL_DATABASE_PREFIX}…), got ${options.from}`)
  }
  const databaseName = generateEvalDatabaseName(options.label)
  if (options.from) {
    await cloneFromTemplate(options.from, databaseName)
  } else {
    await createEvalDatabase(databaseName)
  }

  const connectionString = `${DATABASE_HOST}/${databaseName}`
  const pool = createDatabasePool(connectionString, options.simClock ? SIM_CLOCK_POOL_CONFIG : undefined)

  let clock: SimClock | undefined
  try {
    if (options.from) {
      await assertClockMatches(pool, options.from, options.simClock !== undefined)
      if (options.simClock) clock = await SimClock.resume(pool)
    } else if (options.simClock) {
      clock = await SimClock.install(pool, options.simClock)
    }
    await createQuietMigrator(pool).up()
  } catch (error) {
    await pool.end()
    await dropEvalDatabase(databaseName)
    throw error
  }

  return {
    pool,
    databaseName,
    connectionString,
    clock,
    cleanup: async () => {
      await pool.end()
      if (options.keep) {
        console.log(`Kept eval database ${databaseName}`)
        return
      }
      await dropEvalDatabase(databaseName)
    },
  }
}

const INFRA_TABLES = new Set([
  "umzug_migrations",
  "eval_clock",
  "outbox",
  "outbox_listeners",
  "outbox_dead_letters",
  "queue_messages",
  "queue_tokens",
  "cron_schedules",
  "cron_ticks",
  "socket_io_attachments",
  "sync_log",
  "sync_log_retention_state",
  "sync_log_sweep_state",
  "workspace_sync_sequences",
  "backfill_runs",
  "backfill_chunks",
  "batch_operation_leases",
  "access_log",
])

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

export async function copyDatabaseRows(target: Pool, sourceConnectionString: string): Promise<number> {
  const source = new URL(sourceConnectionString)
  const sourceName = decodeURIComponent(source.pathname.slice(1))
  const { rows: targetRows } = await target.query<{ name: string }>("SELECT current_database() AS name")
  for (const name of [sourceName, targetRows[0]!.name]) {
    if (!name.startsWith(EVAL_DATABASE_PREFIX)) throw new Error(`Refusing to copy rows with non-eval database ${name}`)
  }
  const server = `eval_copy_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`
  const client = await target.connect()
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS postgres_fdw")
    const { rows: portRows } = await client.query<{ port: string }>("SELECT current_setting('port') AS port")
    await client.query(
      `CREATE SERVER ${server} FOREIGN DATA WRAPPER postgres_fdw OPTIONS (host 'localhost', port '${portRows[0].port}', dbname '${sourceName}')`
    )
    await client.query(
      `CREATE USER MAPPING FOR CURRENT_USER SERVER ${server} OPTIONS (user '${decodeURIComponent(source.username)}', password '${decodeURIComponent(source.password)}')`
    )
    await client.query(`CREATE SCHEMA ${server}`)
    await client.query(`IMPORT FOREIGN SCHEMA public FROM SERVER ${server} INTO ${server}`)

    const { rows: tables } = await client.query<{ name: string; columns: string[]; key: string[] }>(`
      SELECT c.relname AS name,
        ARRAY(SELECT a.attname::text FROM pg_attribute a
              WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
              ORDER BY a.attnum) AS columns,
        ARRAY(SELECT a.attname::text FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
              WHERE i.indrelid = c.oid AND i.indisprimary ORDER BY a.attnum) AS key
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      ORDER BY c.relname
    `)

    await client.query("BEGIN")
    let copied = 0
    for (const table of tables) {
      if (INFRA_TABLES.has(table.name) || table.name === "message_link_previews") continue
      const local = `public.${ident(table.name)}`
      const remote = `${server}.${ident(table.name)}`
      if (table.key.length === 0) {
        const { rows } = await client.query(`SELECT 1 FROM ${remote} LIMIT 1`)
        if (rows.length > 0) throw new Error(`Cannot copy ${table.name}: it has rows and no primary key`)
        continue
      }
      const sameKey = table.key.map((column) => `p.${ident(column)} = s.${ident(column)}`).join(" AND ")
      const row = (alias: string) =>
        `ROW(${table.columns.map((column) => `${alias}.${ident(column)}`).join(", ")})::text`
      const { rows: differing } = await client.query<{ count: string }>(
        `SELECT count(*) FROM ${remote} s JOIN ${local} p ON ${sameKey} WHERE ${row("s")} IS DISTINCT FROM ${row("p")}`
      )
      if (Number(differing[0].count) > 0) {
        throw new Error(`Cannot copy ${table.name}: ${differing[0].count} rows share a key with different contents`)
      }
      const columns = table.columns.map(ident).join(", ")
      const sameUrl =
        table.name === "link_previews"
          ? " OR (p.workspace_id = s.workspace_id AND p.normalized_url = s.normalized_url)"
          : ""
      const inserted = await client.query(
        `INSERT INTO ${local} (${columns}) SELECT ${table.columns.map((column) => `s.${ident(column)}`).join(", ")}
         FROM ${remote} s WHERE NOT EXISTS (SELECT 1 FROM ${local} p WHERE ${sameKey}${sameUrl})`
      )
      copied += inserted.rowCount ?? 0
    }
    const links = await client.query(
      `INSERT INTO public.message_link_previews (workspace_id, message_id, link_preview_id, position)
       SELECT m.workspace_id, m.message_id, p.id, m.position
       FROM ${server}.message_link_previews m
       JOIN ${server}.link_previews s ON s.workspace_id = m.workspace_id AND s.id = m.link_preview_id
       JOIN public.link_previews p ON p.workspace_id = s.workspace_id AND p.normalized_url = s.normalized_url
       ON CONFLICT DO NOTHING`
    )
    copied += links.rowCount ?? 0
    await client.query("COMMIT")
    return copied
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    try {
      await client.query(`DROP SCHEMA IF EXISTS ${server} CASCADE; DROP SERVER IF EXISTS ${server} CASCADE`)
    } finally {
      client.release()
    }
  }
}
