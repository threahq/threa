import { sql, type Querier } from "../../db"

interface SessionCountRow {
  workspace_id: string
  status: string
  count: string
}

interface CompletedSessionRow {
  workspace_id: string
  status: string
  duration_seconds: string
}

export const AgentSessionMetricsRepository = {
  async countRecentByWorkspaceAndStatus(db: Querier): Promise<SessionCountRow[]> {
    const result = await db.query<SessionCountRow>(sql`
      -- threa:cross-workspace a -- the metrics scan covers every workspace
      SELECT
        a.workspace_id,
        a.status,
        COUNT(*)::text as count
      FROM agent_sessions a
      WHERE a.created_at > NOW() - INTERVAL '24 hours'
      GROUP BY a.workspace_id, a.status
    `)
    return result.rows
  },

  async listCompletedSince(db: Querier, since: Date): Promise<CompletedSessionRow[]> {
    const result = await db.query<CompletedSessionRow>(sql`
      -- threa:cross-workspace a -- the metrics scan covers every workspace
      SELECT
        a.workspace_id,
        a.status,
        EXTRACT(EPOCH FROM (a.completed_at - a.created_at)) as duration_seconds
      FROM agent_sessions a
      WHERE a.completed_at IS NOT NULL
        AND a.completed_at > ${since}
        AND a.status IN ('completed', 'failed', 'deleted', 'superseded')
    `)
    return result.rows
  },
}
