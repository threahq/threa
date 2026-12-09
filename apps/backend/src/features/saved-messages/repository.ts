import type { Querier } from "../../db"
import { sql } from "../../db"
import { savedMessageId } from "../../lib/id"
import { SavedStatuses, type SavedStatus } from "@threahq/types"

interface SavedMessageRow {
  id: string
  workspace_id: string
  user_id: string
  message_id: string | null
  stream_id: string | null
  conversation_id: string | null
  status: string
  title: string | null
  note: string | null
  remind_at: Date | null
  reminder_sent_at: Date | null
  reminder_queue_message_id: string | null
  reminder_generation: number
  saved_at: Date
  status_changed_at: Date
  created_at: Date
  updated_at: Date
}

export interface SavedMessage {
  id: string
  workspaceId: string
  userId: string
  messageId: string | null
  streamId: string | null
  conversationId: string | null
  status: SavedStatus
  title: string | null
  note: string | null
  remindAt: Date | null
  reminderSentAt: Date | null
  reminderQueueMessageId: string | null
  reminderGeneration: number
  savedAt: Date
  statusChangedAt: Date
  createdAt: Date
  updatedAt: Date
}

export interface UpsertSavedParams {
  workspaceId: string
  userId: string
  messageId: string
  streamId: string
  conversationId: string | null
  remindAt: Date | null
}

export interface InsertStandaloneParams {
  workspaceId: string
  userId: string
  title: string
  note: string | null
  remindAt: Date | null
}

export interface SavedUpsertResult {
  saved: SavedMessage
  inserted: boolean
  previousReminderQueueMessageId: string | null
}

export interface ListSavedOpts {
  status: SavedStatus
  limit?: number
  cursor?: string
}

const SAVED_MESSAGE_COLUMNS =
  "id, workspace_id, user_id, message_id, stream_id, conversation_id, status, title, note, remind_at, reminder_sent_at, reminder_queue_message_id, reminder_generation, saved_at, status_changed_at, created_at, updated_at"

function mapRow(row: SavedMessageRow): SavedMessage {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    messageId: row.message_id,
    streamId: row.stream_id,
    conversationId: row.conversation_id,
    status: row.status as SavedStatus,
    title: row.title,
    note: row.note,
    remindAt: row.remind_at,
    reminderSentAt: row.reminder_sent_at,
    reminderQueueMessageId: row.reminder_queue_message_id,
    reminderGeneration: row.reminder_generation,
    savedAt: row.saved_at,
    statusChangedAt: row.status_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export const SavedMessagesRepository = {
  async upsert(db: Querier, params: UpsertSavedParams): Promise<SavedUpsertResult> {
    const id = savedMessageId()
    const result = await db.query<
      SavedMessageRow & { inserted: boolean; previous_reminder_queue_message_id: string | null }
    >(sql`
      WITH old AS (
        SELECT reminder_queue_message_id
        FROM saved_messages
        WHERE workspace_id = ${params.workspaceId}
          AND user_id = ${params.userId}
          AND message_id = ${params.messageId}
      )
      INSERT INTO saved_messages (
        id, workspace_id, user_id, message_id, stream_id, conversation_id, status, remind_at
      )
      VALUES (
        ${id},
        ${params.workspaceId},
        ${params.userId},
        ${params.messageId},
        ${params.streamId},
        ${params.conversationId},
        ${SavedStatuses.SAVED},
        ${params.remindAt}
      )
      ON CONFLICT (workspace_id, user_id, message_id) WHERE message_id IS NOT NULL DO UPDATE SET
        status = ${SavedStatuses.SAVED},
        remind_at = EXCLUDED.remind_at,
        -- Re-saving overwrites the origin with the current surface's: a save from
        -- the stream timeline (null) clears a prior conversation origin, matching
        -- the latest-write-wins semantics of remind_at above.
        conversation_id = EXCLUDED.conversation_id,
        reminder_sent_at = NULL,
        reminder_queue_message_id = NULL,
        saved_at = CASE
          WHEN saved_messages.status <> ${SavedStatuses.SAVED} THEN NOW()
          ELSE saved_messages.saved_at
        END,
        status_changed_at = CASE
          WHEN saved_messages.status <> ${SavedStatuses.SAVED} THEN NOW()
          ELSE saved_messages.status_changed_at
        END,
        updated_at = NOW()
      RETURNING
        ${sql.raw(SAVED_MESSAGE_COLUMNS)},
        (xmax = 0) AS inserted,
        (SELECT reminder_queue_message_id FROM old) AS previous_reminder_queue_message_id
    `)
    const row = result.rows[0]!
    return {
      saved: mapRow(row),
      inserted: row.inserted,
      previousReminderQueueMessageId: row.previous_reminder_queue_message_id,
    }
  },

  async insertStandalone(db: Querier, params: InsertStandaloneParams): Promise<SavedMessage> {
    const id = savedMessageId()
    const result = await db.query<SavedMessageRow>(sql`
      INSERT INTO saved_messages (
        id, workspace_id, user_id, status, title, note, remind_at
      )
      VALUES (
        ${id},
        ${params.workspaceId},
        ${params.userId},
        ${SavedStatuses.SAVED},
        ${params.title},
        ${params.note},
        ${params.remindAt}
      )
      RETURNING ${sql.raw(SAVED_MESSAGE_COLUMNS)}
    `)
    return mapRow(result.rows[0]!)
  },

  async updateContent(
    db: Querier,
    workspaceId: string,
    userId: string,
    savedId: string,
    params: { title?: string; note?: string | null }
  ): Promise<SavedMessage | null> {
    const setTitle = params.title !== undefined
    const setNote = params.note !== undefined
    const result = await db.query<SavedMessageRow>(sql`
      UPDATE saved_messages SET
        title = CASE WHEN ${setTitle} THEN ${params.title ?? null} ELSE title END,
        note = CASE WHEN ${setNote} THEN ${params.note ?? null} ELSE note END,
        updated_at = NOW()
      WHERE id = ${savedId}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
      RETURNING ${sql.raw(SAVED_MESSAGE_COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findById(db: Querier, workspaceId: string, userId: string, savedId: string): Promise<SavedMessage | null> {
    const result = await db.query<SavedMessageRow>(sql`
      SELECT ${sql.raw(SAVED_MESSAGE_COLUMNS)}
      FROM saved_messages
      WHERE id = ${savedId} AND workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByMessageId(
    db: Querier,
    workspaceId: string,
    userId: string,
    messageId: string
  ): Promise<SavedMessage | null> {
    const result = await db.query<SavedMessageRow>(sql`
      SELECT ${sql.raw(SAVED_MESSAGE_COLUMNS)}
      FROM saved_messages
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND message_id = ${messageId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByMessageIds(
    db: Querier,
    workspaceId: string,
    userId: string,
    messageIds: string[]
  ): Promise<SavedMessage[]> {
    if (messageIds.length === 0) return []
    const result = await db.query<SavedMessageRow>(sql`
      SELECT ${sql.raw(SAVED_MESSAGE_COLUMNS)}
      FROM saved_messages
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND message_id = ANY(${messageIds}::text[])
    `)
    return result.rows.map(mapRow)
  },

  async listByUser(db: Querier, workspaceId: string, userId: string, opts: ListSavedOpts): Promise<SavedMessage[]> {
    const limit = opts.limit ?? 50
    const hasCursor = opts.cursor !== undefined
    const cursor = opts.cursor ?? ""
    const useSavedAt = opts.status === SavedStatuses.SAVED

    if (useSavedAt) {
      const result = await db.query<SavedMessageRow>(sql`
        SELECT ${sql.raw(SAVED_MESSAGE_COLUMNS)}
        FROM saved_messages
        WHERE workspace_id = ${workspaceId}
          AND user_id = ${userId}
          AND status = ${opts.status}
          AND (${!hasCursor} OR saved_at < (
            SELECT saved_at FROM saved_messages
            WHERE id = ${cursor} AND workspace_id = ${workspaceId} AND user_id = ${userId}
          ))
        ORDER BY saved_at DESC
        LIMIT ${limit}
      `)
      return result.rows.map(mapRow)
    }

    const result = await db.query<SavedMessageRow>(sql`
      SELECT ${sql.raw(SAVED_MESSAGE_COLUMNS)}
      FROM saved_messages
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND status = ${opts.status}
        AND (${!hasCursor} OR status_changed_at < (
          SELECT status_changed_at FROM saved_messages
          WHERE id = ${cursor} AND workspace_id = ${workspaceId} AND user_id = ${userId}
        ))
      ORDER BY status_changed_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRow)
  },

  async updateStatus(
    db: Querier,
    workspaceId: string,
    userId: string,
    savedId: string,
    newStatus: SavedStatus
  ): Promise<SavedMessage | null> {
    const result = await db.query<SavedMessageRow>(sql`
      UPDATE saved_messages SET
        status = ${newStatus},
        status_changed_at = CASE
          WHEN status <> ${newStatus} THEN NOW()
          ELSE status_changed_at
        END,
        updated_at = NOW()
      WHERE id = ${savedId}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
      RETURNING ${sql.raw(SAVED_MESSAGE_COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async updateReminder(
    db: Querier,
    workspaceId: string,
    userId: string,
    savedId: string,
    params: { remindAt: Date | null; queueMessageId: string | null }
  ): Promise<SavedMessage | null> {
    const result = await db.query<SavedMessageRow>(sql`
      UPDATE saved_messages SET
        remind_at = ${params.remindAt},
        reminder_queue_message_id = ${params.queueMessageId},
        reminder_sent_at = NULL,
        updated_at = NOW()
      WHERE id = ${savedId}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
      RETURNING ${sql.raw(SAVED_MESSAGE_COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markReminderSent(
    db: Querier,
    workspaceId: string,
    savedId: string,
    sentAt: Date
  ): Promise<SavedMessage | null> {
    const result = await db.query<SavedMessageRow>(sql`
      UPDATE saved_messages SET
        reminder_sent_at = ${sentAt},
        updated_at = NOW()
      WHERE id = ${savedId}
        AND workspace_id = ${workspaceId}
        AND reminder_sent_at IS NULL
        AND status = ${SavedStatuses.SAVED}
      RETURNING ${sql.raw(SAVED_MESSAGE_COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async delete(db: Querier, workspaceId: string, userId: string, savedId: string): Promise<boolean> {
    const result = await db.query(sql`
      DELETE FROM saved_messages
      WHERE id = ${savedId}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
    `)
    return (result.rowCount ?? 0) > 0
  },
}
