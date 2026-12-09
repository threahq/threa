import type { Querier } from "../../db"
import { sql } from "../../db"
import {
  ScheduledMessageStatuses,
  type ScheduledMessageStatus,
  type JSONContent,
  type ConversationDirective,
} from "@threahq/types"

interface ScheduledMessageRow {
  id: string
  workspace_id: string
  user_id: string
  stream_id: string
  parent_anchor_id: string | null
  content_json: JSONContent
  content_markdown: string
  attachment_ids: string[]
  metadata: Record<string, string> | null
  conversation_directive: ConversationDirective | null
  consented_share_source_ids: string[]
  scheduled_for: Date
  status: string
  sent_message_id: string | null
  last_error: string | null
  queue_message_id: string | null
  edit_active_until: Date | null
  client_message_id: string | null
  retry_count: number
  version: number
  created_at: Date
  updated_at: Date
  status_changed_at: Date
}

export interface ScheduledMessage {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  parentMessageId: string | null
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds: string[]
  metadata: Record<string, string> | null
  conversationDirective: ConversationDirective | null
  consentedShareSourceIds: string[]
  scheduledFor: Date
  status: ScheduledMessageStatus
  sentMessageId: string | null
  lastError: string | null
  queueMessageId: string | null
  editActiveUntil: Date | null
  clientMessageId: string | null
  retryCount: number
  version: number
  createdAt: Date
  updatedAt: Date
  statusChangedAt: Date
}

export interface InsertScheduledMessageParams {
  id: string
  workspaceId: string
  userId: string
  streamId: string
  parentMessageId: string | null
  contentJson: JSONContent
  contentMarkdown: string
  attachmentIds: string[]
  metadata: Record<string, string> | null
  conversationDirective: ConversationDirective | null
  consentedShareSourceIds: string[]
  scheduledFor: Date
  clientMessageId: string | null
}

export interface ListScheduledOpts {
  status: ScheduledMessageStatus
  streamId?: string
  limit?: number
  cursor?: string
}

const COLUMNS =
  "id, workspace_id, user_id, stream_id, parent_anchor_id, content_json, content_markdown, attachment_ids, metadata, conversation_directive, consented_share_source_ids, scheduled_for, status, sent_message_id, last_error, queue_message_id, edit_active_until, client_message_id, retry_count, version, created_at, updated_at, status_changed_at"

function mapRow(row: ScheduledMessageRow): ScheduledMessage {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    streamId: row.stream_id,
    parentMessageId: row.parent_anchor_id,
    contentJson: row.content_json,
    contentMarkdown: row.content_markdown,
    attachmentIds: Array.isArray(row.attachment_ids) ? row.attachment_ids : [],
    metadata: row.metadata,
    conversationDirective: row.conversation_directive,
    consentedShareSourceIds: row.consented_share_source_ids,
    scheduledFor: row.scheduled_for,
    status: row.status as ScheduledMessageStatus,
    sentMessageId: row.sent_message_id,
    lastError: row.last_error,
    queueMessageId: row.queue_message_id,
    editActiveUntil: row.edit_active_until,
    clientMessageId: row.client_message_id,
    retryCount: row.retry_count,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    statusChangedAt: row.status_changed_at,
  }
}

export const ScheduledMessagesRepository = {
  async insert(db: Querier, params: InsertScheduledMessageParams): Promise<ScheduledMessage> {
    const result = await db.query<ScheduledMessageRow>(sql`
      INSERT INTO scheduled_messages (
        id, workspace_id, user_id, stream_id, parent_anchor_id,
        content_json, content_markdown, attachment_ids, metadata,
        conversation_directive, consented_share_source_ids, scheduled_for, status, client_message_id
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.userId},
        ${params.streamId},
        ${params.parentMessageId},
        ${JSON.stringify(params.contentJson)}::jsonb,
        ${params.contentMarkdown},
        ${JSON.stringify(params.attachmentIds)}::jsonb,
        ${params.metadata ? JSON.stringify(params.metadata) : null}::jsonb,
        ${params.conversationDirective ? JSON.stringify(params.conversationDirective) : null}::jsonb,
        ${params.consentedShareSourceIds},
        ${params.scheduledFor},
        ${ScheduledMessageStatuses.PENDING},
        ${params.clientMessageId}
      )
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return mapRow(result.rows[0]!)
  },

  async findById(db: Querier, workspaceId: string, userId: string, id: string): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM scheduled_messages
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByIdScoped(db: Querier, workspaceId: string, id: string): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM scheduled_messages
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByClientMessageId(
    db: Querier,
    workspaceId: string,
    userId: string,
    clientMessageId: string
  ): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM scheduled_messages
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND client_message_id = ${clientMessageId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async listByUser(
    db: Querier,
    workspaceId: string,
    userId: string,
    opts: ListScheduledOpts
  ): Promise<ScheduledMessage[]> {
    const limit = opts.limit ?? 50
    const hasCursor = opts.cursor !== undefined
    const cursor = opts.cursor ?? ""
    const usePending = opts.status === ScheduledMessageStatuses.PENDING
    const streamFilter = opts.streamId ?? null

    const orderColumn = usePending ? "scheduled_for" : "status_changed_at"
    const direction = usePending ? "ASC" : "DESC"
    const cursorOp = usePending ? ">" : "<"

    const result = await db.query<ScheduledMessageRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM scheduled_messages
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND status = ${opts.status}
        AND (${streamFilter}::text IS NULL OR stream_id = ${streamFilter})
        AND (${!hasCursor} OR (${sql.raw(orderColumn)}, id) ${sql.raw(cursorOp)} (
          SELECT ${sql.raw(orderColumn)}, id FROM scheduled_messages
          WHERE id = ${cursor} AND workspace_id = ${workspaceId} AND user_id = ${userId}
        ))
      ORDER BY ${sql.raw(orderColumn)} ${sql.raw(direction)}, id ${sql.raw(direction)}
      LIMIT ${limit}
    `)
    return result.rows.map(mapRow)
  },

  async update(
    db: Querier,
    params: {
      workspaceId: string
      userId: string
      id: string
      expectedVersion: number
      contentJson?: JSONContent
      contentMarkdown?: string
      attachmentIds?: string[]
      metadata?: Record<string, string> | null
      consentedShareSourceIds?: string[]
      scheduledFor?: Date
    }
  ): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        content_json = COALESCE(${
          params.contentJson === undefined ? null : JSON.stringify(params.contentJson)
        }::jsonb, content_json),
        content_markdown = COALESCE(${params.contentMarkdown ?? null}, content_markdown),
        attachment_ids = COALESCE(${
          params.attachmentIds === undefined ? null : JSON.stringify(params.attachmentIds)
        }::jsonb, attachment_ids),
        metadata = CASE
          WHEN ${params.metadata === undefined}::boolean THEN metadata
          ELSE ${params.metadata ? JSON.stringify(params.metadata) : null}::jsonb
        END,
        consented_share_source_ids = COALESCE(${params.consentedShareSourceIds ?? null}::text[], consented_share_source_ids),
        scheduled_for = COALESCE(${params.scheduledFor ?? null}, scheduled_for),
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND user_id = ${params.userId}
        AND status = ${ScheduledMessageStatuses.PENDING}
        AND version = ${params.expectedVersion}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async bumpEditFence(
    db: Querier,
    params: { workspaceId: string; id: string; ttlSeconds: number }
  ): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        edit_active_until = GREATEST(
          edit_active_until,
          NOW() + (${params.ttlSeconds} || ' seconds')::interval
        )
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status = ${ScheduledMessageStatuses.PENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async releaseEditFence(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE scheduled_messages SET
        edit_active_until = NULL
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND status = ${ScheduledMessageStatuses.PENDING}
    `)
  },

  async tryStartSend(
    db: Querier,
    params: { workspaceId: string; id: string; ttlSeconds: number; bypassFence?: boolean; force?: boolean }
  ): Promise<ScheduledMessage | null> {
    const bypassFence = params.bypassFence ?? false
    const force = params.force ?? false
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        status = ${ScheduledMessageStatuses.SENDING},
        status_changed_at = NOW(),
        edit_active_until = NOW() + (${params.ttlSeconds} || ' seconds')::interval,
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status = ${ScheduledMessageStatuses.PENDING}
        AND (${force}::boolean OR scheduled_for <= NOW())
        AND (
          ${bypassFence}::boolean
          OR edit_active_until IS NULL
          OR edit_active_until <= NOW()
        )
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markSent(
    db: Querier,
    params: { workspaceId: string; id: string; sentMessageId: string }
  ): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        status = ${ScheduledMessageStatuses.SENT},
        sent_message_id = ${params.sentMessageId},
        edit_active_until = NULL,
        last_error = NULL,
        status_changed_at = NOW(),
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status = ${ScheduledMessageStatuses.SENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markFailed(
    db: Querier,
    params: { workspaceId: string; id: string; reason: string }
  ): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        status = ${ScheduledMessageStatuses.FAILED},
        last_error = ${params.reason},
        edit_active_until = NULL,
        status_changed_at = NOW(),
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${params.id}
        AND workspace_id = ${params.workspaceId}
        AND status IN (${ScheduledMessageStatuses.PENDING}, ${ScheduledMessageStatuses.SENDING})
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async incrementRetryCount(db: Querier, workspaceId: string, id: string): Promise<number> {
    const result = await db.query<{ retry_count: number }>(sql`
      UPDATE scheduled_messages SET
        retry_count = retry_count + 1,
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${id} AND workspace_id = ${workspaceId}
      RETURNING retry_count
    `)
    return result.rows[0]?.retry_count ?? 0
  },

  async setQueueMessageId(db: Querier, workspaceId: string, id: string, queueMessageId: string | null): Promise<void> {
    await db.query(sql`
      UPDATE scheduled_messages SET
        queue_message_id = ${queueMessageId},
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },

  async cancel(db: Querier, workspaceId: string, userId: string, id: string): Promise<ScheduledMessage | null> {
    const result = await db.query<ScheduledMessageRow>(sql`
      UPDATE scheduled_messages SET
        status = ${ScheduledMessageStatuses.CANCELLED},
        edit_active_until = NULL,
        status_changed_at = NOW(),
        updated_at = NOW(),
        version = version + 1
      WHERE id = ${id}
        AND workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND status = ${ScheduledMessageStatuses.PENDING}
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}
