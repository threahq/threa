import { Pool } from "pg"
import { createDatabasePool } from "@threahq/backend-common"

const DEFAULT_TEST_DATABASE_URL = "postgresql://threa:threa@localhost:5455/threa_memory_test"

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

async function withAdminPool<T>(fn: (admin: Pool) => Promise<T>): Promise<T> {
  const admin = new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL)
  admin.pathname = "/postgres"
  const pool = new Pool({ connectionString: admin.toString() })
  try {
    return await fn(pool)
  } finally {
    await pool.end()
  }
}

/**
 * An empty database of its own for one test file, named after `TEST_DATABASE_URL`'s database plus `label` and a
 * random suffix, so concurrent runs on a shared server never meet. The base database itself is never created.
 */
export async function createTestDatabase(label: string): Promise<TestDatabase> {
  const base = new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL)
  const baseName = decodeURIComponent(base.pathname.slice(1))
  if (!baseName) throw new Error("TEST_DATABASE_URL must include a database name")
  const name = `${baseName}_${label}_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`
  await withAdminPool((admin) => admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`))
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
      await withAdminPool((admin) => admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`))
    },
  }
}
