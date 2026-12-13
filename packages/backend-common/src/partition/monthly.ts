import type { Pool } from "pg"
import { withTransaction } from "../db/index"

export interface EnsurePartitionsOptions {
  aheadMonths: number
}

export interface DropExpiredOptions {
  retainMonths: number
  now?: Date
}

function assertSafeParentName(parent: string): void {
  if (!/^[a-z_][a-z0-9_]*$/.test(parent)) {
    throw new Error(`partition parent name must match ^[a-z_][a-z0-9_]*$, got: ${parent}`)
  }
}

function utcMonthStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1))
}

function addMonths(monthStart: Date, months: number): Date {
  return new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + months, 1))
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function monthlyPartitionName(parent: string, date: Date): string {
  const start = utcMonthStart(date)
  const yyyy = String(start.getUTCFullYear()).padStart(4, "0")
  const mm = String(start.getUTCMonth() + 1).padStart(2, "0")
  return `${parent}_${yyyy}_${mm}`
}

export async function ensureMonthlyPartitions(
  pool: Pool,
  parent: string,
  options: EnsurePartitionsOptions
): Promise<void> {
  assertSafeParentName(parent)
  const base = utcMonthStart(new Date())
  for (let i = 0; i <= options.aheadMonths; i++) {
    const monthStart = addMonths(base, i)
    const name = monthlyPartitionName(parent, monthStart)
    const from = `${isoDate(monthStart)} 00:00:00+00`
    const to = `${isoDate(addMonths(monthStart, 1))} 00:00:00+00`
    await runDdlWithLockTimeout(
      pool,
      `CREATE TABLE IF NOT EXISTS "${name}" PARTITION OF "${parent}" FOR VALUES FROM ('${from}') TO ('${to}')`,
      `ALTER TABLE "${name}" ENABLE ROW LEVEL SECURITY`
    )
  }
}

async function runDdlWithLockTimeout(pool: Pool, ...statements: string[]): Promise<void> {
  await withTransaction(
    pool,
    async (client) => {
      for (const ddl of statements) await client.query(ddl)
    },
    { lockTimeout: "5s" }
  )
}

export async function dropExpiredMonthlyPartitions(
  pool: Pool,
  parent: string,
  options: DropExpiredOptions
): Promise<string[]> {
  assertSafeParentName(parent)
  const now = options.now ?? new Date()
  const cutoff = addMonths(utcMonthStart(now), -options.retainMonths)
  const namePattern = new RegExp(`^${parent}_(\\d{4})_(\\d{2})$`)

  const existing = await pool.query<{ child: string }>(
    `SELECT c.relname AS child
       FROM pg_inherits i
       JOIN pg_class c ON c.oid = i.inhrelid
       JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = $1`,
    [parent]
  )

  const dropped: string[] = []
  for (const { child } of existing.rows) {
    const match = namePattern.exec(child)
    if (!match) continue
    const monthStart = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1))
    if (monthStart < cutoff) {
      await runDdlWithLockTimeout(pool, `DROP TABLE IF EXISTS "${child}"`)
      dropped.push(child)
    }
  }
  return dropped
}
