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
