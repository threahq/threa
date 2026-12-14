import type { Querier } from "../../db"

export interface WorkspaceUserPermissionsRow {
  workspace_id: string
  workos_user_id: string
  role_slugs: string[]
  status: string
  last_event_at: Date
  created_at: Date
  updated_at: Date
}

export interface WorkspaceUserPermissions {
  workspaceId: string
  workosUserId: string
  roleSlugs: string[]
  status: string
  lastEventAt: Date
}

export interface UpsertParams {
  workspaceId: string
  workosUserId: string
  roleSlugs: string[]
  status: string
  lastEventAt: Date
}

const SELECT_FIELDS = `
  workspace_id,
  workos_user_id,
  role_slugs,
  status,
  last_event_at,
  created_at,
  updated_at
`

function mapRow(row: WorkspaceUserPermissionsRow): WorkspaceUserPermissions {
  return {
    workspaceId: row.workspace_id,
    workosUserId: row.workos_user_id,
    roleSlugs: row.role_slugs,
    status: row.status,
    lastEventAt: row.last_event_at,
  }
}

export const WorkspaceUserPermissionsRepository = {
  async upsert(db: Querier, params: UpsertParams): Promise<WorkspaceUserPermissions | null> {
    const result = await db.query<WorkspaceUserPermissionsRow>(
      `INSERT INTO workspace_user_permissions (
         workspace_id,
         workos_user_id,
         role_slugs,
         status,
         last_event_at
       )
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (workspace_id, workos_user_id) DO UPDATE SET
         role_slugs = EXCLUDED.role_slugs,
         status = EXCLUDED.status,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = NOW()
       WHERE workspace_user_permissions.last_event_at < EXCLUDED.last_event_at
         AND NOT (workspace_user_permissions.status = 'removed' AND EXCLUDED.status = 'pending')
       RETURNING ${SELECT_FIELDS}`,
      [params.workspaceId, params.workosUserId, params.roleSlugs, params.status, params.lastEventAt]
    )
    const row = result.rows[0]
    return row ? mapRow(row) : null
  },

  async markRemoved(
    db: Querier,
    params: { workspaceId: string; workosUserId: string; eventCreatedAt: Date }
  ): Promise<boolean> {
    const result = await db.query(
      `INSERT INTO workspace_user_permissions (
         workspace_id,
         workos_user_id,
         role_slugs,
         status,
         last_event_at
       )
       VALUES ($1, $2, ARRAY[]::TEXT[], 'removed', $3)
       ON CONFLICT (workspace_id, workos_user_id) DO UPDATE SET
         role_slugs = EXCLUDED.role_slugs,
         status = EXCLUDED.status,
         last_event_at = EXCLUDED.last_event_at,
         updated_at = NOW()
       WHERE workspace_user_permissions.last_event_at < EXCLUDED.last_event_at`,
      [params.workspaceId, params.workosUserId, params.eventCreatedAt]
    )
    return (result.rowCount ?? 0) > 0
  },

  async reopenRemovedKeepingLastEventAt(
    db: Querier,
    params: { workspaceId: string; workosUserId: string; roleSlug: string; removedAt: Date }
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE workspace_user_permissions
       SET status = 'pending', role_slugs = ARRAY[$3]::TEXT[], updated_at = NOW()
       WHERE workspace_id = $1 AND workos_user_id = $2 AND status = 'removed'
         AND date_trunc('milliseconds', last_event_at) = $4`,
      [params.workspaceId, params.workosUserId, params.roleSlug, params.removedAt]
    )
    return (result.rowCount ?? 0) > 0
  },

  async findRemovedAt(db: Querier, workspaceId: string, workosUserIds: string[]): Promise<Map<string, Date>> {
    if (workosUserIds.length === 0) return new Map()
    const result = await db.query<{ workos_user_id: string; last_event_at: Date }>(
      `SELECT workos_user_id, last_event_at
       FROM workspace_user_permissions
       WHERE workspace_id = $1 AND workos_user_id = ANY($2) AND status = 'removed'`,
      [workspaceId, workosUserIds]
    )
    return new Map(result.rows.map((row) => [row.workos_user_id, row.last_event_at]))
  },

  async getByWorkspaceAndUser(
    db: Querier,
    workspaceId: string,
    workosUserId: string
  ): Promise<WorkspaceUserPermissions | null> {
    const result = await db.query<WorkspaceUserPermissionsRow>(
      `SELECT ${SELECT_FIELDS}
       FROM workspace_user_permissions
       WHERE workspace_id = $1 AND workos_user_id = $2`,
      [workspaceId, workosUserId]
    )
    const row = result.rows[0]
    return row ? mapRow(row) : null
  },

  async existsForWorkspace(db: Querier, workspaceId: string): Promise<boolean> {
    const result = await db.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM workspace_user_permissions WHERE workspace_id = $1) AS exists`,
      [workspaceId]
    )
    return result.rows[0].exists
  },

  async listByWorkspace(db: Querier, workspaceId: string): Promise<WorkspaceUserPermissions[]> {
    const result = await db.query<WorkspaceUserPermissionsRow>(
      `SELECT ${SELECT_FIELDS}
       FROM workspace_user_permissions
       WHERE workspace_id = $1
       ORDER BY created_at ASC`,
      [workspaceId]
    )
    return result.rows.map(mapRow)
  },
}
