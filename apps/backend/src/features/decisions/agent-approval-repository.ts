import { advisoryXactLock, sql, type Querier } from "../../db"
import { DecisionRequestStatuses } from "@threahq/types"

interface AgentApprovalRow {
  decision_request_id: string
  workspace_id: string
  operation_id: string
  request_sha256: string
  capability_hash: string | null
  capability_expires_at: Date | null
  consumed_at: Date | null
  created_at: Date
}

export interface AgentApprovalRecord {
  decisionRequestId: string
  workspaceId: string
  operationId: string
  requestSha256: string
  capabilityIssued: boolean
  capabilityExpiresAt: Date | null
  consumedAt: Date | null
  createdAt: Date
}

export interface AgentApprovalBinding {
  workspaceId: string
  apiKeyId: string
  operationId: string
  requestSha256: string
}

const COLUMNS = `
  a.decision_request_id, a.workspace_id, a.operation_id, a.request_sha256, a.capability_hash,
  a.capability_expires_at, a.consumed_at, a.created_at
`

function mapRow(row: AgentApprovalRow): AgentApprovalRecord {
  return {
    decisionRequestId: row.decision_request_id,
    workspaceId: row.workspace_id,
    operationId: row.operation_id,
    requestSha256: row.request_sha256,
    capabilityIssued: row.capability_hash !== null,
    capabilityExpiresAt: row.capability_expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  }
}

export const AgentApprovalRepository = {
  async lockBinding(db: Querier, binding: AgentApprovalBinding): Promise<void> {
    await advisoryXactLock(
      db,
      "agent_approvals",
      binding.workspaceId,
      binding.apiKeyId,
      binding.operationId,
      binding.requestSha256
    )
  },

  async insert(
    db: Querier,
    params: { decisionRequestId: string; workspaceId: string; operationId: string; requestSha256: string }
  ): Promise<void> {
    await db.query(sql`
      INSERT INTO agent_approvals (decision_request_id, workspace_id, operation_id, request_sha256)
      VALUES (${params.decisionRequestId}, ${params.workspaceId}, ${params.operationId}, ${params.requestSha256})
    `)
  },

  async findByDecisionId(
    db: Querier,
    workspaceId: string,
    decisionRequestId: string
  ): Promise<AgentApprovalRecord | null> {
    const result = await db.query<AgentApprovalRow>(sql`
      SELECT ${sql.raw(COLUMNS)} FROM agent_approvals a
      WHERE a.decision_request_id = ${decisionRequestId} AND a.workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findOpenDecisionId(db: Querier, binding: AgentApprovalBinding): Promise<string | null> {
    const result = await db.query<{ id: string }>(sql`
      SELECT d.id FROM agent_approvals a
      JOIN decision_requests d ON d.id = a.decision_request_id AND d.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${binding.workspaceId}
        AND a.operation_id = ${binding.operationId}
        AND a.request_sha256 = ${binding.requestSha256}
        AND d.requester_user_api_key_id = ${binding.apiKeyId}
        AND d.status = ${DecisionRequestStatuses.OPEN}
        AND (d.expires_at IS NULL OR d.expires_at > NOW())
      ORDER BY a.created_at DESC
      LIMIT 1
    `)
    return result.rows[0]?.id ?? null
  },

  async grantCapability(
    db: Querier,
    params: { workspaceId: string; decisionRequestId: string; ttlMs: number }
  ): Promise<void> {
    await db.query(sql`
      UPDATE agent_approvals
      SET capability_expires_at = NOW() + make_interval(secs => ${params.ttlMs / 1000})
      WHERE decision_request_id = ${params.decisionRequestId}
        AND workspace_id = ${params.workspaceId}
        AND capability_expires_at IS NULL
    `)
  },

  async issueCapability(
    db: Querier,
    params: { workspaceId: string; decisionRequestId: string; capabilityHash: string }
  ): Promise<AgentApprovalRecord | null> {
    const result = await db.query<AgentApprovalRow>(sql`
      UPDATE agent_approvals a
      SET capability_hash = ${params.capabilityHash}
      WHERE a.decision_request_id = ${params.decisionRequestId}
        AND a.workspace_id = ${params.workspaceId}
        AND a.capability_hash IS NULL
        AND a.consumed_at IS NULL
        AND a.capability_expires_at > NOW()
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async isCapabilityUsable(db: Querier, params: AgentApprovalBinding & { capabilityHash: string }): Promise<boolean> {
    const result = await db.query<{ decision_request_id: string }>(sql`
      SELECT a.decision_request_id FROM agent_approvals a
      JOIN decision_requests d ON d.id = a.decision_request_id AND d.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.capability_hash = ${params.capabilityHash}
        AND a.operation_id = ${params.operationId}
        AND a.request_sha256 = ${params.requestSha256}
        AND a.consumed_at IS NULL
        AND a.capability_expires_at > NOW()
        AND d.requester_user_api_key_id = ${params.apiKeyId}
        AND d.status = ${DecisionRequestStatuses.RESOLVED}
    `)
    return result.rows.length > 0
  },

  async consumeCapability(db: Querier, params: AgentApprovalBinding & { capabilityHash: string }): Promise<boolean> {
    const result = await db.query<{ decision_request_id: string }>(sql`
      UPDATE agent_approvals a
      SET consumed_at = NOW()
      FROM decision_requests d
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.capability_hash = ${params.capabilityHash}
        AND a.operation_id = ${params.operationId}
        AND a.request_sha256 = ${params.requestSha256}
        AND a.consumed_at IS NULL
        AND a.capability_expires_at > NOW()
        AND d.id = a.decision_request_id
        AND d.workspace_id = a.workspace_id
        AND d.requester_user_api_key_id = ${params.apiKeyId}
        AND d.status = ${DecisionRequestStatuses.RESOLVED}
      RETURNING a.decision_request_id
    `)
    return result.rows.length > 0
  },
}
