import type { Querier } from "@threahq/backend-common"
import { sql } from "@threahq/backend-common"
import { MemoryModes, type MemoryMode, type StreamType, type Visibility } from "@threahq/types"

interface RecordStreamRow {
  id: string
  workspace_id: string
  type: string
  root_stream_id: string | null
  parent_stream_id: string | null
  parent_anchor_id: string | null
  display_name: string | null
  slug: string | null
  visibility: string
  memory_mode: string
  created_by: string
  archived_at: Date | null
  reply_count: number
  created_at: Date
}

export interface RecordStream {
  id: string
  workspaceId: string
  type: StreamType
  rootStreamId: string | null
  parentStreamId: string | null
  parentAnchorId: string | null
  displayName: string | null
  slug: string | null
  visibility: Visibility
  memoryMode: MemoryMode
  createdBy: string
  archivedAt: Date | null
  replyCount: number
  createdAt: Date
}

const SELECT_FIELDS = `
  id, workspace_id, type, root_stream_id, parent_stream_id, parent_anchor_id,
  display_name, slug, visibility, memory_mode, created_by, archived_at, reply_count, created_at
`

function mapRowToRecordStream(row: RecordStreamRow): RecordStream {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    type: row.type as StreamType,
    rootStreamId: row.root_stream_id,
    parentStreamId: row.parent_stream_id,
    parentAnchorId: row.parent_anchor_id,
    displayName: row.display_name,
    slug: row.slug,
    visibility: row.visibility as Visibility,
    memoryMode: row.memory_mode as MemoryMode,
    createdBy: row.created_by,
    archivedAt: row.archived_at,
    replyCount: row.reply_count,
    createdAt: row.created_at,
  }
}

export const RecordStreamRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<RecordStream | null> {
    const result = await db.query<RecordStreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams WHERE workspace_id = ${workspaceId} AND id = ${id}`
    )
    return result.rows[0] ? mapRowToRecordStream(result.rows[0]) : null
  },

  async findByIdForShare(db: Querier, workspaceId: string, id: string): Promise<RecordStream | null> {
    const result = await db.query<RecordStreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams WHERE workspace_id = ${workspaceId} AND id = ${id} FOR SHARE`
    )
    return result.rows[0] ? mapRowToRecordStream(result.rows[0]) : null
  },

  async findByIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<RecordStream[]> {
    if (ids.length === 0) return []
    const result = await db.query<RecordStreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})`
    )
    return result.rows.map(mapRowToRecordStream)
  },

  /**
   * Anchor ids (of the given candidate set) whose thread in this parent stream
   * has at least one live reply according to `streams.reply_count`. Used by
   * boundary extraction to decide which anchors to pull thread content for.
   */
  async findAnchorsWithReplies(
    db: Querier,
    workspaceId: string,
    parentStreamId: string,
    anchorIds: string[]
  ): Promise<Set<string>> {
    if (anchorIds.length === 0) return new Set<string>()
    const result = await db.query<{ anchor_id: string }>(sql`
      SELECT parent_anchor_id AS anchor_id
      FROM streams
      WHERE workspace_id = ${workspaceId}
        AND parent_stream_id = ${parentStreamId}
        AND type = 'thread'
        AND reply_count > 0
        AND parent_anchor_id = ANY(${anchorIds})
    `)
    return new Set(result.rows.map((r) => r.anchor_id))
  },
}

/**
 * The stream whose `memoryMode` governs memory automation for `streamId`: a
 * thread follows its root (INV-62), every other type governs itself. `null`
 * when that stream is gone, which {@link isMemoryAutomationOn} reads as off.
 */
export async function findMemoryModeStream(
  db: Querier,
  workspaceId: string,
  streamId: string
): Promise<RecordStream | null> {
  const stream = await RecordStreamRepository.findById(db, workspaceId, streamId)
  if (!stream?.rootStreamId) return stream
  return RecordStreamRepository.findById(db, workspaceId, stream.rootStreamId)
}

/**
 * Whether automatic capture runs for a {@link findMemoryModeStream} result —
 * the one question passive memo extraction, passive to-do capture and
 * reflective session capture all ask, so `off` means the same on each. The
 * explicit `save_memo` tool is deliberately not gated here.
 */
export function isMemoryAutomationOn<S extends { memoryMode?: MemoryMode }>(
  memoryModeStream: S | null
): memoryModeStream is S {
  return memoryModeStream !== null && memoryModeStream.memoryMode !== MemoryModes.OFF
}
