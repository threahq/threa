import type { Querier } from "@threahq/backend-common"
import { sql } from "@threahq/backend-common"

interface RecordUserRow {
  id: string
  workspace_id: string
  name: string
  timezone: string | null
  locale: string | null
}

export interface RecordUser {
  id: string
  workspaceId: string
  name: string
  timezone: string | null
  locale: string | null
}

export const RecordUserRepository = {
  async findByIds(db: Querier, workspaceId: string, ids: string[]): Promise<RecordUser[]> {
    if (ids.length === 0) return []
    const result = await db.query<RecordUserRow>(sql`
      SELECT id, workspace_id, name, timezone, locale FROM users
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
    `)
    return result.rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      timezone: row.timezone,
      locale: row.locale,
    }))
  },
}
