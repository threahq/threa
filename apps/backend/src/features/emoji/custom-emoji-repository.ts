import { sql, type Querier } from "../../db"
import type { EmojiPackSource } from "./emoji-import-source"

interface CustomEmojiRow {
  id: string
  workspace_id: string
  name: string
  created_by: string
  created_at: Date
  image_id: string | null
  pack_source: EmojiPackSource | null
  pack_file: string | null
  pack_sha: string | null
}

export interface CustomEmoji {
  id: string
  workspaceId: string
  name: string
  createdBy: string
  createdAt: Date
  /** The id its image is stored under: its own until the image is replaced. */
  imageId: string
  /** The pack an imported emoji came from; null for one uploaded by hand. */
  packSource: EmojiPackSource | null
  /** The image's path or URL in the pack. */
  packFile: string | null
  /** The git blob id the file had when its image was taken; null when it was never read. */
  packSha: string | null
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
    imageId: row.image_id ?? row.id,
    packSource: row.pack_source,
    packFile: row.pack_file,
    packSha: row.pack_sha,
  }
}

const FIELDS = [
  "id",
  "workspace_id",
  "name",
  "created_by",
  "created_at",
  "image_id",
  "pack_source",
  "pack_file",
  "pack_sha",
]
const SELECT_FIELDS = sql.raw(FIELDS.join(", "))

export const CustomEmojiRepository = {
  async list(db: Querier, workspaceId: string): Promise<CustomEmoji[]> {
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${SELECT_FIELDS} FROM custom_emojis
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
      SELECT ${SELECT_FIELDS} FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  /** The emoji that still exist, held until the transaction ends. */
  async lockByIds(db: Querier, workspaceId: string, ids: string[]): Promise<CustomEmoji[]> {
    if (ids.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${SELECT_FIELDS} FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
      ORDER BY id
      FOR UPDATE
    `)
    return result.rows.map(mapRow)
  },

  async findByNames(db: Querier, workspaceId: string, names: string[]): Promise<CustomEmoji[]> {
    if (names.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      SELECT ${SELECT_FIELDS} FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND name = ANY(${names}::text[])
    `)
    return result.rows.map(mapRow)
  },

  async insert(db: Querier, params: InsertCustomEmojiParams): Promise<CustomEmoji | null> {
    const result = await db.query<CustomEmojiRow>(sql`
      INSERT INTO custom_emojis (id, workspace_id, name, created_by)
      VALUES (${params.id}, ${params.workspaceId}, ${params.name}, ${params.createdBy})
      ON CONFLICT (workspace_id, name) DO NOTHING
      RETURNING ${SELECT_FIELDS}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  /** One pack's emoji. Rows whose name was free; the rest are skipped, not raised. */
  async insertPack(
    db: Querier,
    workspaceId: string,
    packSource: EmojiPackSource,
    emojis: (Omit<InsertCustomEmojiParams, "workspaceId"> & { packFile: string; packSha: string | null })[]
  ): Promise<CustomEmoji[]> {
    if (emojis.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      INSERT INTO custom_emojis (id, workspace_id, name, created_by, pack_source, pack_file, pack_sha)
      SELECT id, ${workspaceId}, name, created_by, ${JSON.stringify(packSource)}::jsonb, pack_file, pack_sha
      FROM unnest(
        ${emojis.map((e) => e.id)}::text[],
        ${emojis.map((e) => e.name)}::text[],
        ${emojis.map((e) => e.createdBy)}::text[],
        ${emojis.map((e) => e.packFile)}::text[],
        ${emojis.map((e) => e.packSha)}::text[]
      ) AS input(id, name, created_by, pack_file, pack_sha)
      ON CONFLICT (workspace_id, name) DO NOTHING
      RETURNING ${SELECT_FIELDS}
    `)
    return result.rows.map(mapRow)
  },

  /** Points each emoji at a newly stored image of its pack file. */
  async replaceImages(
    db: Querier,
    workspaceId: string,
    replacements: { id: string; imageId: string; packSha: string | null }[]
  ): Promise<CustomEmoji[]> {
    if (replacements.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      UPDATE custom_emojis AS emoji
      SET image_id = input.image_id, pack_sha = input.pack_sha
      FROM unnest(
        ${replacements.map((r) => r.id)}::text[],
        ${replacements.map((r) => r.imageId)}::text[],
        ${replacements.map((r) => r.packSha)}::text[]
      ) AS input(id, image_id, pack_sha)
      WHERE emoji.workspace_id = ${workspaceId} AND emoji.id = input.id
      RETURNING ${sql.raw(FIELDS.map((field) => `emoji.${field}`).join(", "))}
    `)
    return result.rows.map(mapRow)
  },

  async deleteMany(db: Querier, workspaceId: string, ids: string[]): Promise<CustomEmoji[]> {
    if (ids.length === 0) return []
    const result = await db.query<CustomEmojiRow>(sql`
      DELETE FROM custom_emojis
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
      RETURNING ${SELECT_FIELDS}
    `)
    return result.rows.map(mapRow)
  },
}

/** The files of a pack somebody chose not to import. `packUrl` is the pack's link as clients see it. */
export const EmojiPackSkipRepository = {
  async listFiles(db: Querier, workspaceId: string, packUrl: string): Promise<string[]> {
    const result = await db.query<{ pack_file: string }>(sql`
      SELECT pack_file FROM emoji_pack_skips
      WHERE workspace_id = ${workspaceId} AND pack_url = ${packUrl}
    `)
    return result.rows.map((row) => row.pack_file)
  },

  async insertMany(db: Querier, workspaceId: string, packUrl: string, files: string[]): Promise<void> {
    if (files.length === 0) return
    await db.query(sql`
      INSERT INTO emoji_pack_skips (workspace_id, pack_url, pack_file)
      SELECT ${workspaceId}, ${packUrl}, file FROM unnest(${files}::text[]) AS input(file)
      ON CONFLICT (workspace_id, pack_url, pack_file) DO NOTHING
    `)
  },

  async deleteMany(db: Querier, workspaceId: string, packUrl: string, files: string[]): Promise<void> {
    if (files.length === 0) return
    await db.query(sql`
      DELETE FROM emoji_pack_skips
      WHERE workspace_id = ${workspaceId} AND pack_url = ${packUrl} AND pack_file = ANY(${files}::text[])
    `)
  },

  async deletePack(db: Querier, workspaceId: string, packUrl: string): Promise<void> {
    await db.query(sql`
      DELETE FROM emoji_pack_skips
      WHERE workspace_id = ${workspaceId} AND pack_url = ${packUrl}
    `)
  },
}
