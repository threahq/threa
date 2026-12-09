import type {
  AgentOutcomeKind,
  AgentOutcomeScope,
  DelegationStatus,
  FollowUpStatus,
  SubagentStatus,
} from "@threahq/types"
import { composeSql, type Querier } from "../../db"
import { KEYSET_EPOCH, type KeysetCursor } from "../../lib/keyset-cursor"
import { streamAccessPredicateSql } from "../streams"

export interface AgentOutcomeFilters {
  workspaceId: string
  userId: string
  streamIds?: readonly string[]
  scope?: AgentOutcomeScope
  kind?: AgentOutcomeKind
  followUpStatuses?: readonly FollowUpStatus[]
  delegationStatuses?: readonly DelegationStatus[]
  subagentStatuses?: readonly SubagentStatus[]
  queryText?: string
}

export interface ListAgentOutcomesParams extends AgentOutcomeFilters {
  cursor?: KeysetCursor
  limit: number
  ascending: boolean
}

const SQL_ASC = { text: "ASC", values: [] }
const SQL_DESC = { text: "DESC", values: [] }
const SQL_GT = { text: ">", values: [] }
const SQL_LT = { text: "<", values: [] }

export interface AgentOutcomeRow {
  id: string
  kind: AgentOutcomeKind
  streamId: string
  title: string
  status: FollowUpStatus | DelegationStatus | SubagentStatus
  scheduledFor: Date | null
  claimedByLabel: string | null
  statusNote: string | null
  resultMessageId: string | null
  lastAgentMessageAt: string | null
  actorType: string
  actorId: string
  createdAt: Date
  statusChangedAt: Date
  occursAt: Date
  occursAtKey: string
  anchorEventId: string | null
}

interface DbRow {
  id: string
  kind: AgentOutcomeKind
  stream_id: string
  title: string
  status: string
  scheduled_for: Date | null
  claimed_by_label: string | null
  status_note: string | null
  result_message_id: string | null
  last_agent_message_at: string | null
  actor_type: string
  actor_id: string
  created_at: Date
  status_changed_at: Date
  occurs_at: Date
  occurs_at_key: string
  anchor_event_id: string | null
}

function mapRow(row: DbRow): AgentOutcomeRow {
  return {
    id: row.id,
    kind: row.kind,
    streamId: row.stream_id,
    title: row.title,
    status: row.status as FollowUpStatus | DelegationStatus | SubagentStatus,
    scheduledFor: row.scheduled_for,
    claimedByLabel: row.claimed_by_label,
    statusNote: row.status_note,
    resultMessageId: row.result_message_id,
    lastAgentMessageAt: row.last_agent_message_at,
    actorType: row.actor_type,
    actorId: row.actor_id,
    createdAt: row.created_at,
    statusChangedAt: row.status_changed_at,
    occursAt: row.occurs_at,
    occursAtKey: row.occurs_at_key,
    anchorEventId: row.anchor_event_id,
  }
}

function scopedSql(filters: AgentOutcomeFilters) {
  const { workspaceId, userId } = filters
  const streamIds = filters.streamIds ?? []
  const hasStreamScope = streamIds.length > 0
  const queryText = filters.queryText?.trim()
  const hasQuery = Boolean(queryText)
  const likePattern = `%${(queryText ?? "").replace(/[\\%_]/g, "\\$&")}%`
  const followUpStatuses = filters.followUpStatuses ?? []
  const delegationStatuses = filters.delegationStatuses ?? []
  const subagentStatuses = filters.subagentStatuses ?? []
  const includeFollowUps = filters.kind === undefined || filters.kind === "follow_up"
  const includeDelegations = filters.kind === undefined || filters.kind === "delegation"
  const includeSubagents = filters.kind === undefined || filters.kind === "subagent"
  const isTree = (filters.scope ?? "tree") === "tree"

  return composeSql`
    WITH accessible_streams AS (
      SELECT s.id
      FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND ${streamAccessPredicateSql(workspaceId, userId, "s.id")}
    ),
    scoped_streams AS (
      SELECT acc.id
      FROM accessible_streams acc
      LEFT JOIN streams s ON s.id = acc.id AND s.workspace_id = ${workspaceId}
      WHERE
        ${!hasStreamScope}
        OR acc.id = ANY(${streamIds as string[]})
        OR (${isTree} AND s.root_stream_id = ANY(${streamIds as string[]}))
    ),
    outcomes AS (
      SELECT
        'delegation'::text AS kind,
        dt.id,
        dt.stream_id,
        dt.title,
        dt.status,
        NULL::timestamptz AS scheduled_for,
        dt.claimed_by_label,
        dt.status_note,
        dt.result_message_id,
        dt.created_by_kind AS actor_type,
        dt.created_by_id AS actor_id,
        dt.created_at,
        dt.status_changed_at,
        dt.status_changed_at AS occurs_at,
        NULL::text AS own_anchor_event_id
      FROM delegated_tasks dt
      JOIN scoped_streams ss ON ss.id = dt.stream_id
      WHERE ${includeDelegations}
        AND dt.workspace_id = ${workspaceId}
        AND (${delegationStatuses.length === 0} OR dt.status = ANY(${delegationStatuses as string[]}))
        AND (${!hasQuery} OR dt.title ILIKE ${likePattern})
      UNION ALL
      SELECT
        'follow_up'::text AS kind,
        afu.id,
        afu.stream_id,
        afu.note AS title,
        afu.status,
        afu.scheduled_for,
        NULL::text AS claimed_by_label,
        afu.last_error AS status_note,
        NULL::text AS result_message_id,
        'persona'::text AS actor_type,
        afu.persona_id AS actor_id,
        afu.created_at,
        afu.status_changed_at,
        afu.scheduled_for AS occurs_at,
        NULL::text AS own_anchor_event_id
      FROM agent_follow_ups afu
      JOIN scoped_streams ss ON ss.id = afu.stream_id
      WHERE ${includeFollowUps}
        AND afu.workspace_id = ${workspaceId}
        AND (${followUpStatuses.length === 0} OR afu.status = ANY(${followUpStatuses as string[]}))
        AND (${!hasQuery} OR afu.note ILIKE ${likePattern})
      UNION ALL
      SELECT
        'subagent'::text AS kind,
        sr.id,
        sr.parent_stream_id AS stream_id,
        sr.title,
        sr.status,
        NULL::timestamptz AS scheduled_for,
        NULL::text AS claimed_by_label,
        sr.status_note,
        sr.result_message_id,
        'user'::text AS actor_type,
        sr.created_by AS actor_id,
        sr.created_at,
        sr.status_changed_at,
        sr.status_changed_at AS occurs_at,
        -- The run stores its card's event id, so this arm needs no anchor join.
        sr.card_event_id AS own_anchor_event_id
      FROM subagent_runs sr
      JOIN scoped_streams ss ON ss.id = sr.parent_stream_id
      WHERE ${includeSubagents}
        AND sr.workspace_id = ${workspaceId}
        AND (${subagentStatuses.length === 0} OR sr.status = ANY(${subagentStatuses as string[]}))
        AND (${!hasQuery} OR sr.title ILIKE ${likePattern})
    )
  `
}

export const AgentOutcomeReadRepository = {
  async list(db: Querier, params: ListAgentOutcomesParams): Promise<AgentOutcomeRow[]> {
    const { workspaceId, cursor } = params
    const order = params.ascending ? SQL_ASC : SQL_DESC
    const comparison = params.ascending ? SQL_GT : SQL_LT
    const result = await db.query<DbRow>(composeSql`
      -- threa:cross-workspace cte:outcomes -- outcomes is scopedSql's CTE, pinned by workspace_id in every branch
      ${scopedSql(params)},
      page AS (
        SELECT
          o.*,
          to_char(o.occurs_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurs_at_key
        FROM outcomes o
        WHERE (
          ${cursor === undefined}
          OR (o.occurs_at, o.id) ${comparison} (${cursor?.at ?? KEYSET_EPOCH}::timestamptz, ${cursor?.id ?? ""}::text)
        )
        ORDER BY o.occurs_at ${order}, o.id ${order}
        LIMIT ${params.limit}
      )
      SELECT
        p.*,
        COALESCE(p.own_anchor_event_id, de.id, fe.id) AS anchor_event_id,
        sa.last_agent_message_at
      FROM page p
      LEFT JOIN stream_events de
        ON p.kind = 'delegation'
       AND de.workspace_id = ${workspaceId}
       AND de.stream_id = p.stream_id
       AND de.event_type = 'delegation:created'
       AND de.payload->>'delegationId' = p.id
      LEFT JOIN stream_events fe
        ON p.kind = 'follow_up'
       AND fe.workspace_id = ${workspaceId}
       AND fe.stream_id = p.stream_id
       AND fe.event_type = 'agent:follow_up_scheduled'
       AND fe.payload->>'followUpId' = p.id
      -- "Waiting for you" is a fact about the run's THREAD, and the run row does
      -- not hold it — the status patch that carried it does. Read on the page,
      -- after the cut, so it costs one lookup per rendered row.
      LEFT JOIN LATERAL (
        SELECT se.payload->>'lastAgentMessageAt' AS last_agent_message_at
        FROM stream_events se
        WHERE p.kind = 'subagent'
          AND se.workspace_id = ${workspaceId}
          AND se.stream_id = p.stream_id
          AND se.event_type = 'subagent:status_changed'
          AND se.payload->>'subagentId' = p.id
          AND se.payload->>'lastAgentMessageAt' IS NOT NULL
        ORDER BY se.sequence DESC
        LIMIT 1
      ) sa ON TRUE
      ORDER BY p.occurs_at ${order}, p.id ${order}
    `)
    return result.rows.map(mapRow)
  },

  async count(db: Querier, filters: AgentOutcomeFilters): Promise<number> {
    const result = await db.query<{ count: number }>(composeSql`
      -- threa:cross-workspace cte:outcomes -- outcomes is scopedSql's CTE, pinned by workspace_id in every branch
      ${scopedSql(filters)}
      SELECT COUNT(*)::int AS count FROM outcomes o
    `)
    return result.rows[0]?.count ?? 0
  },
}
