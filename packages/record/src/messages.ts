import type { Querier } from "@threahq/backend-common"
import { sql } from "@threahq/backend-common"
import type { AuthorType, ConversationIntent, JSONContent } from "@threahq/types"

interface RecordMessageRow {
  id: string
  stream_id: string
  sequence: string
  author_id: string
  author_type: string
  content_json: JSONContent
  content_markdown: string
  metadata: Record<string, string>
  conversation_intent: string | null
  revision: number
  edited_at: Date | null
  deleted_at: Date | null
  created_at: Date
}

export interface RecordMessage {
  id: string
  streamId: string
  sequence: bigint
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  /** External references (e.g. GitHub PR id). Always present; `{}` when unset. */
  metadata: Record<string, string>
  /**
   * How this message's conversation was decided. `null` → the boundary-extractor
   * inferred it; a value → the sender declared it at send time, so the extractor
   * leaves it locked (never re-clusters or reassigns it).
   */
  conversationIntent: ConversationIntent | null
  /** 1 for the original body, +1 on every edit and on deletion. */
  revision: number
  editedAt: Date | null
  deletedAt: Date | null
  createdAt: Date
}

export interface RecordThreadTreeMessage {
  id: string
  streamId: string
  authorId: string
  conversationIntent: string | null
  anchorId: string
  depth: number
}

// `reply_count` is derived, not stored: the message's replies live in the
// thread stream anchored on it (`streams.parent_anchor_id = <message id>`), so
// the count is that thread row's maintained `reply_count` (0 when no thread).
// Correlate the workspace and BOTH anchor columns (`workspace_id`, `parent_stream_id = <msg>.stream_id`,
// `parent_anchor_id = <msg>.id`) so the lookup seeks `idx_streams_thread_anchor_typed
// (workspace_id, parent_stream_id, parent_anchor_id)` instead of scanning `streams` per row —
// this fires on every message read (lists, search, bootstrap). A thread's parent
// stream is always its anchor's stream (the move path relinks both together).
// Shared with search (INV-33/35): interpolate via `sql.raw(...)` inside `sql`
// templates, or embed in a `sql.raw` field string.
export const REPLY_COUNT_SUBQUERY = (messageAlias: string) => `
  COALESCE((
    SELECT t.reply_count FROM streams t
    WHERE t.parent_stream_id = ${messageAlias}.stream_id
      AND t.parent_anchor_id = ${messageAlias}.id
      AND t.workspace_id = ${messageAlias}.workspace_id
      AND t.type = 'thread'
  ), 0) AS reply_count`

const SELECT_FIELDS = `
  id, stream_id, sequence, author_id, author_type,
  content_json, content_markdown, metadata, conversation_intent, revision,
  edited_at, deleted_at, created_at
`

const QUALIFIED_SELECT_FIELDS = `
  m.id, m.stream_id, m.sequence, m.author_id, m.author_type,
  m.content_json, m.content_markdown, m.metadata, m.conversation_intent, m.revision,
  m.edited_at, m.deleted_at, m.created_at
`

function mapRowToRecordMessage(row: RecordMessageRow): RecordMessage {
  return {
    id: row.id,
    streamId: row.stream_id,
    sequence: BigInt(row.sequence),
    authorId: row.author_id,
    authorType: row.author_type as AuthorType,
    contentJson: row.content_json,
    contentMarkdown: row.content_markdown,
    metadata: row.metadata ?? {},
    conversationIntent: row.conversation_intent as ConversationIntent | null,
    revision: row.revision,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  }
}

function toMap(rows: RecordMessageRow[]): Map<string, RecordMessage> {
  return new Map(rows.map((row) => [row.id, mapRowToRecordMessage(row)]))
}

export const RecordMessageRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<RecordMessage | null> {
    const result = await db.query<RecordMessageRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id}`
    )
    return result.rows[0] ? mapRowToRecordMessage(result.rows[0]) : null
  },

  async findByIdForUpdate(db: Querier, workspaceId: string, id: string): Promise<RecordMessage | null> {
    const result = await db.query<RecordMessageRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`
    )
    return result.rows[0] ? mapRowToRecordMessage(result.rows[0]) : null
  },

  async findByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, RecordMessage>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<RecordMessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
    `)
    return toMap(result.rows)
  },

  async findByIdsForUpdate(db: Querier, workspaceId: string, ids: string[]): Promise<RecordMessage[]> {
    if (ids.length === 0) return []
    const result = await db.query<RecordMessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
      ORDER BY sequence ASC
      FOR UPDATE
    `)
    return result.rows.map(mapRowToRecordMessage)
  },

  /**
   * Share-locks the messages no writer holds and returns their revisions, never
   * waiting: a message an in-flight edit or delete holds is absent.
   */
  async shareLockRevisionsSkipLocked(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; revision: number }>(sql`
      SELECT id, revision FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
      FOR SHARE SKIP LOCKED
    `)
    return new Map(result.rows.map((row) => [row.id, row.revision]))
  },

  /**
   * Messages by id, scoped to a workspace AND a set of accessible streams,
   * excluding soft-deleted rows. The ids may come from untrusted content, so
   * the caller's access scope filters them.
   */
  async findByIdsInStreams(
    db: Querier,
    workspaceId: string,
    ids: string[],
    streamIds: string[]
  ): Promise<Map<string, RecordMessage>> {
    if (ids.length === 0 || streamIds.length === 0) return new Map()
    const result = await db.query<RecordMessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${ids})
        AND stream_id = ANY(${streamIds})
        AND deleted_at IS NULL
    `)
    return toMap(result.rows)
  },

  /**
   * Find the newest messages of each thread anchored on the given anchor ids
   * that were sent by `sentBy`: at least `minReplies`, then more up to
   * `maxReplies` while their markdown fits `maxChars`. Keyed by anchorId in
   * chronological order. Anchors may be message ids (`msg_…`) or card event
   * ids (`event_…`).
   */
  async findThreadMessages(
    db: Querier,
    workspaceId: string,
    anchorIds: string[],
    window: { minReplies: number; maxReplies: number; maxChars: number; sentBy: Date }
  ): Promise<Map<string, RecordMessage[]>> {
    if (anchorIds.length === 0) return new Map()

    const result = await db.query<RecordMessageRow & { parent_anchor_id: string }>(sql`
      WITH ranked AS (
        SELECT
          m.id,
          s.parent_anchor_id,
          ROW_NUMBER() OVER newest_first AS recency,
          SUM(length(m.content_markdown)) OVER newest_first AS chars_through
        FROM messages m
        JOIN streams s ON m.stream_id = s.id AND s.workspace_id = ${workspaceId}
        WHERE m.workspace_id = ${workspaceId}
          AND s.parent_anchor_id = ANY(${anchorIds})
          AND s.type = 'thread'
          AND m.deleted_at IS NULL
          AND m.created_at <= ${window.sentBy}
        WINDOW newest_first AS (
          PARTITION BY s.parent_anchor_id ORDER BY m.created_at DESC, m.id DESC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        )
      )
      SELECT ${sql.raw(QUALIFIED_SELECT_FIELDS)}, ranked.parent_anchor_id
      FROM ranked
      JOIN messages m ON m.id = ranked.id AND m.workspace_id = ${workspaceId}
      WHERE ranked.recency <= ${window.minReplies}
        OR (ranked.recency <= ${window.maxReplies} AND ranked.chars_through <= ${window.maxChars})
      ORDER BY m.created_at ASC, m.id ASC
    `)

    const byParent = new Map<string, RecordMessage[]>()
    for (const row of result.rows) {
      const messages = byParent.get(row.parent_anchor_id) ?? []
      messages.push(mapRowToRecordMessage(row))
      byParent.set(row.parent_anchor_id, messages)
    }
    return byParent
  },

  /**
   * Find messages surrounding a target in the same stream: up to `messagesBefore`
   * before and `messagesAfter` after, always including the target, in ascending
   * sequence order.
   */
  async findSurrounding(
    db: Querier,
    workspaceId: string,
    messageId: string,
    streamId: string,
    messagesBefore: number,
    messagesAfter: number
  ): Promise<RecordMessage[]> {
    const targetResult = await db.query<{ sequence: string }>(
      sql`SELECT sequence FROM messages WHERE workspace_id = ${workspaceId} AND id = ${messageId} AND stream_id = ${streamId}`
    )
    if (!targetResult.rows[0]) return []
    const targetSequence = targetResult.rows[0].sequence

    const result = await db.query<RecordMessageRow>(sql`
      (
        SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND sequence < ${targetSequence}
          AND deleted_at IS NULL
        ORDER BY sequence DESC
        LIMIT ${messagesBefore}
      )
      UNION ALL
      (
        SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND sequence >= ${targetSequence}
          AND deleted_at IS NULL
        ORDER BY sequence ASC
        LIMIT ${messagesAfter + 1}
      )
      ORDER BY sequence ASC
    `)
    return result.rows.map(mapRowToRecordMessage)
  },

  /**
   * Every message in the message-anchored threads below `anchorIds`, at any
   * depth and including deleted ones: a reply's own thread hangs off the reply.
   * `anchorId` is the message each row replies to; `depth` 1 is a direct reply.
   */
  async findThreadTrees(db: Querier, workspaceId: string, anchorIds: string[]): Promise<RecordThreadTreeMessage[]> {
    if (anchorIds.length === 0) return []

    const result = await db.query<{
      id: string
      stream_id: string
      author_id: string
      conversation_intent: string | null
      anchor_id: string
      depth: number
    }>(sql`
      WITH RECURSIVE tree AS (
        SELECT m.id, m.stream_id, m.author_id, m.conversation_intent, a.id AS anchor_id, 1 AS depth
        FROM messages a
        JOIN streams s ON s.workspace_id = a.workspace_id AND s.parent_stream_id = a.stream_id
          AND s.parent_anchor_id = a.id AND s.type = 'thread'
        JOIN messages m ON m.workspace_id = s.workspace_id AND m.stream_id = s.id
        WHERE a.workspace_id = ${workspaceId} AND a.id = ANY(${anchorIds}::text[])
        UNION ALL
        SELECT m.id, m.stream_id, m.author_id, m.conversation_intent, t.id, t.depth + 1
        FROM tree t
        JOIN streams s ON s.workspace_id = ${workspaceId} AND s.parent_stream_id = t.stream_id
          AND s.parent_anchor_id = t.id AND s.type = 'thread'
        JOIN messages m ON m.workspace_id = s.workspace_id AND m.stream_id = s.id
      )
      SELECT id, stream_id, author_id, conversation_intent, anchor_id, depth FROM tree
    `)

    return result.rows.map((row) => ({
      id: row.id,
      streamId: row.stream_id,
      authorId: row.author_id,
      conversationIntent: row.conversation_intent,
      anchorId: row.anchor_id,
      depth: row.depth,
    }))
  },
}
