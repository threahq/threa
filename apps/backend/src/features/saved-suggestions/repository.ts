import type { Querier } from "../../db"
import { sql } from "../../db"
import { savedSuggestionId } from "../../lib/id"
import { MemoStatuses, SavedSuggestionStatuses, type SavedSuggestionStatus } from "@threahq/types"

interface SavedSuggestionRow {
  id: string
  workspace_id: string
  user_id: string
  stream_id: string
  conversation_id: string
  memo_id: string | null
  title: string
  context: string | null
  source_message_ids: string[]
  due_at: Date | null
  confidence: number | null
  status: string
  saved_message_id: string | null
  created_at: Date
  status_changed_at: Date
  updated_at: Date
}

export interface SavedSuggestion {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  conversationId: string
  memoId: string | null
  title: string
  context: string | null
  sourceMessageIds: string[]
  dueAt: Date | null
  confidence: number | null
  status: SavedSuggestionStatus
  savedMessageId: string | null
  createdAt: Date
  statusChangedAt: Date
  updatedAt: Date
}

export interface MemoSuggestionParams {
  userId: string
  streamId: string
  conversationId: string
  memoId: string
  title: string
  context: string | null
  sourceMessageIds: string[]
  dueAt: Date | null
  replacesMemoIds: string[]
}

export interface ListSuggestionsOpts {
  status: SavedSuggestionStatus
  limit?: number
  cursor?: string
}

const COLUMN_NAMES = [
  "id",
  "workspace_id",
  "user_id",
  "stream_id",
  "conversation_id",
  "memo_id",
  "title",
  "context",
  "source_message_ids",
  "due_at",
  "confidence",
  "status",
  "saved_message_id",
  "created_at",
  "status_changed_at",
  "updated_at",
]
const COLUMNS = COLUMN_NAMES.join(", ")
const PREFIXED_COLUMNS = COLUMN_NAMES.map((column) => `s.${column}`).join(", ")

function mapRow(row: SavedSuggestionRow): SavedSuggestion {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    streamId: row.stream_id,
    conversationId: row.conversation_id,
    memoId: row.memo_id,
    title: row.title,
    context: row.context,
    sourceMessageIds: row.source_message_ids,
    dueAt: row.due_at,
    confidence: row.confidence,
    status: row.status as SavedSuggestionStatus,
    savedMessageId: row.saved_message_id,
    createdAt: row.created_at,
    statusChangedAt: row.status_changed_at,
    updatedAt: row.updated_at,
  }
}

export const SavedSuggestionsRepository = {
  /**
   * One suggestion per captured action item for its owner. An owner's row for
   * a replaced memo, or their unanswered row with this title in this
   * conversation, moves to the new memo (and its stream and conversation),
   * keeping its status; otherwise a row is inserted unless the owner already
   * has one for this memo or this title in this conversation (INV-20).
   * Returns the rows written.
   */
  async upsertFromMemos(db: Querier, workspaceId: string, params: MemoSuggestionParams[]): Promise<SavedSuggestion[]> {
    if (params.length === 0) return []
    // jsonb_to_recordset (not unnest): per-row text[] columns can't be unnested
    // from a parallel-array form without the 2D-array flattening footgun.
    const rows = params.map((p) => ({
      id: savedSuggestionId(),
      user_id: p.userId,
      stream_id: p.streamId,
      conversation_id: p.conversationId,
      memo_id: p.memoId,
      title: p.title,
      context: p.context,
      source_message_ids: p.sourceMessageIds,
      due_at: p.dueAt ? p.dueAt.toISOString() : null,
      replaces_memo_ids: p.replacesMemoIds,
    }))
    // The picks narrow one after another, so a later pick never discards an
    // earlier one's choice: each new memo takes at most one row (an answered
    // row first), each row moves to at most one memo, and no two moves land on
    // one title in one conversation, which would abort the caller's
    // memo-capture transaction on the unique index.
    const result = await db.query<SavedSuggestionRow>(sql`
      WITH input AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
          id text, user_id text, stream_id text, conversation_id text, memo_id text,
          title text, context text, source_message_ids jsonb, due_at timestamptz, replaces_memo_ids jsonb
        )
      ),
      candidates AS (
        SELECT
          s.id AS suggestion_id, s.status, s.status_changed_at,
          i.user_id, i.memo_id, i.stream_id, i.conversation_id, i.title, i.context, i.source_message_ids, i.due_at
        FROM input i
        JOIN saved_suggestions s
          ON s.workspace_id = ${workspaceId}
          AND s.user_id = i.user_id
          AND (
            s.memo_id IN (SELECT jsonb_array_elements_text(i.replaces_memo_ids))
            OR (
              s.conversation_id = i.conversation_id
              AND s.title = i.title
              AND s.status = ${SavedSuggestionStatuses.SUGGESTED}
            )
          )
        WHERE NOT EXISTS (
            SELECT 1 FROM saved_suggestions t
            WHERE t.workspace_id = ${workspaceId} AND t.user_id = i.user_id AND t.memo_id = i.memo_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM saved_suggestions t
            WHERE t.workspace_id = ${workspaceId}
              AND t.conversation_id = i.conversation_id
              AND t.user_id = i.user_id
              AND t.title = i.title
              AND t.id <> s.id
          )
      ),
      per_memo AS (
        SELECT DISTINCT ON (user_id, memo_id) *
        FROM candidates
        ORDER BY user_id, memo_id, (status <> ${SavedSuggestionStatuses.SUGGESTED}) DESC, status_changed_at DESC, suggestion_id
      ),
      per_row AS (
        SELECT DISTINCT ON (suggestion_id) * FROM per_memo ORDER BY suggestion_id, memo_id
      ),
      picked AS (
        SELECT DISTINCT ON (conversation_id, user_id, title) *
        FROM per_row
        ORDER BY conversation_id, user_id, title, memo_id
      ),
      repointed AS (
        UPDATE saved_suggestions s SET
          memo_id = c.memo_id,
          stream_id = c.stream_id,
          conversation_id = c.conversation_id,
          title = c.title,
          context = c.context,
          source_message_ids = ARRAY(SELECT jsonb_array_elements_text(c.source_message_ids)),
          due_at = c.due_at,
          updated_at = NOW()
        FROM picked c
        WHERE s.id = c.suggestion_id
          AND s.workspace_id = ${workspaceId}
        RETURNING ${sql.raw(PREFIXED_COLUMNS)}
      ),
      inserted AS (
        INSERT INTO saved_suggestions (
          id, workspace_id, user_id, stream_id, conversation_id, memo_id,
          title, context, source_message_ids, due_at
        )
        SELECT
          i.id, ${workspaceId}, i.user_id, i.stream_id, i.conversation_id, i.memo_id,
          i.title, i.context, ARRAY(SELECT jsonb_array_elements_text(i.source_message_ids)), i.due_at
        FROM input i
        WHERE NOT EXISTS (SELECT 1 FROM repointed r WHERE r.user_id = i.user_id AND r.memo_id = i.memo_id)
        ON CONFLICT DO NOTHING
        RETURNING ${sql.raw(COLUMNS)}
      )
      SELECT * FROM repointed
      UNION ALL
      SELECT * FROM inserted
    `)
    return result.rows.map(mapRow)
  },

  async findById(db: Querier, workspaceId: string, userId: string, id: string): Promise<SavedSuggestion | null> {
    const result = await db.query<SavedSuggestionRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM saved_suggestions
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  /**
   * Pending rows on these memos take the memo's current title and abstract.
   * A title another of the owner's rows in the conversation holds stays as it
   * was, which the dedup index would refuse. Returns the rows that changed.
   */
  async syncPendingWithMemos(db: Querier, workspaceId: string, memoIds: string[]): Promise<SavedSuggestion[]> {
    if (memoIds.length === 0) return []
    const result = await db.query<SavedSuggestionRow>(sql`
      UPDATE saved_suggestions s SET
        title = CASE
          WHEN EXISTS (
            SELECT 1 FROM saved_suggestions t
            WHERE t.workspace_id = s.workspace_id
              AND t.conversation_id = s.conversation_id
              AND t.user_id = s.user_id
              AND t.title = m.title
              AND t.id <> s.id
          ) THEN s.title
          ELSE m.title
        END,
        context = m.abstract,
        updated_at = NOW()
      FROM memos m
      WHERE s.workspace_id = ${workspaceId}
        AND s.memo_id = ANY(${memoIds}::text[])
        AND s.status = ${SavedSuggestionStatuses.SUGGESTED}
        AND m.workspace_id = s.workspace_id
        AND m.id = s.memo_id
        AND (s.title IS DISTINCT FROM m.title OR s.context IS DISTINCT FROM m.abstract)
      RETURNING ${sql.raw(PREFIXED_COLUMNS)}
    `)
    return result.rows.map(mapRow)
  },

  async findPendingByMemoIds(db: Querier, workspaceId: string, memoIds: string[]): Promise<SavedSuggestion[]> {
    if (memoIds.length === 0) return []
    const result = await db.query<SavedSuggestionRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM saved_suggestions
      WHERE workspace_id = ${workspaceId}
        AND memo_id = ANY(${memoIds}::text[])
        AND status = ${SavedSuggestionStatuses.SUGGESTED}
    `)
    return result.rows.map(mapRow)
  },

  async listByUser(
    db: Querier,
    workspaceId: string,
    userId: string,
    opts: ListSuggestionsOpts
  ): Promise<SavedSuggestion[]> {
    const limit = opts.limit ?? 50
    const hasCursor = opts.cursor !== undefined
    const cursor = opts.cursor ?? ""
    // A pending row whose action item is no longer open is hidden, so a long run
    // of retired items can never push an open one off the page.
    const result = await db.query<SavedSuggestionRow>(sql`
      SELECT ${sql.raw(PREFIXED_COLUMNS)}
      FROM saved_suggestions s
      LEFT JOIN memos m ON m.workspace_id = s.workspace_id AND m.id = s.memo_id
      WHERE s.workspace_id = ${workspaceId}
        AND s.user_id = ${userId}
        AND s.status = ${opts.status}
        AND (s.status <> ${SavedSuggestionStatuses.SUGGESTED} OR s.memo_id IS NULL OR m.status = ${MemoStatuses.ACTIVE})
        AND (${!hasCursor} OR (s.created_at, s.id) < (
          SELECT created_at, id FROM saved_suggestions
          WHERE id = ${cursor} AND workspace_id = ${workspaceId} AND user_id = ${userId}
        ))
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRow)
  },

  /**
   * Transition status with a guarded UPDATE (INV-20). The `expectedStatus`
   * predicate makes accept/dismiss idempotent: a second accept finds no
   * suggested row and returns null instead of double-creating a saved item.
   * `savedMessageId` is pinned on accept so the suggestion deep-links to the
   * item it produced.
   */
  async updateStatus(
    db: Querier,
    workspaceId: string,
    userId: string,
    id: string,
    params: { status: SavedSuggestionStatus; expectedStatus: SavedSuggestionStatus; savedMessageId?: string | null }
  ): Promise<SavedSuggestion | null> {
    const result = await db.query<SavedSuggestionRow>(sql`
      UPDATE saved_suggestions SET
        status = ${params.status},
        saved_message_id = COALESCE(${params.savedMessageId ?? null}, saved_message_id),
        status_changed_at = NOW(),
        updated_at = NOW()
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND status = ${params.expectedStatus}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}
