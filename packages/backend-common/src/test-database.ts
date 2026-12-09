import { Pool } from "pg"
import { createDatabasePool } from "./db/index"

export interface TestDatabase {
  name: string
  connectionString: string
  pool: Pool
  /** Ends `pool` and drops the database. */
  cleanup: () => Promise<void>
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

async function withAdminPool<T>(baseUrl: string, fn: (admin: Pool) => Promise<T>): Promise<T> {
  const admin = new URL(baseUrl)
  admin.pathname = "/postgres"
  const pool = new Pool({ connectionString: admin.toString() })
  try {
    return await fn(pool)
  } finally {
    await pool.end()
  }
}

/**
 * An empty database of its own for one test file, named after `baseUrl`'s database plus `label` and a random suffix,
 * so concurrent runs on a shared server never meet. The base database itself is never created.
 */
export async function createTestDatabase(params: { baseUrl: string; label: string }): Promise<TestDatabase> {
  const base = new URL(params.baseUrl)
  const baseName = decodeURIComponent(base.pathname.slice(1))
  if (!baseName) throw new Error("The test database URL must include a database name")
  // eslint-disable-next-line threa/no-inline-id-minting -- a throwaway test database name, not a persisted id
  const name = `${baseName}_${params.label}_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`
  await withAdminPool(params.baseUrl, (admin) => admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`))
  const url = new URL(base)
  url.pathname = `/${name}`
  const connectionString = url.toString()
  const pool = createDatabasePool(connectionString, { max: 10 })
  return {
    name,
    connectionString,
    pool,
    cleanup: async () => {
      await pool.end()
      await withAdminPool(params.baseUrl, (admin) =>
        admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`)
      )
    },
  }
}

export interface TableTenancy {
  table: string
  hasColumn: boolean
  notNull: boolean
}

export interface TenancyViolation {
  table: string
  problem: string
}

export async function tablesWithTenancyColumn(pool: Pool, column: string): Promise<TableTenancy[]> {
  const result = await pool.query<{ table_name: string; has_column: boolean; not_null: boolean | null }>(
    `
      SELECT c.relname AS table_name,
             a.attnum IS NOT NULL AS has_column,
             a.attnotnull AS not_null
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attname = $1 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      ORDER BY c.relname
    `,
    [column]
  )
  return result.rows.map((row) => ({
    table: row.table_name,
    hasColumn: row.has_column,
    notNull: row.not_null === true,
  }))
}

export function tenancyViolations(
  rows: readonly TableTenancy[],
  params: { column: string; exempt: Record<string, string>; nullable: Record<string, string> }
): TenancyViolation[] {
  const { column, exempt, nullable } = params
  const problemWith = (row: TableTenancy): string | null => {
    if (Object.hasOwn(exempt, row.table)) {
      return row.hasColumn ? `exempt table carries ${column}; remove it from the exempt list` : null
    }
    if (!row.hasColumn) return `missing ${column}`
    if (Object.hasOwn(nullable, row.table)) {
      return row.notNull ? `${column} is NOT NULL; remove it from the nullable list` : null
    }
    return row.notNull ? null : `${column} is nullable`
  }
  const existing = new Set(rows.map((row) => row.table))
  return [
    ...rows.flatMap((row) => {
      const problem = problemWith(row)
      return problem ? [{ table: row.table, problem }] : []
    }),
    ...Object.keys(nullable)
      .filter((table) => !existing.has(table))
      .map((table) => ({ table, problem: "table on the nullable list does not exist" })),
  ]
}
