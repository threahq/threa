import type { Querier } from "@threahq/backend-common"

export interface WaitlistRow {
  id: string
  email: string
  source: string | null
  status: string
  created_at: Date
  updated_at: Date
}

export const WaitlistRepository = {
  async insert(db: Querier, entry: { id: string; email: string; source: string | null }): Promise<boolean> {
    const result = await db.query(
      `INSERT INTO waitlist (id, email, source)
       VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING`,
      [entry.id, entry.email, entry.source]
    )
    return (result.rowCount ?? 0) > 0
  },

  async list(db: Querier, limit: number): Promise<WaitlistRow[]> {
    const result = await db.query<WaitlistRow>(
      `SELECT id, email, source, status, created_at, updated_at
       FROM waitlist
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    )
    return result.rows
  },

  async statusCounts(db: Querier): Promise<Array<{ status: string; count: number }>> {
    const result = await db.query<{ status: string; count: number }>(
      `SELECT status, COUNT(*)::int AS count
       FROM waitlist
       GROUP BY status`
    )
    return result.rows
  },
}
