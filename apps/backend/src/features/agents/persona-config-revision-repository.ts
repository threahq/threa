import { type PersonaConfigPatch, type PersonaConfigRevision, type PersonaRevisionAuthorKind } from "@threahq/types"
import { sql, type Querier } from "../../db"
import { personaConfigRevisionId } from "../../lib/id"

export type PersonaConfigRevisionAuthorKind = PersonaRevisionAuthorKind

interface PersonaConfigRevisionRow {
  id: string
  agent_id: string
  version: number
  patch: unknown
  created_by_kind: string
  created_by_id: string
  created_at: Date
}

export interface PersonaConfigRevisionRecord extends PersonaConfigRevision {
  agentId: string
}

export interface InsertPersonaConfigRevisionParams {
  workspaceId: string
  agentId: string
  patch: PersonaConfigPatch
  createdByKind: PersonaConfigRevisionAuthorKind
  createdById: string
}

function mapRow(row: PersonaConfigRevisionRow): PersonaConfigRevisionRecord {
  return {
    id: row.id,
    agentId: row.agent_id,
    version: row.version,
    patch: row.patch as PersonaConfigPatch,
    createdByKind: row.created_by_kind as PersonaConfigRevisionAuthorKind,
    createdById: row.created_by_id,
    createdAt: row.created_at.toISOString(),
  }
}

export const PersonaConfigRevisionRepository = {
  async insert(db: Querier, params: InsertPersonaConfigRevisionParams): Promise<{ version: number }> {
    const { workspaceId, agentId, patch, createdByKind, createdById } = params
    const result = await db.query<{ version: number }>(sql`
      INSERT INTO persona_config_revisions (id, workspace_id, agent_id, version, patch, created_by_kind, created_by_id)
      SELECT ${personaConfigRevisionId()}, ${workspaceId}, ${agentId},
             COALESCE(MAX(version), 0) + 1, ${JSON.stringify(patch)}::jsonb, ${createdByKind}, ${createdById}
      FROM persona_config_revisions
      WHERE workspace_id = ${workspaceId} AND agent_id = ${agentId}
      RETURNING version
    `)
    return { version: result.rows[0]!.version }
  },

  async listByWorkspaceAndAgent(
    db: Querier,
    workspaceId: string,
    agentId: string,
    limit: number
  ): Promise<PersonaConfigRevisionRecord[]> {
    const result = await db.query<PersonaConfigRevisionRow>(sql`
      SELECT id, agent_id, version, patch, created_by_kind, created_by_id, created_at
      FROM persona_config_revisions
      WHERE workspace_id = ${workspaceId} AND agent_id = ${agentId}
      ORDER BY version DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRow)
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<PersonaConfigRevisionRecord | null> {
    const result = await db.query<PersonaConfigRevisionRow>(sql`
      SELECT id, agent_id, version, patch, created_by_kind, created_by_id, created_at
      FROM persona_config_revisions
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    const row = result.rows[0]
    return row ? mapRow(row) : null
  },
}
