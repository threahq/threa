import { composeSql, sql, type Querier } from "@threahq/backend-common"
import {
  ConversationStatuses,
  type ConversationStatus,
  type TitleSource,
  TitleSources,
  type BridgeConversation,
  type ConversationMapConversation,
  type ConversationMapDay,
  type StreamConversationMap,
} from "@threahq/types"

export interface ConversationRow {
  id: string
  stream_id: string
  workspace_id: string
  topic_summary: string | null
  topic_summary_source: TitleSource | null
  topic_summary_revision: number
  topic_summary_updated_by_user_id: string | null
  summary: string | null
  completeness_score: number
  confidence: number
  status: string
  parent_conversation_id: string | null
  last_activity_at: Date
  created_at: Date
  updated_at: Date
  message_ids: string[]
  participant_ids: string[]
  secondary_message_ids: string[]
}

interface ConversationMapRow {
  id: string
  stream_id: string
  topic_summary: string | null
  topic_summary_revision: number
  status: string
  created_at: Date
  last_activity_at: Date
  day: string
  count: number
  first_message_id: string
}

export interface Conversation {
  id: string
  streamId: string
  workspaceId: string
  messageIds: string[]
  participantIds: string[]
  secondaryMessageIds: string[]
  topicSummary: string | null
  topicSummarySource?: TitleSource | null
  topicSummaryRevision?: number
  topicSummaryUpdatedByUserId?: string | null
  summary: string | null
  completenessScore: number
  confidence: number
  status: ConversationStatus
  parentConversationId: string | null
  lastActivityAt: Date
  createdAt: Date
  updatedAt: Date
}

export interface SharedConversation {
  conversation: Conversation
  version: number
  topicSummarySharedRootStreamId: string | null
  summarySharedRootStreamId: string | null
}

export interface InsertConversationParams {
  id: string
  streamId: string
  workspaceId: string
  topicSummary?: string
  topicSummarySource?: TitleSource
  topicSummaryUpdatedByUserId?: string | null
  summary?: string
  completenessScore?: number
  confidence?: number
  status?: ConversationStatus
  parentConversationId?: string
  sharedRootStreamId?: string | null
  lastActivityAt?: Date
}

export interface UpdateConversationParams {
  summary?: string
  sharedRootStreamId?: string | null
  completenessScore?: number
  confidence?: number
  status?: ConversationStatus
  lastActivityAt?: Date
  statusLockedByUser?: boolean
}

export function mapRowToConversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    streamId: row.stream_id,
    workspaceId: row.workspace_id,
    messageIds: row.message_ids,
    participantIds: row.participant_ids,
    secondaryMessageIds: row.secondary_message_ids,
    topicSummary: row.topic_summary,
    topicSummarySource: row.topic_summary_source ?? (row.topic_summary !== null ? TitleSources.LEGACY : null),
    topicSummaryRevision: row.topic_summary_revision,
    topicSummaryUpdatedByUserId: row.topic_summary_updated_by_user_id,
    summary: row.summary,
    completenessScore: row.completeness_score,
    confidence: row.confidence,
    status: row.status as ConversationStatus,
    parentConversationId: row.parent_conversation_id,
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export const SELECT_FIELDS = `
  id, stream_id, workspace_id,
  message_ids, participant_ids, secondary_message_ids,
  topic_summary, topic_summary_source, topic_summary_revision, topic_summary_updated_by_user_id, summary, completeness_score, confidence, status, parent_conversation_id,
  last_activity_at, created_at, updated_at
`

export const ConversationRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<Conversation | null> {
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    if (!result.rows[0]) return null
    return mapRowToConversation(result.rows[0])
  },

  async findByIdForUpdate(db: Querier, workspaceId: string, id: string): Promise<Conversation | null> {
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE id = ${id} AND workspace_id = ${workspaceId}
      FOR UPDATE
    `)
    if (!result.rows[0]) return null
    return mapRowToConversation(result.rows[0])
  },

  async findByIdsForUpdate(db: Querier, workspaceId: string, ids: string[]): Promise<Conversation[]> {
    if (ids.length === 0) return []
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
      ORDER BY id
      FOR UPDATE
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Conversation[]> {
    if (ids.length === 0) return []
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findByStream(
    db: Querier,
    workspaceId: string,
    streamId: string,
    options?: { status?: ConversationStatus; limit?: number }
  ): Promise<Conversation[]> {
    const limit = options?.limit ?? 50

    if (options?.status) {
      const result = await db.query<ConversationRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND status = ${options.status}
        ORDER BY last_activity_at DESC
        LIMIT ${limit}
      `)
      return result.rows.map(mapRowToConversation)
    }

    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      ORDER BY last_activity_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findByStreamIncludingThreads(
    db: Querier,
    workspaceId: string,
    streamId: string,
    options?: { status?: ConversationStatus; limit?: number }
  ): Promise<Conversation[]> {
    const limit = options?.limit ?? 50

    if (options?.status) {
      const result = await db.query<ConversationRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
        WHERE workspace_id = ${workspaceId}
        AND (
          stream_id = ${streamId}
          OR stream_id IN (
            SELECT s.id FROM streams s
            WHERE s.workspace_id = ${workspaceId} AND s.type = 'thread' AND s.parent_stream_id = ${streamId}
          )
        )
        AND status = ${options.status}
        ORDER BY last_activity_at DESC
        LIMIT ${limit}
      `)
      return result.rows.map(mapRowToConversation)
    }

    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND (
          stream_id = ${streamId}
          OR stream_id IN (
            SELECT s.id FROM streams s
            WHERE s.workspace_id = ${workspaceId} AND s.type = 'thread' AND s.parent_stream_id = ${streamId}
          )
        )
      ORDER BY last_activity_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findMapByStreamIncludingThreads(
    db: Querier,
    workspaceId: string,
    streamId: string,
    timezone: string
  ): Promise<StreamConversationMap> {
    const result = await db.query<ConversationMapRow>(sql`
      WITH RECURSIVE thread_streams AS (
        SELECT s.id FROM streams s
        WHERE s.workspace_id = ${workspaceId} AND s.type = 'thread' AND s.parent_stream_id = ${streamId}
        UNION
        SELECT s.id FROM streams s
        JOIN thread_streams t ON s.parent_stream_id = t.id
        WHERE s.workspace_id = ${workspaceId} AND s.type = 'thread'
      ),
      member_conversations AS (
        SELECT c.id, c.stream_id, c.topic_summary, c.topic_summary_revision, c.status,
          c.created_at, c.last_activity_at, c.message_ids
        FROM conversations c
        WHERE c.workspace_id = ${workspaceId}
          AND c.stream_id = ANY(ARRAY(SELECT ${streamId}::text UNION ALL SELECT id FROM thread_streams))
      ),
      day_buckets AS (
        SELECT mc.id AS conversation_id,
          to_char((m.created_at AT TIME ZONE ${timezone})::date, 'YYYY-MM-DD') AS day,
          count(*)::int AS count,
          (array_agg(m.id ORDER BY m.deleted_at IS NOT NULL, m.created_at, m.id))[1] AS first_message_id
        FROM member_conversations mc
        CROSS JOIN LATERAL unnest(mc.message_ids) AS member(message_id)
        JOIN messages m ON m.workspace_id = ${workspaceId} AND m.id = member.message_id
          AND m.stream_id = mc.stream_id
        GROUP BY mc.id, day
      )
      SELECT mc.id, mc.stream_id, mc.topic_summary, mc.topic_summary_revision, mc.status,
        mc.created_at, mc.last_activity_at, d.day, d.count, d.first_message_id
      FROM member_conversations mc
      JOIN day_buckets d ON d.conversation_id = mc.id
      ORDER BY mc.created_at, mc.id, d.day
    `)

    const conversations: ConversationMapConversation[] = []
    const days: ConversationMapDay[] = []
    const positionById = new Map<string, number>()
    for (const row of result.rows) {
      let position = positionById.get(row.id)
      if (position === undefined) {
        position = conversations.length
        positionById.set(row.id, position)
        conversations.push({
          id: row.id,
          streamId: row.stream_id,
          topicSummary: row.topic_summary,
          topicSummaryRevision: row.topic_summary_revision,
          status: row.status as ConversationStatus,
          createdAt: row.created_at.toISOString(),
          lastActivityAt: row.last_activity_at.toISOString(),
          messageCount: 0,
        })
      }
      conversations[position]!.messageCount += row.count
      days.push({ day: row.day, conversationId: row.id, count: row.count, firstMessageId: row.first_message_id })
    }
    days.sort(
      (a, b) => a.day.localeCompare(b.day) || positionById.get(a.conversationId)! - positionById.get(b.conversationId)!
    )
    return { conversations, days }
  },

  async findLatestActiveByStream(
    db: Querier,
    workspaceId: string,
    streamId: string,
    activeSince: Date
  ): Promise<Conversation | null> {
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND status = ${ConversationStatuses.ACTIVE}
        AND cardinality(message_ids) > 0
        AND last_activity_at >= ${activeSince}
      ORDER BY last_activity_at DESC
      LIMIT 1
    `)
    if (!result.rows[0]) return null
    return mapRowToConversation(result.rows[0])
  },

  async findActiveByStream(db: Querier, workspaceId: string, streamId: string, limit = 50): Promise<Conversation[]> {
    return this.findByStream(db, workspaceId, streamId, { status: "active", limit })
  },

  async findByMessageId(db: Querier, workspaceId: string, messageId: string): Promise<Conversation[]> {
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND (message_ids @> ARRAY[${messageId}]::text[] OR secondary_message_ids @> ARRAY[${messageId}]::text[])
      ORDER BY last_activity_at DESC
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findByMessageIds(db: Querier, workspaceId: string, messageIds: string[]): Promise<Conversation[]> {
    if (messageIds.length === 0) return []
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND (message_ids && ${messageIds}::text[] OR secondary_message_ids && ${messageIds}::text[])
      ORDER BY last_activity_at DESC
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findPrimaryByMessageId(db: Querier, workspaceId: string, messageId: string): Promise<Conversation | null> {
    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND message_ids @> ARRAY[${messageId}]::text[]
      LIMIT 1
    `)
    if (!result.rows[0]) return null
    return mapRowToConversation(result.rows[0])
  },

  async findPrimariesByMessageIds(
    db: Querier,
    workspaceId: string,
    messageIds: string[]
  ): Promise<Map<string, Conversation>> {
    if (messageIds.length === 0) return new Map()
    const result = await db.query<ConversationRow & { matched_message_id: string }>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}, m.message_id AS matched_message_id
      FROM conversations c
      CROSS JOIN LATERAL unnest(c.message_ids) AS m(message_id)
      WHERE c.workspace_id = ${workspaceId}
        AND m.message_id = ANY(${messageIds}::text[])
    `)
    const byMessageId = new Map<string, Conversation>()
    for (const row of result.rows) {
      byMessageId.set(row.matched_message_id, mapRowToConversation(row))
    }
    return byMessageId
  },

  async findByWorkspace(
    db: Querier,
    workspaceId: string,
    options?: { status?: ConversationStatus; limit?: number }
  ): Promise<Conversation[]> {
    const limit = options?.limit ?? 50

    if (options?.status) {
      const result = await db.query<ConversationRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
        WHERE workspace_id = ${workspaceId} AND status = ${options.status}
        ORDER BY last_activity_at DESC
        LIMIT ${limit}
      `)
      return result.rows.map(mapRowToConversation)
    }

    const result = await db.query<ConversationRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
      WHERE workspace_id = ${workspaceId}
      ORDER BY last_activity_at DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findPageInStreams(
    db: Querier,
    workspaceId: string,
    streamIds: string[],
    options: { limit: number; after?: { lastActivityAt: Date; id: string } }
  ): Promise<Conversation[]> {
    if (streamIds.length === 0) return []
    const after = options.after
      ? composeSql`AND (date_trunc('milliseconds', last_activity_at), id) < (${options.after.lastActivityAt}::timestamptz, ${options.after.id})`
      : composeSql``
    const result = await db.query<ConversationRow>(composeSql`
      SELECT ${sql`${sql.raw(SELECT_FIELDS)}`} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds}::text[])
        AND EXISTS (
          SELECT 1 FROM messages m
          WHERE m.id = ANY(conversations.message_ids) AND m.workspace_id = conversations.workspace_id
            AND m.deleted_at IS NULL
        )
        ${after}
      ORDER BY date_trunc('milliseconds', last_activity_at) DESC, id DESC
      LIMIT ${options.limit}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async insert(db: Querier, params: InsertConversationParams): Promise<Conversation> {
    const result = await db.query<ConversationRow>(sql`
      INSERT INTO conversations (
        id, stream_id, workspace_id,
        topic_summary, topic_summary_source, topic_summary_revision, topic_summary_updated_by_user_id,
        topic_summary_shared_root_stream_id, summary, summary_shared_root_stream_id,
        completeness_score, confidence, status, parent_conversation_id, last_activity_at
      )
      VALUES (
        ${params.id},
        ${params.streamId},
        ${params.workspaceId},
        ${params.topicSummary ?? null},
        ${params.topicSummary === undefined ? null : (params.topicSummarySource ?? TitleSources.EXPLICIT)},
        ${params.topicSummary === undefined ? 0 : 1},
        ${params.topicSummaryUpdatedByUserId ?? null},
        ${params.topicSummary === undefined ? null : (params.sharedRootStreamId ?? null)},
        ${params.summary ?? null},
        ${params.summary === undefined ? null : (params.sharedRootStreamId ?? null)},
        ${params.completenessScore ?? 1},
        ${params.confidence ?? 0.5},
        ${params.status ?? "active"},
        ${params.parentConversationId ?? null},
        COALESCE(${params.lastActivityAt ?? null}::timestamptz, NOW())
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToConversation(result.rows[0])
  },

  async update(
    db: Querier,
    workspaceId: string,
    id: string,
    params: UpdateConversationParams
  ): Promise<Conversation | null> {
    const updates: string[] = []
    const values: unknown[] = []
    let paramIndex = 1

    if (params.summary !== undefined) {
      updates.push(`summary = $${paramIndex++}`)
      values.push(params.summary)
      updates.push(`summary_shared_root_stream_id = $${paramIndex++}`)
      values.push(params.sharedRootStreamId ?? null)
    }
    if (params.completenessScore !== undefined) {
      updates.push(`completeness_score = $${paramIndex++}`)
      values.push(params.completenessScore)
    }
    if (params.confidence !== undefined) {
      updates.push(`confidence = $${paramIndex++}`)
      values.push(params.confidence)
    }
    if (params.status !== undefined) {
      updates.push(`status = $${paramIndex++}`)
      values.push(params.status)
    }
    if (params.statusLockedByUser !== undefined) {
      updates.push(`status_locked_by_user = $${paramIndex++}`)
      values.push(params.statusLockedByUser)
    }
    if (params.lastActivityAt !== undefined) {
      updates.push(`last_activity_at = $${paramIndex++}`)
      values.push(params.lastActivityAt)
    }

    if (updates.length === 0) {
      const result = await db.query<ConversationRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM conversations
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `)
      if (!result.rows[0]) return null
      return mapRowToConversation(result.rows[0])
    }

    updates.push(`updated_at = NOW()`)
    values.push(id, workspaceId)
    const idParamIndex = paramIndex++
    const workspaceParamIndex = paramIndex

    const query = `
      UPDATE conversations
      SET ${updates.join(", ")}
      WHERE id = $${idParamIndex} AND workspace_id = $${workspaceParamIndex}
      RETURNING ${SELECT_FIELDS}
    `

    const result = await db.query<ConversationRow>(query, values)
    if (!result.rows[0]) return null
    return mapRowToConversation(result.rows[0])
  },

  async findEmbeddingSourceHashes(
    db: Querier,
    workspaceId: string,
    ids: string[]
  ): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; embedding_source_hash: string | null }>(sql`
      SELECT id, embedding_source_hash FROM conversations
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
    `)
    return new Map(result.rows.map((row) => [row.id, row.embedding_source_hash]))
  },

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
      UPDATE conversations c
      SET embedding = v.embedding::vector, embedding_source_hash = v.source_hash
      FROM UNNEST(${ids}::text[], ${embeddingLiterals}::text[], ${hashes}::text[], ${expected}::text[])
        AS v(id, embedding, source_hash, expected_hash)
      WHERE c.id = v.id
        AND c.workspace_id = ${workspaceId}
        AND c.embedding_source_hash IS NOT DISTINCT FROM v.expected_hash
        AND c.embedding_source_hash IS DISTINCT FROM v.source_hash
    `)
    return result.rowCount ?? 0
  },

  async updateTopicSummary(
    db: Querier,
    params: {
      workspaceId: string
      conversationId: string
      topicSummary: string
      source: TitleSource
      sharedRootStreamId: string | null | undefined
      updatedByUserId?: string | null
      expectedRevision?: number
      expectedSource?: TitleSource | null
    }
  ): Promise<Conversation | null> {
    const result = await db.query<ConversationRow>(sql`
      UPDATE conversations SET
        topic_summary = ${params.topicSummary},
        topic_summary_source = ${params.source},
        topic_summary_revision = topic_summary_revision + 1,
        topic_summary_updated_by_user_id = ${params.updatedByUserId ?? null},
        topic_summary_shared_root_stream_id = CASE
          WHEN ${params.sharedRootStreamId === undefined} THEN topic_summary_shared_root_stream_id
          ELSE ${params.sharedRootStreamId ?? null}::text
        END,
        updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId} AND id = ${params.conversationId}
        AND (${params.expectedRevision === undefined} OR topic_summary_revision = ${params.expectedRevision ?? 0})
        AND (${params.expectedSource === undefined} OR COALESCE(topic_summary_source, CASE WHEN topic_summary IS NOT NULL THEN ${TitleSources.LEGACY} END) IS NOT DISTINCT FROM ${params.expectedSource ?? null})
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRowToConversation(result.rows[0]) : null
  },

  async applyExtractionUpdate(
    db: Querier,
    workspaceId: string,
    id: string,
    params: {
      completenessScore?: number
      status?: ConversationStatus
      summary?: string
      sharedRootStreamId: string | null
    }
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations SET
        completeness_score = COALESCE(${params.completenessScore ?? null}, completeness_score),
        status = CASE WHEN status_locked_by_user THEN status ELSE COALESCE(${params.status ?? null}, status) END,
        summary = COALESCE(${params.summary ?? null}, summary),
        summary_shared_root_stream_id = CASE
          WHEN ${params.summary ?? null}::text IS NULL THEN summary_shared_root_stream_id
          ELSE ${params.sharedRootStreamId}::text
        END,
        updated_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },

  async addPrimaryMessage(
    db: Querier,
    workspaceId: string,
    conversationId: string,
    messageId: string,
    authorId: string | null
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET message_ids =
            CASE WHEN message_ids @> ARRAY[${messageId}]::text[]
                 THEN message_ids
                 ELSE array_append(message_ids, ${messageId}) END,
          participant_ids =
            CASE WHEN ${authorId}::text IS NULL OR participant_ids @> ARRAY[${authorId}]::text[]
                 THEN participant_ids
                 ELSE array_append(participant_ids, ${authorId}) END,
          secondary_message_ids = array_remove(secondary_message_ids, ${messageId}),
          updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
    `)
  },

  async addSecondaryMessage(
    db: Querier,
    workspaceId: string,
    conversationId: string,
    messageId: string
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET secondary_message_ids =
            CASE WHEN message_ids @> ARRAY[${messageId}]::text[]
                  OR secondary_message_ids @> ARRAY[${messageId}]::text[]
                 THEN secondary_message_ids
                 ELSE array_append(secondary_message_ids, ${messageId}) END,
          updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
    `)
  },

  async removePrimaryMessage(
    db: Querier,
    workspaceId: string,
    conversationId: string,
    messageId: string
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET message_ids = array_remove(message_ids, ${messageId}),
          updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
    `)
  },

  async removePrimaryMessages(
    db: Querier,
    workspaceId: string,
    conversationId: string,
    messageIds: string[],
    participantIds: string[]
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET message_ids = ARRAY(
            SELECT e FROM unnest(message_ids) WITH ORDINALITY AS t(e, ord)
            WHERE e <> ALL(${messageIds}::text[])
            ORDER BY ord
          ),
          participant_ids = ${participantIds}::text[],
          updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
    `)
  },

  async addPrimaryMessages(
    db: Querier,
    workspaceId: string,
    conversationId: string,
    messageIds: string[],
    participantIds: string[]
  ): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET message_ids = ARRAY(
            SELECT e FROM (
              SELECT e, MIN(ord) AS ord
              FROM unnest(message_ids || ${messageIds}::text[]) WITH ORDINALITY AS t(e, ord)
              GROUP BY e
            ) deduped
            ORDER BY ord
          ),
          participant_ids = ${participantIds}::text[],
          secondary_message_ids = ARRAY(
            SELECT e FROM unnest(secondary_message_ids) WITH ORDINALITY AS t(e, ord)
            WHERE e <> ALL(${messageIds}::text[])
            ORDER BY ord
          ),
          updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
    `)
  },

  async resolveIfEmpty(db: Querier, workspaceId: string, conversationId: string): Promise<void> {
    await db.query(sql`
      UPDATE conversations
      SET status = ${ConversationStatuses.RESOLVED}, updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
        AND cardinality(message_ids) = 0
    `)
  },

  async reactivateIfInactive(db: Querier, workspaceId: string, conversationId: string): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE conversations
      SET status = ${ConversationStatuses.ACTIVE}, updated_at = NOW()
      WHERE id = ${conversationId} AND workspace_id = ${workspaceId}
        AND status IN (${ConversationStatuses.RESOLVED}, ${ConversationStatuses.STALLED})
        AND NOT status_locked_by_user
      RETURNING id
    `)
    return (result.rowCount ?? 0) > 0
  },

  async sweepStale(
    db: Querier,
    params: { stalledAfterSeconds: number; resolvedAfterSeconds: number; limit: number }
  ): Promise<Conversation[]> {
    const result = await db.query<ConversationRow>(sql`
      -- threa:cross-workspace conversations -- the staleness sweep covers every workspace
      WITH candidates AS (
        SELECT id, workspace_id,
          CASE
            WHEN last_activity_at < NOW() - make_interval(secs => ${params.resolvedAfterSeconds})
              THEN ${ConversationStatuses.RESOLVED}
            ELSE ${ConversationStatuses.STALLED}
          END AS next_status
        FROM conversations
        WHERE origin_workspace_id IS NULL
          AND updated_at < NOW() - make_interval(secs => ${params.stalledAfterSeconds})
          AND ((
            status = ${ConversationStatuses.ACTIVE}
              AND last_activity_at < NOW() - make_interval(secs => ${params.stalledAfterSeconds})
          ) OR (
            status = ${ConversationStatuses.STALLED}
              AND last_activity_at < NOW() - make_interval(secs => ${params.resolvedAfterSeconds})
          ))
        ORDER BY last_activity_at
        LIMIT ${params.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE conversations c
      SET status = candidates.next_status, updated_at = NOW()
      FROM candidates
      WHERE c.id = candidates.id AND c.workspace_id = candidates.workspace_id
      RETURNING ${sql.raw(
        SELECT_FIELDS.split(",")
          .map((f) => `c.${f.trim()}`)
          .join(", ")
      )}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async bumpActivityForIds(db: Querier, workspaceId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await db.query(sql`
      UPDATE conversations
      SET last_activity_at = NOW(), updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
    `)
  },

  async advanceActivityToPlacedMessages(
    db: Querier,
    workspaceId: string,
    placements: Array<{ conversationId: string; messageId: string }>
  ): Promise<void> {
    if (placements.length === 0) return
    await db.query(sql`
      UPDATE conversations c
      SET last_activity_at = placed.newest, updated_at = NOW()
      FROM (
        SELECT p.conversation_id, MAX(m.created_at) AS newest
        FROM unnest(
          ${placements.map((p) => p.conversationId)}::text[],
          ${placements.map((p) => p.messageId)}::text[]
        ) AS p(conversation_id, message_id)
        JOIN messages m ON m.workspace_id = ${workspaceId} AND m.id = p.message_id
        GROUP BY p.conversation_id
      ) placed
      WHERE c.workspace_id = ${workspaceId}
        AND c.id = placed.conversation_id
        AND placed.newest > c.last_activity_at
    `)
  },

  async listSharedVersions(
    db: Querier,
    workspaceId: string,
    streamIds: string[]
  ): Promise<Array<{ id: string; version: number }>> {
    const result = await db.query<{ id: string; version: number }>(sql`
      SELECT id, version FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
        AND origin_workspace_id IS NULL
      ORDER BY id
    `)
    return result.rows
  },

  async findShared(
    db: Querier,
    workspaceId: string,
    streamIds: string[],
    ids: string[]
  ): Promise<SharedConversation[]> {
    const result = await db.query<
      ConversationRow & {
        version: number
        topic_summary_shared_root_stream_id: string | null
        summary_shared_root_stream_id: string | null
      }
    >(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}, version, topic_summary_shared_root_stream_id, summary_shared_root_stream_id
      FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
        AND origin_workspace_id IS NULL
        AND id = ANY(${ids})
      ORDER BY id
    `)
    return result.rows.map((row) => ({
      conversation: mapRowToConversation(row),
      version: row.version,
      topicSummarySharedRootStreamId: row.topic_summary_shared_root_stream_id,
      summarySharedRootStreamId: row.summary_shared_root_stream_id,
    }))
  },

  async listCopyVersions(
    db: Querier,
    workspaceId: string,
    originWorkspaceId: string,
    sharedRootStreamId: string
  ): Promise<Array<{ id: string; version: number }>> {
    const result = await db.query<{ id: string; version: number }>(sql`
      SELECT c.id, c.version FROM conversations c
      JOIN streams s ON s.workspace_id = c.workspace_id AND s.id = c.stream_id
      WHERE c.workspace_id = ${workspaceId}
        AND c.origin_workspace_id = ${originWorkspaceId}
        AND ((s.id = ${sharedRootStreamId} AND s.root_stream_id IS NULL) OR s.root_stream_id = ${sharedRootStreamId})
      ORDER BY c.id
    `)
    return result.rows
  },

  async upsertCopies(
    db: Querier,
    workspaceId: string,
    originWorkspaceId: string,
    copies: BridgeConversation[]
  ): Promise<{ inserted: Conversation[]; updated: Conversation[] }> {
    if (copies.length === 0) return { inserted: [], updated: [] }
    const rows = copies.map((copy) => ({
      id: copy.id,
      stream_id: copy.streamId,
      message_ids: copy.messageIds,
      participant_ids: copy.participantIds,
      secondary_message_ids: copy.secondaryMessageIds,
      topic_summary: copy.topicSummary,
      topic_summary_source: copy.topicSummarySource,
      topic_summary_revision: copy.topicSummaryRevision,
      summary: copy.summary,
      completeness_score: copy.completenessScore,
      confidence: copy.confidence,
      status: copy.status,
      version: copy.version,
      last_activity_at: copy.lastActivityAt,
      created_at: copy.createdAt,
    }))
    const result = await db.query<ConversationRow & { inserted: boolean }>(sql`
      INSERT INTO conversations (
        id, workspace_id, stream_id, message_ids, participant_ids, secondary_message_ids,
        topic_summary, topic_summary_source, topic_summary_revision, summary,
        completeness_score, confidence, status, version, origin_workspace_id, last_activity_at, created_at
      )
      SELECT
        x.id, ${workspaceId}, x.stream_id,
        ARRAY(SELECT jsonb_array_elements_text(x.message_ids)),
        ARRAY(SELECT jsonb_array_elements_text(x.participant_ids)),
        ARRAY(SELECT jsonb_array_elements_text(x.secondary_message_ids)),
        x.topic_summary, x.topic_summary_source, x.topic_summary_revision, x.summary,
        x.completeness_score, x.confidence, x.status, x.version, ${originWorkspaceId}, x.last_activity_at, x.created_at
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
        id text, stream_id text, message_ids jsonb, participant_ids jsonb, secondary_message_ids jsonb,
        topic_summary text, topic_summary_source text, topic_summary_revision int, summary text,
        completeness_score int, confidence real, status text, version int,
        last_activity_at timestamptz, created_at timestamptz
      )
      ON CONFLICT (workspace_id, id) DO UPDATE SET
        stream_id = EXCLUDED.stream_id,
        message_ids = EXCLUDED.message_ids,
        participant_ids = EXCLUDED.participant_ids,
        secondary_message_ids = EXCLUDED.secondary_message_ids,
        topic_summary = EXCLUDED.topic_summary,
        topic_summary_source = EXCLUDED.topic_summary_source,
        topic_summary_revision = EXCLUDED.topic_summary_revision,
        summary = EXCLUDED.summary,
        completeness_score = EXCLUDED.completeness_score,
        confidence = EXCLUDED.confidence,
        status = EXCLUDED.status,
        version = EXCLUDED.version,
        last_activity_at = EXCLUDED.last_activity_at,
        updated_at = NOW()
      WHERE conversations.origin_workspace_id = EXCLUDED.origin_workspace_id
        AND conversations.version < EXCLUDED.version
      RETURNING ${sql.raw(SELECT_FIELDS)}, (xmax = 0) AS inserted
    `)
    return {
      inserted: result.rows.filter((row) => row.inserted).map(mapRowToConversation),
      updated: result.rows.filter((row) => !row.inserted).map(mapRowToConversation),
    }
  },
}

export function distinctAuthors(ids: string[], messages: Map<string, { authorId: string | null }>): string[] {
  const seen = new Set<string>()
  const authors: string[] = []
  for (const id of ids) {
    const authorId = messages.get(id)?.authorId
    if (authorId && !seen.has(authorId)) {
      seen.add(authorId)
      authors.push(authorId)
    }
  }
  return authors
}
