import { sql, type Querier } from "../../db"

interface CustomEmojiRow {
  id: string
  workspace_id: string
  name: string
  created_by: string
  created_at: Date
}

export interface CustomEmoji {
  id: string
  workspaceId: string
  name: string
  createdBy: string
  createdAt: Date
}

export interface InsertCustomEmojiParams {
  id: string
  workspaceId: string
  name: string
  createdBy: string
}

function mapRow(row: CustomEmojiRow): CustomEmoji {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }
}

const SELECT_FIELDS = `id, workspace_id, name, created_by, created_at`

export const CustomEmojiRepository = {
  async list(db: Querier, workspaceId: string): Promise<CustomEmoji[]> {
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM custom_emojis
      WHERE workspace_id = ${workspaceId}
      ORDER BY name
    `)
    return result.rows.map(mapRow)
  },

  /** Serializes this workspace's creates until the transaction ends, so the cap is checked against a settled count. */
  async lockWorkspace(db: Querier, workspaceId: string): Promise<void> {
    await db.query(sql`SELECT pg_advisory_xact_lock(hashtext('custom_emojis'), hashtext(${workspaceId}))`)
  },

  async count(db: Querier, workspaceId: string): Promise<number> {
    const result = await db.query<{ count: string }>(sql`
      SELECT COUNT(*)::text AS count FROM custom_emojis WHERE workspace_id = ${workspaceId}
    `)
    return parseInt(result.rows[0].count, 10)
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<CustomEmoji | null> {
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByNames(db: Querier, workspaceId: string, names: string[]): Promise<CustomEmoji[]> {
    if (names.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND name = ANY(${names}::text[])
    `)
    return result.rows.map(mapRow)
  },

  async insert(db: Querier, params: InsertCustomEmojiParams): Promise<CustomEmoji | null> {
    const result = await db.query<CustomEmojiRow>(sql`
      INSERT INTO custom_emojis (id, workspace_id, name, created_by)
      VALUES (${params.id}, ${params.workspaceId}, ${params.name}, ${params.createdBy})
      ON CONFLICT (workspace_id, name) DO NOTHING
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  /** Rows whose name was free; the rest are skipped, not raised. */
  async insertMany(
    db: Querier,
    workspaceId: string,
    emojis: Omit<InsertCustomEmojiParams, "workspaceId">[]
  ): Promise<CustomEmoji[]> {
    if (emojis.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      INSERT INTO custom_emojis (id, workspace_id, name, created_by)
      SELECT id, ${workspaceId}, name, created_by
      FROM unnest(
        ${emojis.map((e) => e.id)}::text[],
        ${emojis.map((e) => e.name)}::text[],
        ${emojis.map((e) => e.createdBy)}::text[]
      ) AS input(id, name, created_by)
      ON CONFLICT (workspace_id, name) DO NOTHING
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows.map(mapRow)
  },

  async delete(db: Querier, workspaceId: string, id: string): Promise<CustomEmoji | null> {
    const result = await db.query<CustomEmojiRow>(sql`
      DELETE FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND id = ${id}
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}
