import type { Querier } from "../../db"
import { sql } from "../../db"
import {
  DecisionRequestStatuses,
  type DecisionOption,
  type DecisionRequest,
  type DecisionRequestStatus,
  type DecisionResolution,
  type EnclaveStreamEnvelope,
} from "@threahq/types"

interface DecisionRequestRow {
  id: string
  workspace_id: string
  stream_id: string
  requester_bot_id: string | null
  requester_runtime_session_id: string | null
  requester_invocation_id: string | null
  requester_user_api_key_id: string | null
  title: string
  body_markdown: string | null
  options: DecisionOption[]
  ciphertext: string | null
  envelope: EnclaveStreamEnvelope | null
  allow_note: boolean
  external_ref: string | null
  status: string
  resolution: DecisionResolution | null
  expires_at: Date | null
  version: number
  created_at: Date
  updated_at: Date
}

export interface DecisionRequestRecord {
  id: string
  workspaceId: string
  streamId: string
  requesterBotId: string | null
  requesterRuntimeSessionId: string | null
  requesterInvocationId: string | null
  requesterUserApiKeyId: string | null
  title: string
  bodyMarkdown: string | null
  options: DecisionOption[]
  ciphertext: string | null
  envelope: EnclaveStreamEnvelope | null
  allowNote: boolean
  externalRef: string | null
  status: DecisionRequestStatus
  resolution: DecisionResolution | null
  expiresAt: Date | null
  version: number
  createdAt: Date
  updatedAt: Date
}

export interface InsertDecisionRequestParams {
  id: string
  workspaceId: string
  streamId: string
  requesterBotId: string | null
  requesterRuntimeSessionId: string | null
  requesterInvocationId: string | null
  requesterUserApiKeyId?: string | null
  title: string
  bodyMarkdown: string | null
  options: DecisionOption[]
  ciphertext: string | null
  envelope: EnclaveStreamEnvelope | null
  allowNote: boolean
  externalRef: string | null
  expiresAt: Date | null
}

const COLUMNS = `
  id, workspace_id, stream_id, requester_bot_id, requester_runtime_session_id, requester_invocation_id,
  requester_user_api_key_id, title, body_markdown, options, ciphertext, envelope, allow_note, external_ref, status, resolution,
  expires_at, version, created_at, updated_at
`

function mapRow(row: DecisionRequestRow): DecisionRequestRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    requesterBotId: row.requester_bot_id,
    requesterRuntimeSessionId: row.requester_runtime_session_id,
    requesterInvocationId: row.requester_invocation_id,
    requesterUserApiKeyId: row.requester_user_api_key_id,
    title: row.title,
    bodyMarkdown: row.body_markdown,
    options: row.options,
    ciphertext: row.ciphertext,
    envelope: row.envelope,
    allowNote: row.allow_note,
    externalRef: row.external_ref,
    status: row.status as DecisionRequestStatus,
    resolution: row.resolution,
    expiresAt: row.expires_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function serializeDecisionRequest(record: DecisionRequestRecord): DecisionRequest {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    streamId: record.streamId,
    requesterBotId: record.requesterBotId ?? undefined,
    requesterRuntimeSessionId: record.requesterRuntimeSessionId ?? undefined,
    requesterInvocationId: record.requesterInvocationId ?? undefined,
    requesterUserApiKeyId: record.requesterUserApiKeyId ?? undefined,
    title: record.title,
    bodyMarkdown: record.bodyMarkdown ?? undefined,
    options: record.options,
    ...(record.ciphertext === null || record.envelope === null
      ? {}
      : { ciphertext: record.ciphertext, envelope: record.envelope }),
    allowNote: record.allowNote,
    externalRef: record.externalRef ?? undefined,
    status: record.status,
    resolution: record.resolution ?? undefined,
    expiresAt: record.expiresAt?.toISOString(),
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
}

export const DecisionRequestRepository = {
  async insert(db: Querier, params: InsertDecisionRequestParams): Promise<DecisionRequestRecord> {
    const result = await db.query<DecisionRequestRow>(sql`
      INSERT INTO decision_requests (
        id, workspace_id, stream_id, requester_bot_id, requester_runtime_session_id, requester_invocation_id,
        requester_user_api_key_id, title, body_markdown, options, ciphertext, envelope, allow_note, external_ref,
        status, expires_at
      ) VALUES (
        ${params.id}, ${params.workspaceId}, ${params.streamId}, ${params.requesterBotId},
        ${params.requesterRuntimeSessionId}, ${params.requesterInvocationId}, ${params.requesterUserApiKeyId ?? null},
        ${params.title}, ${params.bodyMarkdown}, ${JSON.stringify(params.options)},
        ${params.ciphertext}, ${params.envelope === null ? null : JSON.stringify(params.envelope)},
        ${params.allowNote}, ${params.externalRef}, ${DecisionRequestStatuses.OPEN}, ${params.expiresAt}
      )
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return mapRow(result.rows[0])
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<DecisionRequestRecord | null> {
    const result = await db.query<DecisionRequestRow>(sql`
      SELECT ${sql.raw(COLUMNS)} FROM decision_requests
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async resolve(
    db: Querier,
    params: { workspaceId: string; id: string; expectedVersion: number; resolution: DecisionResolution }
  ): Promise<DecisionRequestRecord | null> {
    const result = await db.query<DecisionRequestRow>(sql`
      UPDATE decision_requests SET
        status = ${DecisionRequestStatuses.RESOLVED},
        resolution = ${JSON.stringify(params.resolution)},
        version = version + 1,
        updated_at = NOW()
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status = ${DecisionRequestStatuses.OPEN}
        AND version = ${params.expectedVersion}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async cancel(
    db: Querier,
    params: { workspaceId: string; id: string; expectedVersion?: number }
  ): Promise<DecisionRequestRecord | null> {
    const expected = params.expectedVersion ?? null
    const result = await db.query<DecisionRequestRow>(sql`
      UPDATE decision_requests SET
        status = ${DecisionRequestStatuses.CANCELLED},
        version = version + 1,
        updated_at = NOW()
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status = ${DecisionRequestStatuses.OPEN}
        AND (${expected}::int IS NULL OR version = ${expected})
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async expireDue(db: Querier, now: Date): Promise<DecisionRequestRecord[]> {
    const result = await db.query<DecisionRequestRow>(sql`
      -- threa:cross-workspace decision_requests -- the expiry sweep covers every workspace
      UPDATE decision_requests SET
        status = ${DecisionRequestStatuses.EXPIRED},
        version = version + 1,
        updated_at = NOW()
      WHERE status = ${DecisionRequestStatuses.OPEN}
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows.map(mapRow)
  },
}
