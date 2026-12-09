import { sql, type Querier } from "../../db"
import { agentConfigOverrideId } from "../../lib/id"

interface AgentConfigOverrideRow {
  agent_id: string
  patch: unknown
}

interface AgentConfigOverrideDetailRow {
  patch: unknown
  updated_at: Date
}

export interface AgentConfigOverride {
  agentId: string
  patch: unknown
}

export interface AgentConfigOverrideDetail {
  patch: unknown
  updatedAt: string
}

export interface UpsertAgentConfigOverrideParams {
  workspaceId: string
  agentId: string
  patch: unknown
  expectedUpdatedAt: string | null
}

export type UpsertAgentConfigOverrideResult =
  | { outcome: "written"; updatedAt: string }
  | { outcome: "conflict"; current: AgentConfigOverrideDetail | null }

export type DeleteAgentConfigOverrideResult =
  | { outcome: "deleted" }
  | { outcome: "noop" }
  | { outcome: "conflict"; current: AgentConfigOverrideDetail | null }

export const AgentConfigOverrideRepository = {
  async findActiveByWorkspaceAndAgent(
    db: Querier,
    workspaceId: string,
    agentId: string
  ): Promise<AgentConfigOverride | null> {
    const result = await db.query<AgentConfigOverrideRow>(sql`
      SELECT agent_id, patch
      FROM agent_config_overrides
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND status = 'active'
    `)

    const row = result.rows[0]
    return row ? { agentId: row.agent_id, patch: row.patch } : null
  },

  async listActiveByWorkspace(db: Querier, workspaceId: string): Promise<AgentConfigOverride[]> {
    const result = await db.query<AgentConfigOverrideRow>(sql`
      SELECT agent_id, patch
      FROM agent_config_overrides
      WHERE workspace_id = ${workspaceId}
        AND status = 'active'
    `)

    return result.rows.map((row) => ({ agentId: row.agent_id, patch: row.patch }))
  },

  async findActiveDetailByWorkspaceAndAgent(
    db: Querier,
    workspaceId: string,
    agentId: string
  ): Promise<AgentConfigOverrideDetail | null> {
    const result = await db.query<AgentConfigOverrideDetailRow>(sql`
      SELECT patch, updated_at
      FROM agent_config_overrides
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND status = 'active'
    `)

    const row = result.rows[0]
    return row ? { patch: row.patch, updatedAt: row.updated_at.toISOString() } : null
  },

  async upsertActive(db: Querier, params: UpsertAgentConfigOverrideParams): Promise<UpsertAgentConfigOverrideResult> {
    const { workspaceId, agentId, patch, expectedUpdatedAt } = params

    const existing = await db.query<AgentConfigOverrideDetailRow>(sql`
      SELECT patch, updated_at
      FROM agent_config_overrides
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND status = 'active'
      FOR UPDATE
    `)
    const current = existing.rows[0]

    if (current) {
      const currentUpdatedAt = current.updated_at.toISOString()
      if (expectedUpdatedAt !== currentUpdatedAt) {
        return { outcome: "conflict", current: { patch: current.patch, updatedAt: currentUpdatedAt } }
      }

      const updated = await db.query<{ updated_at: Date }>(sql`
        UPDATE agent_config_overrides
        SET patch = ${JSON.stringify(patch)}::jsonb
        WHERE workspace_id = ${workspaceId}
          AND agent_id = ${agentId}
          AND status = 'active'
        RETURNING updated_at
      `)
      return { outcome: "written", updatedAt: updated.rows[0]!.updated_at.toISOString() }
    }

    if (expectedUpdatedAt !== null) {
      return { outcome: "conflict", current: null }
    }

    const inserted = await db.query<{ updated_at: Date }>(sql`
      INSERT INTO agent_config_overrides (id, workspace_id, agent_id, patch, status)
      VALUES (${agentConfigOverrideId()}, ${workspaceId}, ${agentId}, ${JSON.stringify(patch)}::jsonb, 'active')
      ON CONFLICT (workspace_id, agent_id) DO NOTHING
      RETURNING updated_at
    `)
    const insertedRow = inserted.rows[0]
    if (insertedRow) {
      return { outcome: "written", updatedAt: insertedRow.updated_at.toISOString() }
    }

    const raced = await this.findActiveDetailByWorkspaceAndAgent(db, workspaceId, agentId)
    return { outcome: "conflict", current: raced }
  },

  async deleteActive(
    db: Querier,
    params: { workspaceId: string; agentId: string; expectedUpdatedAt: string | null }
  ): Promise<DeleteAgentConfigOverrideResult> {
    const { workspaceId, agentId, expectedUpdatedAt } = params

    const existing = await db.query<AgentConfigOverrideDetailRow>(sql`
      SELECT patch, updated_at
      FROM agent_config_overrides
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND status = 'active'
      FOR UPDATE
    `)
    const current = existing.rows[0]

    if (current) {
      const currentUpdatedAt = current.updated_at.toISOString()
      if (expectedUpdatedAt !== currentUpdatedAt) {
        return { outcome: "conflict", current: { patch: current.patch, updatedAt: currentUpdatedAt } }
      }
      await db.query(sql`
        DELETE FROM agent_config_overrides
        WHERE workspace_id = ${workspaceId}
          AND agent_id = ${agentId}
          AND status = 'active'
      `)
      return { outcome: "deleted" }
    }

    if (expectedUpdatedAt !== null) {
      return { outcome: "conflict", current: null }
    }
    return { outcome: "noop" }
  },
}
