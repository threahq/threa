import type { Querier } from "../../db"
import { advisoryXactLock, sql } from "../../db"
import { FollowUpStatuses, type FollowUpStatus } from "@threahq/types"

interface AgentFollowUpRow {
  id: string
  workspace_id: string
  stream_id: string
  persona_id: string
  session_id: string
  source_conversation_id: string | null
  note: string
  scheduled_for: Date
  status: string
  queue_message_id: string | null
  last_error: string | null
  created_at: Date
  updated_at: Date
  status_changed_at: Date
}

export interface AgentFollowUp {
  id: string
  workspaceId: string
  streamId: string
  personaId: string
  sessionId: string
  sourceConversationId: string | null
  note: string
  scheduledFor: Date
  status: FollowUpStatus
  queueMessageId: string | null
  lastError: string | null
  createdAt: Date
  updatedAt: Date
  statusChangedAt: Date
}

export interface InsertAgentFollowUpParams {
  id: string
  workspaceId: string
  streamId: string
  personaId: string
  sessionId: string
  sourceConversationId: string | null
  note: string
  scheduledFor: Date
}

const COLUMNS = `
  id, workspace_id, stream_id, persona_id, session_id, source_conversation_id,
  note, scheduled_for, status, queue_message_id, last_error,
  created_at, updated_at, status_changed_at
`

function mapRow(row: AgentFollowUpRow): AgentFollowUp {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    personaId: row.persona_id,
    sessionId: row.session_id,
    sourceConversationId: row.source_conversation_id,
    note: row.note,
    scheduledFor: row.scheduled_for,
    status: row.status as FollowUpStatus,
    queueMessageId: row.queue_message_id,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    statusChangedAt: row.status_changed_at,
  }
}

export const AgentFollowUpRepository = {
  async acquireStreamCapLock(db: Querier, workspaceId: string, streamId: string): Promise<void> {
    await advisoryXactLock(db, "follow_up_stream_cap", workspaceId, streamId)
  },

  async insertIfUnderCap(db: Querier, params: InsertAgentFollowUpParams, limit: number): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      INSERT INTO agent_follow_ups (
        id, workspace_id, stream_id, persona_id, session_id,
        source_conversation_id, note, scheduled_for, status
      )
      SELECT
        ${params.id},
        ${params.workspaceId},
        ${params.streamId},
        ${params.personaId},
        ${params.sessionId},
        ${params.sourceConversationId},
        ${params.note},
        ${params.scheduledFor},
        ${FollowUpStatuses.PENDING}
      WHERE (
        SELECT count(*) FROM agent_follow_ups
        WHERE workspace_id = ${params.workspaceId}
          AND stream_id = ${params.streamId}
          AND status = ${FollowUpStatuses.PENDING}
      ) < ${limit}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      SELECT ${sql.raw(COLUMNS)} FROM agent_follow_ups
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async listPending(db: Querier, workspaceId: string, streamId: string): Promise<AgentFollowUp[]> {
    const result = await db.query<AgentFollowUpRow>(sql`
      SELECT ${sql.raw(COLUMNS)} FROM agent_follow_ups
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND status = ${FollowUpStatuses.PENDING}
      ORDER BY scheduled_for ASC
    `)
    return result.rows.map(mapRow)
  },

  async countPending(db: Querier, workspaceId: string, streamId: string): Promise<number> {
    const result = await db.query<{ count: string }>(sql`
      SELECT count(*)::int AS count FROM agent_follow_ups
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND status = ${FollowUpStatuses.PENDING}
    `)
    return Number(result.rows[0]?.count ?? 0)
  },

  async setQueueMessageId(db: Querier, workspaceId: string, id: string, queueMessageId: string | null): Promise<void> {
    await db.query(sql`
      UPDATE agent_follow_ups SET
        queue_message_id = ${queueMessageId},
        updated_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },

  async markFired(db: Querier, workspaceId: string, id: string): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      UPDATE agent_follow_ups SET
        status = ${FollowUpStatuses.FIRED},
        status_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND status = ${FollowUpStatuses.PENDING}
        AND scheduled_for <= NOW()
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markCancelled(db: Querier, workspaceId: string, id: string): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      UPDATE agent_follow_ups SET
        status = ${FollowUpStatuses.CANCELLED},
        status_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND status = ${FollowUpStatuses.PENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markCancelledInStream(
    db: Querier,
    workspaceId: string,
    streamId: string,
    id: string
  ): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      UPDATE agent_follow_ups SET
        status = ${FollowUpStatuses.CANCELLED},
        status_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND status = ${FollowUpStatuses.PENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async updatePending(
    db: Querier,
    params: { workspaceId: string; streamId: string; id: string; note: string | null; scheduledFor: Date | null }
  ): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      UPDATE agent_follow_ups SET
        note = COALESCE(${params.note}::text, note),
        scheduled_for = COALESCE(${params.scheduledFor}::timestamptz, scheduled_for),
        updated_at = NOW()
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND stream_id = ${params.streamId}
        AND status = ${FollowUpStatuses.PENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markFailed(db: Querier, workspaceId: string, id: string, reason: string): Promise<AgentFollowUp | null> {
    const result = await db.query<AgentFollowUpRow>(sql`
      UPDATE agent_follow_ups SET
        status = ${FollowUpStatuses.FAILED},
        last_error = ${reason},
        status_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND status IN (${FollowUpStatuses.PENDING}, ${FollowUpStatuses.FIRED})
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}
