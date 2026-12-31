import type { Querier } from "../../db"
import { sql } from "../../db"
import type { AuthorType, ConversationIntent, JSONContent, LastMessagePreview } from "@threahq/types"
import { detectSearchConfig } from "@threahq/backend-common/text-search-config"
import { REPLY_COUNT_SUBQUERY, anchorMessageId } from "@threahq/record"
import type { MoveEventSequenceUpdate } from "../streams"

interface MessageRow {
  id: string
  stream_id: string
  sequence: string
  author_id: string
  author_type: string
  content_json: JSONContent
  content_markdown: string
  reply_count: number
  client_message_id: string | null
  sent_via: string | null
  metadata: Record<string, string>
  conversation_intent: string | null
  revision: number
  edited_at: Date | null
  deleted_at: Date | null
  created_at: Date
  ciphertext: Buffer | null
  envelope: unknown | null
  e2e_version: number | null
}

interface ReactionRow {
  message_id: string
  user_id: string
  emoji: string
}

export interface Message {
  id: string
  streamId: string
  sequence: bigint
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  replyCount: number
  clientMessageId: string | null
  sentVia: string | null
  reactions: Record<string, string[]>
  metadata: Record<string, string>
  conversationIntent: ConversationIntent | null
  revision: number
  editedAt: Date | null
  deletedAt: Date | null
  createdAt: Date
  ciphertext: Buffer | null
  envelope: unknown | null
  e2eVersion: number | null
}

export interface InvocationSourceState {
  messageId: string
  workspaceId: string
  streamId: string
  revision: number
  deleted: boolean
  contentJson: JSONContent
  contentMarkdown: string
  ciphertext: Buffer | null
  envelope: unknown | null
  authorId: string
  authorType: AuthorType
  metadata: Record<string, string>
}

export interface InsertMessageParams {
  id: string
  workspaceId: string
  streamId: string
  sequence: bigint
  authorId: string
  authorType: AuthorType
  contentJson: JSONContent
  contentMarkdown: string
  clientMessageId?: string
  sentVia?: string
  metadata?: Record<string, string>
  conversationIntent?: ConversationIntent
  ciphertext?: Buffer
  envelope?: unknown
  e2eVersion?: number
  createdAt?: Date
  editedAt?: Date | null
}

export type MoveMessageSequenceUpdate = MoveEventSequenceUpdate

function mapRowToMessage(row: MessageRow, reactions: Record<string, string[]> = {}): Message {
  return {
    id: row.id,
    streamId: row.stream_id,
    sequence: BigInt(row.sequence),
    authorId: row.author_id,
    authorType: row.author_type as AuthorType,
    contentJson: row.content_json,
    contentMarkdown: row.content_markdown,
    replyCount: row.reply_count,
    clientMessageId: row.client_message_id,
    sentVia: row.sent_via,
    reactions,
    metadata: row.metadata ?? {},
    conversationIntent: row.conversation_intent as ConversationIntent | null,
    revision: row.revision,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    ciphertext: row.ciphertext,
    envelope: row.envelope,
    e2eVersion: row.e2e_version,
  }
}

function aggregateReactions(rows: ReactionRow[]): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const row of rows) {
    if (!result[row.emoji]) {
      result[row.emoji] = []
    }
    result[row.emoji].push(row.user_id)
  }
  for (const emoji of Object.keys(result)) {
    if (result[emoji].length === 0) {
      delete result[emoji]
    }
  }
  return result
}

function aggregateReactionsByMessage(rows: ReactionRow[]): Map<string, Record<string, string[]>> {
  const byMessage = new Map<string, ReactionRow[]>()
  for (const row of rows) {
    const existing = byMessage.get(row.message_id) ?? []
    existing.push(row)
    byMessage.set(row.message_id, existing)
  }

  const result = new Map<string, Record<string, string[]>>()
  for (const [messageId, reactions] of byMessage) {
    result.set(messageId, aggregateReactions(reactions))
  }
  return result
}

const SELECT_FIELDS = `
  id, stream_id, sequence, author_id, author_type,
  content_json, content_markdown, ${REPLY_COUNT_SUBQUERY("messages")}, client_message_id, sent_via,
  metadata, conversation_intent, revision,
  edited_at, deleted_at, created_at,
  ciphertext, envelope, e2e_version
`

const QUALIFIED_SELECT_FIELDS = `
  m.id, m.stream_id, m.sequence, m.author_id, m.author_type,
  m.content_json, m.content_markdown, ${REPLY_COUNT_SUBQUERY("m")}, m.client_message_id, m.sent_via,
  m.metadata, m.conversation_intent, m.revision,
  m.edited_at, m.deleted_at, m.created_at,
  m.ciphertext, m.envelope, m.e2e_version
`

export const MessageRepository = {
  async findInvocationSourceStateForShare(
    db: Querier,
    params: { workspaceId: string; messageId: string }
  ): Promise<InvocationSourceState | null> {
    const result = await db.query<MessageRow & { workspace_id: string }>(sql`
      SELECT m.*, 0 AS reply_count
      FROM messages m
      WHERE m.workspace_id = ${params.workspaceId}
        AND m.id = ${params.messageId}
      FOR SHARE OF m
    `)
    const row = result.rows[0]
    if (!row) return null
    return {
      messageId: row.id,
      workspaceId: row.workspace_id,
      streamId: row.stream_id,
      revision: row.revision,
      deleted: row.deleted_at !== null,
      contentJson: row.content_json,
      contentMarkdown: row.content_markdown,
      ciphertext: row.ciphertext,
      envelope: row.envelope,
      authorId: row.author_id,
      authorType: row.author_type as AuthorType,
      metadata: row.metadata ?? {},
    }
  },

  async findByClientMessageId(
    db: Querier,
    workspaceId: string,
    streamId: string,
    clientMessageId: string
  ): Promise<Message | null> {
    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND client_message_id = ${clientMessageId}
    `)
    if (!result.rows[0]) return null

    const reactionsResult = await db.query<ReactionRow>(
      sql`SELECT message_id, user_id, emoji FROM reactions WHERE workspace_id = ${workspaceId} AND message_id = ${result.rows[0].id}`
    )
    const reactions = aggregateReactions(reactionsResult.rows)

    return mapRowToMessage(result.rows[0], reactions)
  },

  async findByIdForUpdate(db: Querier, workspaceId: string, id: string): Promise<Message | null> {
    const result = await db.query<MessageRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`
    )
    if (!result.rows[0]) return null
    return mapRowToMessage(result.rows[0])
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<Message | null> {
    const result = await db.query<MessageRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM messages WHERE workspace_id = ${workspaceId} AND id = ${id}`
    )
    if (!result.rows[0]) return null

    const reactionsResult = await db.query<ReactionRow>(
      sql`SELECT message_id, user_id, emoji FROM reactions WHERE workspace_id = ${workspaceId} AND message_id = ${id}`
    )
    const reactions = aggregateReactions(reactionsResult.rows)

    return mapRowToMessage(result.rows[0], reactions)
  },

  async findByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, Message>> {
    if (ids.length === 0) return new Map()

    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
    `)

    if (result.rows.length === 0) return new Map()

    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${ids})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    const map = new Map<string, Message>()
    for (const row of result.rows) {
      map.set(row.id, mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
    }
    return map
  },

  async findStreamIdsByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; stream_id: string }>(sql`
      SELECT id, stream_id FROM messages WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
    `)
    return new Map(result.rows.map((row) => [row.id, row.stream_id]))
  },

  async filterParticipants(
    db: Querier,
    workspaceId: string,
    streamIds: string[],
    userIds: string[]
  ): Promise<Set<string>> {
    if (streamIds.length === 0 || userIds.length === 0) return new Set()
    const result = await db.query<{ user_id: string }>(sql`
      SELECT author_id AS user_id FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
        AND author_id = ANY(${userIds})
        AND deleted_at IS NULL
      UNION
      SELECT r.user_id FROM reactions r
      JOIN messages m ON m.workspace_id = r.workspace_id AND m.id = r.message_id
      WHERE r.workspace_id = ${workspaceId}
        AND r.user_id = ANY(${userIds})
        AND m.stream_id = ANY(${streamIds})
        AND m.deleted_at IS NULL
    `)
    return new Set(result.rows.map((row) => row.user_id))
  },

  async findByIdsForUpdate(db: Querier, workspaceId: string, ids: string[]): Promise<Message[]> {
    if (ids.length === 0) return []

    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
      ORDER BY sequence ASC
      FOR UPDATE
    `)

    if (result.rows.length === 0) return []

    const messageIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
  },

  async findByIdsInStreams(
    db: Querier,
    workspaceId: string,
    ids: string[],
    streamIds: string[]
  ): Promise<Map<string, Message>> {
    if (ids.length === 0 || streamIds.length === 0) return new Map()

    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${ids})
        AND stream_id = ANY(${streamIds})
        AND deleted_at IS NULL
    `)

    if (result.rows.length === 0) return new Map()

    const foundIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${foundIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    const map = new Map<string, Message>()
    for (const row of result.rows) {
      map.set(row.id, mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
    }
    return map
  },

  async listLatestByIdsBefore(
    db: Querier,
    workspaceId: string,
    streamId: string,
    ids: string[],
    beforeSequence: bigint,
    limit: number
  ): Promise<Message[]> {
    if (ids.length === 0 || limit <= 0) return []

    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND id = ANY(${ids})
        AND sequence < ${beforeSequence.toString()}
        AND deleted_at IS NULL
      ORDER BY sequence DESC
      LIMIT ${limit}
    `)

    if (result.rows.length === 0) return []

    const foundIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${foundIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {})).reverse()
  },

  async findThreadRoot(
    db: Querier,
    workspaceId: string,
    stream: { parentAnchorId?: string | null }
  ): Promise<Message | null> {
    const anchorId = anchorMessageId(stream)
    if (!anchorId) return null
    const parent = await MessageRepository.findById(db, workspaceId, anchorId)
    if (!parent || parent.deletedAt) return null
    return parent
  },

  async list(
    db: Querier,
    workspaceId: string,
    streamId: string,
    filters?: { limit?: number; beforeSequence?: bigint; afterSequence?: bigint }
  ): Promise<Message[]> {
    const limit = filters?.limit ?? 50

    let messageRows: MessageRow[]
    if (filters?.afterSequence) {
      const result = await db.query<MessageRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND sequence > ${filters.afterSequence.toString()}
          AND deleted_at IS NULL
        ORDER BY sequence ASC
        LIMIT ${limit}
      `)
      messageRows = result.rows
    } else if (filters?.beforeSequence) {
      const result = await db.query<MessageRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND sequence < ${filters.beforeSequence.toString()}
          AND deleted_at IS NULL
        ORDER BY sequence DESC
        LIMIT ${limit}
      `)
      messageRows = result.rows
    } else {
      const result = await db.query<MessageRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND deleted_at IS NULL
        ORDER BY sequence DESC
        LIMIT ${limit}
      `)
      messageRows = result.rows
    }

    if (messageRows.length === 0) return []

    const messageIds = messageRows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    const messages = messageRows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
    return filters?.afterSequence ? messages : messages.reverse()
  },

  async insert(db: Querier, params: InsertMessageParams): Promise<Message> {
    const clientMessageId = params.clientMessageId ?? null
    const sentVia = params.sentVia ?? null
    const metadata = params.metadata ?? {}

    const onConflict = clientMessageId
      ? "ON CONFLICT (workspace_id, stream_id, client_message_id) WHERE client_message_id IS NOT NULL DO NOTHING"
      : ""

    const ciphertext = params.ciphertext ?? null
    const envelope = params.envelope !== undefined ? JSON.stringify(params.envelope) : null
    const e2eVersion = params.e2eVersion ?? null
    const conversationIntent = params.conversationIntent ?? null

    const result = await db.query<MessageRow>(sql`
      INSERT INTO messages (
        id, workspace_id, stream_id, sequence, author_id, author_type,
        content_json, content_markdown, search_config, client_message_id, sent_via, metadata,
        conversation_intent, ciphertext, envelope, e2e_version, created_at, edited_at
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.streamId},
        ${params.sequence.toString()},
        ${params.authorId},
        ${params.authorType},
        ${JSON.stringify(params.contentJson)},
        ${params.contentMarkdown},
        ${detectSearchConfig(params.contentMarkdown)},
        ${clientMessageId},
        ${sentVia},
        ${JSON.stringify(metadata)},
        ${conversationIntent},
        ${ciphertext},
        ${envelope},
        ${e2eVersion},
        COALESCE(${params.createdAt ?? null}::timestamptz, NOW()),
        ${params.editedAt ?? null}
      )
      ${sql.raw(onConflict)}
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)

    if (!result.rows[0] && clientMessageId) {
      const existing = await this.findByClientMessageId(db, params.workspaceId, params.streamId, clientMessageId)
      if (existing) return existing
      throw new Error(`Insert conflict but no existing message found for clientMessageId ${clientMessageId}`)
    }

    return mapRowToMessage(result.rows[0])
  },

  async moveToStream(
    db: Querier,
    workspaceId: string,
    destinationStreamId: string,
    updates: MoveMessageSequenceUpdate[]
  ): Promise<Message[]> {
    if (updates.length === 0) return []

    const messageIds = updates.map((update) => update.messageId)
    const sequences = updates.map((update) => update.sequence.toString())

    const result = await db.query<MessageRow>(
      `UPDATE messages m
       SET stream_id = $1, sequence = updates.new_sequence
       FROM (
         SELECT * FROM unnest($2::text[], $3::bigint[]) AS u(id, new_sequence)
       ) updates
       WHERE m.workspace_id = $4 AND m.id = updates.id
       RETURNING ${QUALIFIED_SELECT_FIELDS}`,
      [destinationStreamId, messageIds, sequences, workspaceId]
    )

    if (result.rows.length === 0) return []

    const movedIds = result.rows.map((row) => row.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${movedIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
  },

  async updateStreamScopedReferences(
    db: Querier,
    params: { workspaceId: string; sourceStreamId: string; destinationStreamId: string; messageIds: string[] }
  ): Promise<void> {
    if (params.messageIds.length === 0) return

    await db.query(sql`
      UPDATE attachments
      SET stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE saved_messages
      SET stream_id = ${params.destinationStreamId}, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE user_activity
      SET stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE researcher_cache
      SET stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE memo_pending_items
      SET stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND item_type = 'message'
        AND item_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE link_previews
      SET target_stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND target_stream_id = ${params.sourceStreamId}
        AND target_message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE shared_messages
      SET source_stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND source_stream_id = ${params.sourceStreamId}
        AND source_message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE shared_messages
      SET target_stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND target_stream_id = ${params.sourceStreamId}
        AND share_message_id = ANY(${params.messageIds})
    `)

    await db.query(sql`
      UPDATE agent_sessions
      SET stream_id = ${params.destinationStreamId}
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND (
          response_message_id = ANY(${params.messageIds})
          OR sent_message_ids && ${params.messageIds}
        )
    `)
  },

  async findAgentSessionIdsForMessages(
    db: Querier,
    params: { workspaceId: string; sourceStreamId: string; messageIds: string[] }
  ): Promise<string[]> {
    if (params.messageIds.length === 0) return []

    const result = await db.query<{ id: string }>(sql`
      SELECT id
      FROM agent_sessions
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ${params.sourceStreamId}
        AND (
          response_message_id = ANY(${params.messageIds})
          OR sent_message_ids && ${params.messageIds}
        )
    `)
    return result.rows.map((row) => row.id)
  },

  async findByMetadata(
    db: Querier,
    params: {
      workspaceId: string
      streamIds: string[]
      filter: Record<string, string>
      streamId?: string
      limit?: number
    }
  ): Promise<Message[]> {
    if (params.streamIds.length === 0) return []
    if (Object.keys(params.filter).length === 0) return []
    const limit = params.limit ?? 20

    let effectiveStreams: string[]
    if (params.streamId) {
      effectiveStreams = params.streamIds.includes(params.streamId) ? [params.streamId] : []
    } else {
      effectiveStreams = params.streamIds
    }
    if (effectiveStreams.length === 0) return []

    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${params.workspaceId}
        AND stream_id = ANY(${effectiveStreams})
        AND deleted_at IS NULL
        AND metadata @> ${JSON.stringify(params.filter)}::jsonb
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit}
    `)

    if (result.rows.length === 0) return []

    const messageIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${params.workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
  },

  async updateContent(
    db: Querier,
    workspaceId: string,
    id: string,
    contentJson: JSONContent,
    contentMarkdown: string,
    editedAt?: Date
  ): Promise<Message | null> {
    const result = await db.query<MessageRow>(sql`
      UPDATE messages
      SET content_json = ${JSON.stringify(contentJson)}, content_markdown = ${contentMarkdown},
          search_config = ${detectSearchConfig(contentMarkdown)}, edited_at = COALESCE(${editedAt ?? null}::timestamptz, NOW()),
          revision = GREATEST(
            revision + 1,
            (
              SELECT COALESCE(MAX(version_number), 0) + 1 FROM message_versions
              WHERE workspace_id = ${workspaceId} AND message_id = messages.id
            )
          )
      WHERE workspace_id = ${workspaceId} AND id = ${id}
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    if (!result.rows[0]) return null
    return this.findById(db, workspaceId, id)
  },

  async rewriteContent(
    db: Querier,
    workspaceId: string,
    id: string,
    contentJson: JSONContent,
    contentMarkdown: string
  ): Promise<void> {
    await db.query(sql`
      UPDATE messages
      SET content_json = ${JSON.stringify(contentJson)}, content_markdown = ${contentMarkdown},
          search_config = ${detectSearchConfig(contentMarkdown)}
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
  },

  async softDelete(db: Querier, workspaceId: string, id: string): Promise<Message | null> {
    const result = await db.query<MessageRow>(sql`
      UPDATE messages
      SET deleted_at = NOW(), revision = revision + 1
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND deleted_at IS NULL
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    if (!result.rows[0]) return null
    return this.findById(db, workspaceId, id)
  },

  async markActivityReadForDeleted(db: Querier, workspaceId: string, messageId: string): Promise<void> {
    await db.query(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND message_id = ${messageId}
        AND read_at IS NULL
    `)
  },

  async addReaction(
    db: Querier,
    workspaceId: string,
    messageId: string,
    emoji: string,
    userId: string
  ): Promise<{ message: Message | null; changed: boolean }> {
    const result = await db.query(sql`
      INSERT INTO reactions (workspace_id, message_id, user_id, emoji)
      VALUES (${workspaceId}, ${messageId}, ${userId}, ${emoji})
      ON CONFLICT (workspace_id, message_id, user_id, emoji) DO NOTHING
    `)
    return { message: await this.findById(db, workspaceId, messageId), changed: result.rowCount === 1 }
  },

  async removeReaction(
    db: Querier,
    workspaceId: string,
    messageId: string,
    emoji: string,
    userId: string
  ): Promise<{ message: Message | null; changed: boolean }> {
    const result = await db.query(sql`
      DELETE FROM reactions
      WHERE workspace_id = ${workspaceId}
        AND message_id = ${messageId}
        AND user_id = ${userId}
        AND emoji = ${emoji}
    `)
    return { message: await this.findById(db, workspaceId, messageId), changed: result.rowCount === 1 }
  },

  async getNamingStats(
    db: Querier,
    workspaceId: string,
    streamId: string
  ): Promise<{ count: number; latestMessageAt: Date | null }> {
    const result = await db.query<{ count: string; latest_message_at: Date | null }>(sql`
      SELECT COUNT(*)::text AS count, MAX(created_at) AS latest_message_at
      FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND deleted_at IS NULL
    `)
    return {
      count: Number(result.rows[0]?.count ?? 0),
      latestMessageAt: result.rows[0]?.latest_message_at ?? null,
    }
  },

  async countByAuthor(db: Querier, workspaceId: string, authorId: string): Promise<number> {
    const result = await db.query<{ count: string }>(sql`
      SELECT COUNT(*)::text AS count FROM messages
      WHERE workspace_id = ${workspaceId}
        AND author_id = ${authorId}
        AND deleted_at IS NULL
    `)
    return Number(result.rows[0]?.count ?? 0)
  },

  async countByStreams(db: Querier, workspaceId: string, streamIds: string[]): Promise<Map<string, number>> {
    if (streamIds.length === 0) return new Map()
    const result = await db.query<{ stream_id: string; count: string }>(sql`
      SELECT stream_id, COUNT(*)::text AS count FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
        AND deleted_at IS NULL
      GROUP BY stream_id
    `)
    const out = new Map<string, number>()
    for (const row of result.rows) out.set(row.stream_id, Number(row.count))
    return out
  },

  async spanBetweenSequences(
    db: Querier,
    workspaceId: string,
    streamId: string,
    range: { after: bigint; before: bigint; excludeIds: string[] }
  ): Promise<{ count: number; conversations: number; firstAt: Date | null; lastAt: Date | null }> {
    const result = await db.query<{
      count: string
      conversations: string
      first_at: Date | null
      last_at: Date | null
    }>(sql`
      WITH span AS (
        SELECT id, created_at FROM messages
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND sequence > ${range.after.toString()}
          AND sequence < ${range.before.toString()}
          AND deleted_at IS NULL
          AND NOT (id = ANY(${range.excludeIds}))
      )
      SELECT
        COUNT(*)::text AS count,
        (
          SELECT COUNT(*) FROM conversations c
          WHERE c.workspace_id = ${workspaceId}
            AND c.stream_id = ${streamId}
            AND c.message_ids && (SELECT array_agg(id) FROM span)
        )::text AS conversations,
        MIN(created_at) AS first_at,
        MAX(created_at) AS last_at
      FROM span
    `)
    const row = result.rows[0]
    return {
      count: Number(row?.count ?? 0),
      conversations: Number(row?.conversations ?? 0),
      firstAt: row?.first_at ?? null,
      lastAt: row?.last_at ?? null,
    }
  },

  async findDeletedAt(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, Date>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; deleted_at: Date }>(sql`
      SELECT id, deleted_at FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}) AND deleted_at IS NOT NULL
    `)
    return new Map(result.rows.map((row) => [row.id, row.deleted_at]))
  },

  async findLivePlacements(
    db: Querier,
    workspaceId: string,
    placements: Array<{ streamId: string; sequence: string }>
  ): Promise<Array<{ streamId: string; sequence: string }>> {
    if (placements.length === 0) return []
    const result = await db.query<{ stream_id: string; sequence: string }>(sql`
      SELECT m.stream_id, m.sequence::text AS sequence
      FROM unnest(${placements.map((p) => p.streamId)}::text[], ${placements.map((p) => p.sequence)}::bigint[])
        AS placement(stream_id, sequence)
      JOIN messages m ON m.stream_id = placement.stream_id AND m.sequence = placement.sequence
      WHERE m.workspace_id = ${workspaceId} AND m.deleted_at IS NULL
    `)
    return result.rows.map((row) => ({ streamId: row.stream_id, sequence: row.sequence }))
  },

  async findLatestLivePreviews(
    db: Querier,
    workspaceId: string,
    streamIds: string[]
  ): Promise<Map<string, LastMessagePreview>> {
    if (streamIds.length === 0) return new Map()
    const result = await db.query<{
      stream_id: string
      author_id: string
      author_type: AuthorType
      content_markdown: string
      created_at: Date
    }>(sql`
      SELECT stream.id AS stream_id, m.author_id, m.author_type, m.content_markdown, m.created_at
      FROM unnest(${streamIds}::text[]) AS stream(id)
      CROSS JOIN LATERAL (
        SELECT author_id, author_type, content_markdown, created_at
        FROM messages
        WHERE stream_id = stream.id AND workspace_id = ${workspaceId} AND deleted_at IS NULL
        ORDER BY sequence DESC
        LIMIT 1
      ) m
    `)
    return new Map(
      result.rows.map((row) => [
        row.stream_id,
        {
          authorId: row.author_id,
          authorType: row.author_type,
          content: row.content_markdown,
          createdAt: row.created_at.toISOString(),
        },
      ])
    )
  },

  async findThreadMessages(
    db: Querier,
    workspaceId: string,
    anchorIds: string[],
    window: { minReplies: number; maxReplies: number; maxChars: number }
  ): Promise<Map<string, Message[]>> {
    if (anchorIds.length === 0) return new Map()

    const result = await db.query<MessageRow & { parent_anchor_id: string }>(sql`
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

    if (result.rows.length === 0) return new Map()

    const messageIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    const byParent = new Map<string, Message[]>()
    for (const row of result.rows) {
      const parentId = row.parent_anchor_id
      const messages = byParent.get(parentId) ?? []
      messages.push(mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
      byParent.set(parentId, messages)
    }

    return byParent
  },

  async findSurrounding(
    db: Querier,
    workspaceId: string,
    messageId: string,
    streamId: string,
    messagesBefore: number,
    messagesAfter: number
  ): Promise<Message[]> {
    const targetResult = await db.query<{ sequence: string }>(
      sql`SELECT sequence FROM messages WHERE workspace_id = ${workspaceId} AND id = ${messageId} AND stream_id = ${streamId}`
    )
    if (!targetResult.rows[0]) return []
    const targetSequence = targetResult.rows[0].sequence

    const result = await db.query<MessageRow>(sql`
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

    if (result.rows.length === 0) return []

    const messageIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
  },

  async listBySequenceRange(
    db: Querier,
    workspaceId: string,
    streamId: string,
    startSequence: bigint,
    endSequence: bigint,
    options?: { limit?: number }
  ): Promise<Message[]> {
    if (endSequence < startSequence) return []

    const limit = options?.limit ?? 200
    const result = await db.query<MessageRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND sequence >= ${startSequence.toString()}
        AND sequence <= ${endSequence.toString()}
        AND deleted_at IS NULL
      ORDER BY sequence ASC
      LIMIT ${limit}
    `)

    if (result.rows.length === 0) return []

    const messageIds = result.rows.map((r) => r.id)
    const reactionsResult = await db.query<ReactionRow>(sql`
      SELECT message_id, user_id, emoji FROM reactions
      WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})
    `)
    const reactionsByMessage = aggregateReactionsByMessage(reactionsResult.rows)

    return result.rows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
  },
}
