import type { Querier } from "../../db"
import { sql } from "../../db"

interface E2eStreamRow {
  stream_id: string
  workspace_id: string
  enabled_at: Date
  owner_user_id: string
  owner_user_key_id: string
  current_key_generation: number
  has_sealed_name?: boolean
}

export interface E2eStream {
  streamId: string
  workspaceId: string
  enabledAt: Date
  ownerUserId: string
  ownerUserKeyId: string
  currentKeyGeneration: number
  hasSealedName: boolean
}

export interface StreamRef {
  workspaceId: string
  streamId: string
}

export interface MarkStreamE2eParams {
  streamId: string
  workspaceId: string
  ownerUserId: string
  ownerUserKeyId: string
  currentKeyGeneration?: number
}

const COLUMNS = "stream_id, workspace_id, enabled_at, owner_user_id, owner_user_key_id, current_key_generation"

function mapRow(row: E2eStreamRow): E2eStream {
  return {
    streamId: row.stream_id,
    workspaceId: row.workspace_id,
    enabledAt: row.enabled_at,
    ownerUserId: row.owner_user_id,
    ownerUserKeyId: row.owner_user_key_id,
    currentKeyGeneration: row.current_key_generation,
    hasSealedName: row.has_sealed_name ?? false,
  }
}

export const E2eStreamsRepository = {
  async isE2eStream(db: Querier, workspaceId: string, streamId: string): Promise<boolean> {
    const result = await db.query<{ exists: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM e2e_streams
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      ) AS exists
    `)
    return result.rows[0]?.exists ?? false
  },

  async filterE2eStreamIds(db: Querier, workspaceId: string, streamIds: string[]): Promise<string[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<{ stream_id: string }>(sql`
      SELECT stream_id
      FROM e2e_streams
      WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    return result.rows.map((row) => row.stream_id)
  },

  async excludeE2eRootedStreamIds(db: Querier, refs: StreamRef[]): Promise<string[]> {
    if (refs.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      SELECT s.id
      FROM unnest(${refs.map((ref) => ref.workspaceId)}::text[], ${refs.map((ref) => ref.streamId)}::text[])
        AS ref(workspace_id, stream_id)
      JOIN streams s ON s.workspace_id = ref.workspace_id AND s.id = ref.stream_id
      JOIN streams root ON root.workspace_id = s.workspace_id AND root.id = CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END
      LEFT JOIN e2e_streams e
        ON e.workspace_id = s.workspace_id AND e.stream_id = CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END
      WHERE e.stream_id IS NULL
    `)
    return result.rows.map((row) => row.id)
  },

  async updateSealedName(
    db: Querier,
    workspaceId: string,
    streamId: string,
    sealed: { ciphertext: string; envelope: unknown } | null,
    expectedKeyGeneration?: number
  ): Promise<boolean> {
    if (sealed && Buffer.from(sealed.ciphertext, "base64").toString("base64") !== sealed.ciphertext) {
      throw new Error("updateSealedName: ciphertext is not canonical base64")
    }
    const result = await db.query<{ updated: boolean }>(sql`
      WITH updated AS (
        UPDATE e2e_streams
        SET name_ciphertext = ${sealed ? Buffer.from(sealed.ciphertext, "base64") : null},
            name_envelope = ${sealed ? JSON.stringify(sealed.envelope) : null}
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
          AND (${expectedKeyGeneration === undefined} OR current_key_generation = ${expectedKeyGeneration ?? 0})
        RETURNING 1
      )
      SELECT EXISTS(SELECT 1 FROM updated) AS updated
    `)
    return result.rows[0]?.updated ?? false
  },

  async getSealedName(
    db: Querier,
    workspaceId: string,
    streamId: string
  ): Promise<{ ciphertext: string; envelope: unknown } | null> {
    const result = await db.query<{ name_ciphertext: Buffer | null; name_envelope: unknown | null }>(sql`
      SELECT name_ciphertext, name_envelope FROM e2e_streams
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      LIMIT 1
    `)
    const row = result.rows[0]
    return row?.name_ciphertext && row.name_envelope
      ? { ciphertext: row.name_ciphertext.toString("base64"), envelope: row.name_envelope }
      : null
  },

  async getByStreamId(db: Querier, workspaceId: string, streamId: string): Promise<E2eStream | null> {
    const result = await db.query<E2eStreamRow>(sql`
      SELECT ${sql.raw(COLUMNS)}, (name_ciphertext IS NOT NULL) AS has_sealed_name
      FROM e2e_streams
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      LIMIT 1
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async bumpKeyGeneration(
    db: Querier,
    params: { workspaceId: string; streamId: string; toGeneration: number }
  ): Promise<E2eStream | null> {
    const result = await db.query<E2eStreamRow>(sql`
      UPDATE e2e_streams
      SET current_key_generation = ${params.toGeneration}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.streamId}
        AND current_key_generation = ${params.toGeneration - 1}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markStreamE2e(db: Querier, params: MarkStreamE2eParams): Promise<E2eStream> {
    const result = await db.query<E2eStreamRow>(sql`
      INSERT INTO e2e_streams (
        stream_id, workspace_id, owner_user_id, owner_user_key_id, current_key_generation
      )
      VALUES (
        ${params.streamId},
        ${params.workspaceId},
        ${params.ownerUserId},
        ${params.ownerUserKeyId},
        ${params.currentKeyGeneration ?? 0}
      )
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return mapRow(result.rows[0]!)
  },
}
