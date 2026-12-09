import { sql, type Querier } from "../../db"
import type { SidebarConfig, RawSidebarConfig } from "@threahq/types"

interface SidebarConfigRow {
  config: RawSidebarConfig
}

export const SidebarConfigRepository = {
  async find(db: Querier, workspaceId: string, userId: string): Promise<RawSidebarConfig | null> {
    const result = await db.query<SidebarConfigRow>(sql`
      SELECT config
      FROM sidebar_configs
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
    `)
    return result.rows[0]?.config ?? null
  },

  async upsert(db: Querier, workspaceId: string, userId: string, config: SidebarConfig): Promise<void> {
    await db.query(sql`
      INSERT INTO sidebar_configs (workspace_id, user_id, config)
      VALUES (${workspaceId}, ${userId}, ${JSON.stringify(config)}::jsonb)
      ON CONFLICT (workspace_id, user_id) DO UPDATE SET
        config = EXCLUDED.config,
        updated_at = NOW()
    `)
  },
}
