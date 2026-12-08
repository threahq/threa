import type { Pool } from "pg"
import { createDatabasePool, HttpError } from "@threahq/backend-common"

/** Runs `work` on a one-connection pool to `DATABASE_URL`. A refusal prints its message and exits 1, not a stack. */
export async function withDatabase(work: (pool: Pool) => Promise<void>): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) throw new Error("DATABASE_URL is required")
  const pool = createDatabasePool(databaseUrl, { max: 1 })
  try {
    await work(pool)
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
