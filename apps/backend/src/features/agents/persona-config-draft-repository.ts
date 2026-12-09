import { sql, type Querier } from "../../db"
import { personaConfigDraftId } from "../../lib/id"

interface DraftDetailRow {
  patch: unknown
  test_stream_id: string | null
  updated_at: Date
}

interface DraftIdentityRow {
  id: string
  workspace_id: string
  agent_id: string
  created_by: string
  patch: unknown
  test_stream_id: string | null
}

export interface PersonaConfigDraftDetail {
  patch: unknown
  testStreamId: string | null
  updatedAt: string
}

export interface PersonaConfigDraftIdentity {
  id: string
  workspaceId: string
  agentId: string
  createdBy: string
  patch: unknown
  testStreamId: string | null
}

export interface UpsertPersonaConfigDraftParams {
  workspaceId: string
  agentId: string
  createdBy: string
  patch: unknown
}

export const PersonaConfigDraftRepository = {
  async findByOwner(
    db: Querier,
    workspaceId: string,
    agentId: string,
    createdBy: string
  ): Promise<PersonaConfigDraftDetail | null> {
    const result = await db.query<DraftDetailRow>(sql`
      SELECT patch, test_stream_id, updated_at
      FROM persona_config_drafts
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND created_by = ${createdBy}
    `)
    const row = result.rows[0]
    return row ? { patch: row.patch, testStreamId: row.test_stream_id, updatedAt: row.updated_at.toISOString() } : null
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<PersonaConfigDraftIdentity | null> {
    const result = await db.query<DraftIdentityRow>(sql`
      SELECT id, workspace_id, agent_id, created_by, patch, test_stream_id
      FROM persona_config_drafts
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
    `)
    const row = result.rows[0]
    return row
      ? {
          id: row.id,
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          createdBy: row.created_by,
          patch: row.patch,
          testStreamId: row.test_stream_id,
        }
      : null
  },

  async findByTestStreamId(
    db: Querier,
    workspaceId: string,
    testStreamId: string
  ): Promise<{ id: string; workspaceId: string; agentId: string } | null> {
    const result = await db.query<{ id: string; workspace_id: string; agent_id: string }>(sql`
      SELECT id, workspace_id, agent_id
      FROM persona_config_drafts
      WHERE test_stream_id = ${testStreamId}
        AND workspace_id = ${workspaceId}
    `)
    const row = result.rows[0]
    return row ? { id: row.id, workspaceId: row.workspace_id, agentId: row.agent_id } : null
  },

  async upsert(db: Querier, params: UpsertPersonaConfigDraftParams): Promise<PersonaConfigDraftDetail> {
    const { workspaceId, agentId, createdBy, patch } = params
    const result = await db.query<DraftDetailRow>(sql`
      INSERT INTO persona_config_drafts (id, workspace_id, agent_id, created_by, patch)
      VALUES (${personaConfigDraftId()}, ${workspaceId}, ${agentId}, ${createdBy}, ${JSON.stringify(patch)}::jsonb)
      ON CONFLICT (workspace_id, agent_id, created_by)
      DO UPDATE SET patch = EXCLUDED.patch
      RETURNING patch, test_stream_id, updated_at
    `)
    const row = result.rows[0]!
    return { patch: row.patch, testStreamId: row.test_stream_id, updatedAt: row.updated_at.toISOString() }
  },

  async bindTestStream(
    db: Querier,
    params: { workspaceId: string; agentId: string; createdBy: string; testStreamId: string }
  ): Promise<void> {
    const { workspaceId, agentId, createdBy, testStreamId } = params
    await db.query(sql`
      INSERT INTO persona_config_drafts (id, workspace_id, agent_id, created_by, patch, test_stream_id)
      VALUES (${personaConfigDraftId()}, ${workspaceId}, ${agentId}, ${createdBy}, '{}'::jsonb, ${testStreamId})
      ON CONFLICT (workspace_id, agent_id, created_by)
      DO UPDATE SET test_stream_id = EXCLUDED.test_stream_id
    `)
  },

  async deleteByOwner(
    db: Querier,
    workspaceId: string,
    agentId: string,
    createdBy: string
  ): Promise<{ testStreamId: string | null } | null> {
    const result = await db.query<{ test_stream_id: string | null }>(sql`
      DELETE FROM persona_config_drafts
      WHERE workspace_id = ${workspaceId}
        AND agent_id = ${agentId}
        AND created_by = ${createdBy}
      RETURNING test_stream_id
    `)
    const row = result.rows[0]
    return row ? { testStreamId: row.test_stream_id } : null
  },
}
