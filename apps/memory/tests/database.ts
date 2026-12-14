import { Pool } from "pg"
import { createDatabasePool } from "@threahq/backend-common"
import { createTestDatabase as createDatabase, type TestDatabase } from "@threahq/backend-common/test-database"

const DEFAULT_TEST_DATABASE_URL = "postgresql://threa:threa@localhost:5455/threa_memory_test"

export interface MemoryTestDatabase extends TestDatabase {
  superuserPool: Pool
}

export async function createTestDatabase(
  label: string,
  baseUrl: string = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL
): Promise<MemoryTestDatabase> {
  const db = await createDatabase({ baseUrl, label })
  const login = db.name
  try {
    await db.pool.query(`CREATE ROLE "${login}" LOGIN CREATEROLE PASSWORD '${login}'`)
    await db.pool.query(`ALTER DATABASE "${db.name}" OWNER TO "${login}"`)
    await db.pool.query("CREATE EXTENSION IF NOT EXISTS vector")
    await db.pool.query(`
      DO $$ BEGIN CREATE ROLE threa_app NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$
    `)
    await db.pool.query(`GRANT threa_app TO "${login}"`)
  } catch (error) {
    await db.cleanup()
    throw error
  }

  const url = new URL(db.connectionString)
  url.username = login
  url.password = login
  const connectionString = url.toString()
  const pool = createDatabasePool(connectionString, { max: 10 })
  return {
    name: db.name,
    connectionString,
    pool,
    superuserPool: db.pool,
    cleanup: async () => {
      await pool.end()
      await db.cleanup()
      const adminUrl = new URL(baseUrl)
      adminUrl.pathname = "/postgres"
      const admin = new Pool({ connectionString: adminUrl.toString() })
      try {
        await admin.query(`DROP ROLE "${login}"`)
      } finally {
        await admin.end()
      }
    },
  }
}
