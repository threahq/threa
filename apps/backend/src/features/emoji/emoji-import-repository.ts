import type { EmojiImportItemStatus, EmojiImportStatus } from "@threahq/types"
import { sql, type Querier } from "../../db"
import type { EmojiImportSource } from "./emoji-import-source"

interface EmojiImportRow {
  id: string
  workspace_id: string
  created_by: string
  source_url: string
  source: EmojiImportSource
  status: string
  failure_code: string | null
  found_count: number | null
  gone_emoji_ids: string[]
  created_at: Date
}

export interface EmojiImportRecord {
  id: string
  workspaceId: string
  createdBy: string
  sourceUrl: string
  source: EmojiImportSource
  status: EmojiImportStatus
  failureCode: string | null
  foundCount: number | null
  /** The pack's emoji whose file the source no longer lists. */
  goneEmojiIds: string[]
  createdAt: Date
}

interface EmojiImportItemRow {
  emoji_id: string
  workspace_id: string
  import_id: string
  position: number
  source_ref: string
  source_sha: string | null
  source_url: string | null
  name: string
  status: string
  failure_code: string | null
  replaces_emoji_id: string | null
  replaces_image_id: string | null
  skipped_before: boolean
}

export interface EmojiImportItemRecord {
  emojiId: string
  workspaceId: string
  importId: string
  position: number
  sourceRef: string
  sourceSha: string | null
  sourceUrl: string | null
  name: string
  status: EmojiImportItemStatus
  failureCode: string | null
  /** The emoji that already holds this file; confirming the item replaces its image. */
  replacesEmojiId: string | null
  /** The image that emoji had when the pack was read: the item replaces that image and no later one. */
  replacesImageId: string | null
  /** Somebody chose not to import this file before. */
  skippedBefore: boolean
}

export type InsertEmojiImportItemParams = Omit<EmojiImportItemRecord, "workspaceId" | "importId">

export interface EmojiImportItemUpdate {
  emojiId: string
  name: string
  status: EmojiImportItemStatus
  failureCode: string | null
}

function mapImport(row: EmojiImportRow): EmojiImportRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    createdBy: row.created_by,
    sourceUrl: row.source_url,
    source: row.source,
    status: row.status as EmojiImportStatus,
    failureCode: row.failure_code,
    foundCount: row.found_count,
    goneEmojiIds: row.gone_emoji_ids,
    createdAt: row.created_at,
  }
}

function mapItem(row: EmojiImportItemRow): EmojiImportItemRecord {
  return {
    emojiId: row.emoji_id,
    workspaceId: row.workspace_id,
    importId: row.import_id,
    position: row.position,
    sourceRef: row.source_ref,
    sourceSha: row.source_sha,
    sourceUrl: row.source_url,
    name: row.name,
    status: row.status as EmojiImportItemStatus,
    failureCode: row.failure_code,
    replacesEmojiId: row.replaces_emoji_id,
    replacesImageId: row.replaces_image_id,
    skippedBefore: row.skipped_before,
  }
}

const IMPORT_FIELDS = sql.raw(
  `id, workspace_id, created_by, source_url, source, status, failure_code, found_count, gone_emoji_ids, created_at`
)
const ITEM_COLUMNS = [
  "emoji_id",
  "workspace_id",
  "import_id",
  "position",
  "source_ref",
  "source_sha",
  "source_url",
  "name",
  "status",
  "failure_code",
  "replaces_emoji_id",
  "replaces_image_id",
  "skipped_before",
]
const ITEM_FIELDS = sql.raw(ITEM_COLUMNS.join(", "))

export const EmojiImportRepository = {
  async insert(
    db: Querier,
    params: { id: string; workspaceId: string; createdBy: string; sourceUrl: string; source: EmojiImportSource }
  ): Promise<EmojiImportRecord> {
    const result = await db.query<EmojiImportRow>(sql`
      INSERT INTO emoji_imports (id, workspace_id, created_by, source_url, source, status)
      VALUES (${params.id}, ${params.workspaceId}, ${params.createdBy}, ${params.sourceUrl},
        ${JSON.stringify(params.source)}::jsonb, 'reading')
      RETURNING ${IMPORT_FIELDS}
    `)
    return mapImport(result.rows[0])
  },

  async findById(
    db: Querier,
    workspaceId: string,
    id: string,
    options: { forUpdate?: boolean } = {}
  ): Promise<EmojiImportRecord | null> {
    const result = await db.query<EmojiImportRow>(sql`
      SELECT ${IMPORT_FIELDS} FROM emoji_imports
      WHERE workspace_id = ${workspaceId} AND id = ${id}
      ${options.forUpdate ? sql.raw("FOR UPDATE") : sql.raw("")}
    `)
    return result.rows[0] ? mapImport(result.rows[0]) : null
  },

  /** Moves the import on only from `from`, so a second worker or a late retry changes nothing. */
  async transition(
    db: Querier,
    workspaceId: string,
    id: string,
    from: EmojiImportStatus,
    to: {
      status: EmojiImportStatus
      failureCode?: string | null
      foundCount?: number | null
      source?: EmojiImportSource
      goneEmojiIds?: string[]
    }
  ): Promise<EmojiImportRecord | null> {
    const result = await db.query<EmojiImportRow>(sql`
      UPDATE emoji_imports SET
        status = ${to.status},
        failure_code = ${to.failureCode ?? null},
        found_count = COALESCE(${to.foundCount ?? null}::int, found_count),
        source = COALESCE(${to.source ? JSON.stringify(to.source) : null}::jsonb, source),
        gone_emoji_ids = COALESCE(${to.goneEmojiIds ?? null}::text[], gone_emoji_ids),
        updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND status = ${from}
      RETURNING ${IMPORT_FIELDS}
    `)
    return result.rows[0] ? mapImport(result.rows[0]) : null
  },

  /** Deletes up to `limit` imports created before `before`, skipping any a confirm holds. */
  async deleteCreatedBefore(db: Querier, before: Date, limit: number): Promise<{ id: string; workspaceId: string }[]> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- the sweep is cross-workspace by design
    const result = await db.query<{ id: string; workspace_id: string }>(sql`
      DELETE FROM emoji_imports
      WHERE id IN (
        SELECT id FROM emoji_imports
        WHERE created_at < ${before}
        ORDER BY created_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, workspace_id
    `)
    return result.rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id }))
  },
}

export const EmojiImportItemRepository = {
  async insertMany(
    db: Querier,
    workspaceId: string,
    importId: string,
    items: InsertEmojiImportItemParams[]
  ): Promise<EmojiImportItemRecord[]> {
    if (items.length === 0) return []
    const result = await db.query<EmojiImportItemRow>(sql`
      INSERT INTO emoji_import_items
        (emoji_id, workspace_id, import_id, position, source_ref, source_sha, source_url, name, status, failure_code,
         replaces_emoji_id, replaces_image_id, skipped_before)
      SELECT emoji_id, ${workspaceId}, ${importId}, position, source_ref, source_sha, source_url, name, status,
        failure_code, replaces_emoji_id, replaces_image_id, skipped_before
      FROM unnest(
        ${items.map((i) => i.emojiId)}::text[],
        ${items.map((i) => i.position)}::int[],
        ${items.map((i) => i.sourceRef)}::text[],
        ${items.map((i) => i.sourceSha)}::text[],
        ${items.map((i) => i.sourceUrl)}::text[],
        ${items.map((i) => i.name)}::text[],
        ${items.map((i) => i.status)}::text[],
        ${items.map((i) => i.failureCode)}::text[],
        ${items.map((i) => i.replacesEmojiId)}::text[],
        ${items.map((i) => i.replacesImageId)}::text[],
        ${items.map((i) => i.skippedBefore)}::boolean[]
      ) AS input(emoji_id, position, source_ref, source_sha, source_url, name, status, failure_code,
        replaces_emoji_id, replaces_image_id, skipped_before)
      RETURNING ${ITEM_FIELDS}
    `)
    return result.rows.map(mapItem).sort((a, b) => a.position - b.position)
  },

  async listByImport(db: Querier, workspaceId: string, importId: string): Promise<EmojiImportItemRecord[]> {
    const result = await db.query<EmojiImportItemRow>(sql`
      SELECT ${ITEM_FIELDS} FROM emoji_import_items
      WHERE workspace_id = ${workspaceId} AND import_id = ${importId}
      ORDER BY position
    `)
    return result.rows.map(mapItem)
  },

  async findById(db: Querier, workspaceId: string, emojiId: string): Promise<EmojiImportItemRecord | null> {
    const result = await db.query<EmojiImportItemRow>(sql`
      SELECT ${ITEM_FIELDS} FROM emoji_import_items
      WHERE workspace_id = ${workspaceId} AND emoji_id = ${emojiId}
    `)
    return result.rows[0] ? mapItem(result.rows[0]) : null
  },

  async lockByIds(
    db: Querier,
    workspaceId: string,
    importId: string,
    emojiIds: string[]
  ): Promise<EmojiImportItemRecord[]> {
    const result = await db.query<EmojiImportItemRow>(sql`
      SELECT ${ITEM_FIELDS} FROM emoji_import_items
      WHERE workspace_id = ${workspaceId} AND import_id = ${importId} AND emoji_id = ANY(${emojiIds}::text[])
      ORDER BY position
      FOR UPDATE
    `)
    return result.rows.map(mapItem)
  },

  /** Moves one item on only from `from`, so a repeated stage run changes nothing. */
  async transition(
    db: Querier,
    workspaceId: string,
    emojiId: string,
    from: EmojiImportItemStatus,
    to: { status: EmojiImportItemStatus; failureCode: string | null; sourceSha?: string }
  ): Promise<EmojiImportItemRecord | null> {
    const result = await db.query<EmojiImportItemRow>(sql`
      UPDATE emoji_import_items SET
        status = ${to.status},
        failure_code = ${to.failureCode},
        source_sha = COALESCE(${to.sourceSha ?? null}::text, source_sha),
        updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND emoji_id = ${emojiId} AND status = ${from}
      RETURNING ${ITEM_FIELDS}
    `)
    return result.rows[0] ? mapItem(result.rows[0]) : null
  },

  async updateMany(
    db: Querier,
    workspaceId: string,
    importId: string,
    updates: EmojiImportItemUpdate[]
  ): Promise<EmojiImportItemRecord[]> {
    if (updates.length === 0) return []
    const result = await db.query<EmojiImportItemRow>(sql`
      UPDATE emoji_import_items AS item SET
        name = input.name,
        status = input.status,
        failure_code = input.failure_code,
        updated_at = NOW()
      FROM unnest(
        ${updates.map((u) => u.emojiId)}::text[],
        ${updates.map((u) => u.name)}::text[],
        ${updates.map((u) => u.status)}::text[],
        ${updates.map((u) => u.failureCode)}::text[]
      ) AS input(emoji_id, name, status, failure_code)
      WHERE item.workspace_id = ${workspaceId} AND item.import_id = ${importId} AND item.emoji_id = input.emoji_id
      RETURNING ${sql.raw(ITEM_COLUMNS.map((column) => `item.${column}`).join(", "))}
    `)
    return result.rows.map(mapItem).sort((a, b) => a.position - b.position)
  },

  async deleteByImports(db: Querier, imports: { id: string; workspaceId: string }[]): Promise<EmojiImportItemRecord[]> {
    if (imports.length === 0) return []
    // eslint-disable-next-line threa/workspace-scoped-sql -- pinned by the (workspace_id, import_id) pairs
    const result = await db.query<EmojiImportItemRow>(sql`
      DELETE FROM emoji_import_items
      WHERE (workspace_id, import_id) IN (
        SELECT * FROM unnest(${imports.map((i) => i.workspaceId)}::text[], ${imports.map((i) => i.id)}::text[])
      )
      RETURNING ${ITEM_FIELDS}
    `)
    return result.rows.map(mapItem)
  },
}
