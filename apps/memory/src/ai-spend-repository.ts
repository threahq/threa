import { sql, type Querier } from "@threahq/backend-common"

export const AISpendRepository = {
  async add(db: Querier, workspaceId: string, microUsd: number): Promise<void> {
    await db.query(sql`
      INSERT INTO ai_daily_spend (workspace_id, day, spent_micro_usd)
      VALUES (${workspaceId}, (NOW() AT TIME ZONE 'UTC')::date, ${microUsd})
      ON CONFLICT (workspace_id, day) DO UPDATE
        SET spent_micro_usd = ai_daily_spend.spent_micro_usd + EXCLUDED.spent_micro_usd, updated_at = NOW()
    `)
  },

  async spentToday(db: Querier, workspaceId: string): Promise<number> {
    const result = await db.query<{ spent_micro_usd: string }>(sql`
      SELECT spent_micro_usd FROM ai_daily_spend
      WHERE workspace_id = ${workspaceId} AND day = (NOW() AT TIME ZONE 'UTC')::date
    `)
    return Number(result.rows[0]?.spent_micro_usd ?? 0)
  },
}
