import { sql, type Querier } from "../../db"

export const PlatformAdminAccessRepository = {
  async hasAccess(db: Querier, workspaceId: string, workosUserId: string): Promise<boolean> {
    const result = await db.query(sql`
      SELECT 1 FROM platform_admin_access
      WHERE workspace_id = ${workspaceId} AND workos_user_id = ${workosUserId}
    `)
    return result.rows.length > 0
  },

  async setAccess(db: Querier, workspaceId: string, workosUserId: string, isPlatformAdmin: boolean): Promise<void> {
    if (isPlatformAdmin) {
      await db.query(sql`
        INSERT INTO platform_admin_access (workspace_id, workos_user_id)
        VALUES (${workspaceId}, ${workosUserId})
        ON CONFLICT (workspace_id, workos_user_id) DO UPDATE SET updated_at = NOW()
      `)
    } else {
      await db.query(sql`
        DELETE FROM platform_admin_access
        WHERE workspace_id = ${workspaceId} AND workos_user_id = ${workosUserId}
      `)
    }
  },
}
