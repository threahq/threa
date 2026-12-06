import type { Querier } from "../../db"
import { sql } from "../../db"
import type { AuthorType, ConversationIntent, JSONContent } from "@threahq/types"
import { detectSearchConfig } from "@threahq/backend-common/text-search-config"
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
  /** External references (e.g. GitHub PR id). Always present; `{}` when unset. */
  metadata: Record<string, string>
  /**
   * How this message's conversation was decided (see {@link ConversationIntent}).
   * `null` → the boundary-extractor inferred it; a value → the sender declared
   * it at send time, so the extractor leaves it locked (never re-clusters or
   * reassigns it).
   */
  conversationIntent: ConversationIntent | null
  /** 1 for the original body, +1 per edit. Maintained by `updateContent`. */
  revision: number
  editedAt: Date | null
  deletedAt: Date | null
  createdAt: Date
  /**
   * E2E ciphertext + envelope are populated for messages in `e2e_streams`
   * streams; `contentJson` / `contentMarkdown` carry an empty-doc placeholder
   * in that case (the canonical payload is the ciphertext). Non-E2E rows have
   * all three null.
   */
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
  /** Declared conversation intent for this message (see {@link Message.conversationIntent}). Omit to leave it inferred. */
  conversationIntent?: ConversationIntent
  /** When set, this row is an E2E ciphertext payload; `contentJson` / `contentMarkdown` should be the empty-doc placeholder. */
  ciphertext?: Buffer
  envelope?: unknown
  e2eVersion?: number
  /** A partner's copy keeps the host's times; omit both for a message written here. */
  createdAt?: Date
  editedAt?: Date | null
}

// Local alias so message-side callers read in messaging vocabulary while the
// underlying type stays canonical with the streams feature.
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
    // JSONB comes back parsed; the column has NOT NULL DEFAULT '{}' so it's always an object.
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
  // Filter out empty arrays (shouldn't happen, but defensive)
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

// `reply_count` is derived, not stored: the message's replies live in the
// thread stream anchored on it (`streams.parent_anchor_id = <message id>`), so
// the count is that thread row's maintained `reply_count` (0 when no thread).
// Correlate the workspace and BOTH anchor columns (`workspace_id`, `parent_stream_id = <msg>.stream_id`,
// `parent_anchor_id = <msg>.id`) so the lookup seeks `idx_streams_thread_anchor_typed
// (workspace_id, parent_stream_id, parent_anchor_id)` instead of scanning `streams` per row —
// this fires on every message read (lists, search, bootstrap). A thread's parent
// stream is always its anchor's stream (the move path relinks both together).
// Shared with search (INV-33/35): interpolate via `sql.raw(...)` inside `sql`
// templates, or embed in a `sql.raw` field string as here.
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

  /**
   * Map message ids to their owning stream id — the minimal lookup an access
   * check needs (resolve the stream, then gate on it) without paying for the
   * full message + reactions hydration. Unknown ids are simply absent.
   */
  async findStreamIdsByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; stream_id: string }>(sql`
      SELECT id, stream_id FROM messages WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})
    `)
    return new Map(result.rows.map((row) => [row.id, row.stream_id]))
  },

  /** The given users who wrote, or reacted on, a live message in the given streams. */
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

  /**
   * Fetch messages by ID, scoped to a workspace AND a set of accessible streams,
   * excluding soft-deleted rows. Used by quote-reply resolution where the quoted
   * message ID comes from untrusted client content (`content_json.attrs.messageId`)
   * and must be filtered against the caller's access scope.
   */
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

  /**
   * Return the parent ("root") message of a stream — the message that spawned
   * the thread — or null when the stream has no parent (channel / scratchpad /
   * DM / hard-deleted root / soft-deleted root).
   *
   * Canonical helper for the recurring "thread root forgotten" bug class:
   * every context-building path that fetches a thread's messages must also
   * include the root so the reply chain stays intelligible. Callers that use
   * `MessageRepository.list(streamId)` on a thread stream miss the root by
   * default (it lives in the parent stream). This helper centralises:
   *   1. The message-anchor check — event-anchored threads (`event_…`) have no
   *      root MESSAGE, so return null (nothing for `findById` to fetch).
   *   2. The `findById` lookup
   *   3. The soft-delete filter — `findById` doesn't filter `deletedAt IS NULL`,
   *      so without this guard a user's deleted root would still reach the AI.
   */
  async findThreadRoot(
    db: Querier,
    workspaceId: string,
    stream: { parentAnchorId?: string | null }
  ): Promise<Message | null> {
    if (!stream.parentAnchorId?.startsWith("msg_")) return null
    const parent = await MessageRepository.findById(db, workspaceId, stream.parentAnchorId)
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

    // afterSequence already returns ASC order; beforeSequence and default return DESC and need reversal
    const messages = messageRows.map((row) => mapRowToMessage(row, reactionsByMessage.get(row.id) ?? {}))
    return filters?.afterSequence ? messages : messages.reverse()
  },

  async insert(db: Querier, params: InsertMessageParams): Promise<Message> {
    const clientMessageId = params.clientMessageId ?? null
    const sentVia = params.sentVia ?? null
    const metadata = params.metadata ?? {}

    // Use ON CONFLICT DO NOTHING when a clientMessageId is provided so that
    // concurrent retries don't throw a unique-constraint error (INV-20).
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

    // If ON CONFLICT swallowed the insert, the duplicate already exists — fetch it.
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

    // shared_messages denormalizes both the source's stream and the share
    // message's stream. A move can hit either side: the moved message can be
    // a SOURCE (someone else's message embeds it) or the SHARE MESSAGE itself
    // (its body contains a `sharedMessage` node). Re-stamp both columns so the
    // pointer-invalidation broadcaster (`outbox-handler.ts`) targets the room
    // where the share actually lives, and so any future joins on
    // `source_stream_id` for navigation/UI resolve to the current stream.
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

  /**
   * Find non-deleted messages whose `metadata` JSONB contains all the given
   * key/value pairs (AND-containment via the `@>` operator, backed by the
   * `idx_messages_metadata_gin` index). Results are scoped to `streamIds` so
   * callers can apply access control (INV-8). Ordered newest-first.
   *
   * Callers are responsible for passing a non-empty `filter` and at least one
   * accessible stream id — this repo returns `[]` for either empty input.
   */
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

    // If a specific streamId is given, intersect with accessible streams. This
    // pushes the access check into SQL so unauthorized streams never leak out
    // even if the handler forgot to pre-check access.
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
    /** A partner's copy keeps the host's edit time; omit for an edit made here. */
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

  /**
   * Replaces the body without making it an edit: no edit time, no new
   * revision, as when a partner's copy follows a host rewrite of a message
   * nobody edited.
   */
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

  /**
   * A deleted message's unread activity rows would otherwise keep a phantom
   * badge until the user opens that exact stream; clients drop held rows for
   * the id on the `message_deleted` stream event.
   */
  async markActivityReadForDeleted(db: Querier, workspaceId: string, messageId: string): Promise<void> {
    await db.query(sql`
      UPDATE user_activity
      SET read_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND message_id = ${messageId}
        AND read_at IS NULL
    `)
  },

  /** `changed` is false when the reaction was already there. */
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

  /** `changed` is false when the reaction was not there. */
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

  /**
   * Count non-deleted messages per stream, keyed by streamId, so a caller
   * fanning over N refs (context-bag, sidebar previews) avoids an N-query loop.
   * Streams with no messages are absent from the map; callers default to 0.
   * INV-56.
   */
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

  /**
   * Sequence of the `windowSize`-th most recent non-deleted message in a
   * stream — i.e. the oldest message that still falls inside a budgeted
   * newest-first window of that size. Returns null when the stream has fewer
   * than `windowSize` messages (the window covers the whole stream). Mirrors
   * the filter `list()` applies (non-deleted, by `sequence`), so the floor it
   * reports matches the window `list()` would build. Used by the agent context
   * window policy to decide whether a prior session's cursor is still inside
   * the window about to be built (DM episode recency, INV-30 single query).
   */
  async findWindowFloorSequence(
    db: Querier,
    workspaceId: string,
    streamId: string,
    windowSize: number
  ): Promise<bigint | null> {
    if (windowSize < 1) return null
    const result = await db.query<{ sequence: string }>(sql`
      SELECT sequence::text AS sequence FROM messages
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND deleted_at IS NULL
      ORDER BY sequence DESC
      OFFSET ${windowSize - 1} LIMIT 1
    `)
    return result.rows[0] ? BigInt(result.rows[0].sequence) : null
  },

  async findEmbeddingSourceHashes(
    db: Querier,
    workspaceId: string,
    ids: string[]
  ): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; embedding_source_hash: string | null }>(sql`
      SELECT id, embedding_source_hash FROM messages WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
    `)
    return new Map(result.rows.map((row) => [row.id, row.embedding_source_hash]))
  },

  /**
   * Store embeddings, each guarded on the source hash the caller observed before
   * embedding (`expectedSourceHash`, null for a never-hashed row). A row whose
   * stored hash moved in the meantime is left alone, so a slow embed of older
   * text can never overwrite a newer one (INV-20). One UNNEST statement per
   * batch (INV-56). Returns the number of rows written.
   */
  async updateEmbeddings(
    db: Querier,
    workspaceId: string,
    rows: Array<{ id: string; embedding: number[]; sourceHash: string; expectedSourceHash: string | null }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const ids = rows.map((row) => row.id)
    const embeddingLiterals = rows.map((row) => `[${row.embedding.join(",")}]`)
    const hashes = rows.map((row) => row.sourceHash)
    const expected = rows.map((row) => row.expectedSourceHash)
    const result = await db.query(sql`
      UPDATE messages m
      SET embedding = v.embedding::vector, embedding_source_hash = v.source_hash
      FROM UNNEST(${ids}::text[], ${embeddingLiterals}::text[], ${hashes}::text[], ${expected}::text[])
        AS v(id, embedding, source_hash, expected_hash)
      WHERE m.workspace_id = ${workspaceId}
        AND m.id = v.id
        AND m.embedding_source_hash IS NOT DISTINCT FROM v.expected_hash
        AND m.embedding_source_hash IS DISTINCT FROM v.source_hash
    `)
    return result.rowCount ?? 0
  },

  /** Rows whose config was set in the meantime (an edit re-detects) are left alone (INV-20). */
  async fillMissingSearchConfigs(
    db: Querier,
    workspaceId: string,
    rows: Array<{ id: string; searchConfig: string }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const result = await db.query(sql`
      UPDATE messages m
      SET search_config = v.search_config
      FROM UNNEST(${rows.map((row) => row.id)}::text[], ${rows.map((row) => row.searchConfig)}::text[]) AS v(id, search_config)
      WHERE m.workspace_id = ${workspaceId} AND m.id = v.id AND m.search_config IS NULL
    `)
    return result.rowCount ?? 0
  },

  /**
   * Find the newest messages of each thread anchored on the given anchor ids:
   * at least `minReplies`, then more up to `maxReplies` while their markdown
   * fits `maxChars`. Keyed by anchorId in chronological order. Anchors may be
   * message ids (`msg_…`) or card event ids (`event_…`).
   */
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

  /** List messages in an inclusive sequence range, in chronological order. */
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

  /**
   * Every message in the message-anchored threads below `anchorIds`, at any
   * depth and including deleted ones: a reply's own thread hangs off the reply.
   * `anchorId` is the message each row replies to; `depth` 1 is a direct reply.
   */
  async findThreadTrees(
    db: Querier,
    workspaceId: string,
    anchorIds: string[]
  ): Promise<
    {
      id: string
      streamId: string
      authorId: string
      conversationIntent: string | null
      anchorId: string
      depth: number
    }[]
  > {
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
