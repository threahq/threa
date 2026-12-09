import type { QueryConfig } from "pg"
import { advisoryXactLock, composeSql, sql, type Querier } from "@threahq/backend-common"
import type { MemoryQueryHost } from "../host"
import { memoAudienceVisibleSql, type MemoAudience } from "./audience"
import { detectSearchConfig } from "@threahq/backend-common/text-search-config"
import type { MemoType, KnowledgeType, MemoStatus, AuthoredByKind, MemoScope, MemoEmbedSummary } from "@threahq/types"
import {
  MEMO_KNOWLEDGE_TYPE_BOOST,
  MEMO_STREAM_TYPE_BOOST,
  MEMO_AUTHORED_BY_KIND_BOOST,
  MEMO_BOOST_DEFAULT,
} from "./config"

export function memoSearchText(memo: { title: string; abstract: string; keyPoints?: string[] | null }): string {
  return `${memo.title} ${memo.abstract} ${(memo.keyPoints ?? []).join(" ")}`
}

function rawSql(text: string): QueryConfig {
  return sql`${sql.raw(text)}`
}

function capturedWhileSharedSql(sharedRootStreamId: string | undefined, alias: string): QueryConfig {
  return sharedRootStreamId
    ? composeSql`AND ${rawSql(alias)}.shared_root_stream_id = ${sharedRootStreamId}`
    : rawSql("")
}

function ownerEligibleSql(ownerUserId: string | null | undefined): QueryConfig {
  return ownerUserId ? composeSql`AND (m.owner_user_id IS NULL OR m.owner_user_id = ${ownerUserId})` : rawSql("")
}

function sharedFromChannelSql(workspaceId: string, sharedRootStreamId: string, streamIds: string[]): QueryConfig {
  return composeSql`
    FROM memos m
    JOIN conversations c ON c.id = m.source_conversation_id AND c.workspace_id = m.workspace_id
    WHERE m.workspace_id = ${workspaceId}
      AND m.shared_root_stream_id = ${sharedRootStreamId}
      AND m.status = 'active'
      AND m.scope = 'workspace'
      AND c.stream_id = ANY(${streamIds})
  `
}

function inStreamTreeSql(workspaceId: string, streamId: string, column: string): QueryConfig {
  return composeSql`${rawSql(column)} IN (
    SELECT s.id FROM streams s
    WHERE s.workspace_id = ${workspaceId} AND (s.id = ${streamId} OR s.root_stream_id = ${streamId})
  )`
}

const MEMO_TSVECTOR = rawSql(
  "to_tsvector(text_search_config(m.search_config), m.title || ' ' || m.abstract || ' ' || array_to_string(m.key_points, ' '))"
)
const MEMO_ROW_CONFIG = rawSql("text_search_config(m.search_config)")

function buildBoostExpression(apply: boolean): QueryConfig {
  if (!apply) return rawSql("1.0")

  const caseFor = (column: string, map: Record<string, number>): string => {
    const arms = Object.entries(map)
      .map(([key, factor]) => `WHEN '${key.replace(/'/g, "''")}' THEN ${Number(factor)}`)
      .join(" ")
    return `CASE ${column} ${arms} ELSE ${Number(MEMO_BOOST_DEFAULT)} END`
  }

  const knowledge = caseFor("m.knowledge_type", MEMO_KNOWLEDGE_TYPE_BOOST)
  const stream = caseFor("COALESCE(msg_stream.type, conv_stream.type)", MEMO_STREAM_TYPE_BOOST)
  const authorship = caseFor("m.authored_by_kind", MEMO_AUTHORED_BY_KIND_BOOST)
  return rawSql(`(${knowledge}) * (${stream}) * (${authorship})`)
}

interface MemoRow {
  id: string
  workspace_id: string
  memo_type: string
  source_message_id: string | null
  source_conversation_id: string | null
  title: string
  abstract: string
  key_points: string[]
  source_message_ids: string[]
  participant_ids: string[]
  knowledge_type: string
  tags: string[]
  parent_memo_id: string | null
  status: string
  version: number
  card_version: number
  revision_reason: string | null
  authored_by_kind: string
  source_session_id: string | null
  source_stream_ids: string[] | null
  requires_browse: boolean
  scope: string
  scope_user_id: string | null
  origin_workspace_id: string | null
  shared_root_stream_id: string | null
  owner_user_id: string | null
  due_at: Date | null
  created_at: Date
  updated_at: Date
  archived_at: Date | null
  earliest_source_at: Date | null
  latest_source_at: Date | null
}

export interface Memo {
  id: string
  workspaceId: string
  memoType: MemoType
  sourceMessageId: string | null
  sourceConversationId: string | null
  title: string
  abstract: string
  keyPoints: string[]
  sourceMessageIds: string[]
  participantIds: string[]
  knowledgeType: KnowledgeType
  tags: string[]
  parentMemoId: string | null
  status: MemoStatus
  version: number
  cardVersion: number
  revisionReason: string | null
  authoredByKind: AuthoredByKind
  sourceSessionId: string | null
  sourceStreamIds: string[] | null
  requiresBrowse: boolean
  scope: MemoScope
  scopeUserId: string | null
  originWorkspaceId: string | null
  sharedRootStreamId: string | null
  ownerUserId: string | null
  dueAt: Date | null
  createdAt: Date
  updatedAt: Date
  archivedAt: Date | null
  earliestSourceAt: Date | null
  latestSourceAt: Date | null
}

export interface InsertMemoParams {
  id: string
  workspaceId: string
  memoType: MemoType
  sourceMessageId?: string
  sourceConversationId?: string
  title: string
  abstract: string
  keyPoints?: string[]
  sourceMessageIds: string[]
  participantIds: string[]
  knowledgeType: KnowledgeType
  tags?: string[]
  parentMemoId?: string
  status?: MemoStatus
  version?: number
  authoredByKind?: AuthoredByKind
  sourceSessionId?: string
  sourceStreamIds?: string[]
  requiresBrowse?: boolean
  scope?: MemoScope
  scopeUserId?: string | null
  sharedRootStreamId?: string
  ownerUserId?: string | null
  dueAt?: Date | null
}

export interface MemoCopy {
  id: string
  conversationId: string
  title: string
  abstract: string
  keyPoints: string[]
  sourceMessageIds: string[]
  participantIds: string[]
  knowledgeType: KnowledgeType
  tags: string[]
  version: number
  cardVersion: number
  embedding: number[]
  createdAt: string
  earliestSourceAt: string | null
  latestSourceAt: string | null
}

export interface UpdateMemoParams {
  title?: string
  abstract?: string
  keyPoints?: string[]
  searchConfig?: string
  participantIds?: string[]
  knowledgeType?: KnowledgeType
  tags?: string[]
  parentMemoId?: string
  status?: MemoStatus
  version?: number
  revisionReason?: string
}

export interface MemoSearchResult {
  memo: Memo
  distance: number
  sourceStream: {
    id: string
    type: string
    name: string | null
  } | null
  rootStream: {
    id: string
    type: string
    name: string | null
  } | null
}

export interface MemoSearchFilters {
  streamIds?: string[]
  memoTypes?: MemoType[]
  knowledgeTypes?: KnowledgeType[]
  tags?: string[]
  before?: Date
  after?: Date
  statuses?: MemoStatus[]
  viewerUserId?: string
  scope?: MemoScope
  audiences?: readonly MemoAudience[]
  ownerUserId?: string
}

function scopeConditions(filters: MemoSearchFilters | undefined) {
  const hasScopeFilter = filters?.scope !== undefined
  const hasViewer = filters?.viewerUserId !== undefined
  return {
    hasScopeFilter,
    scope: filters?.scope ?? "workspace",
    hasViewer,
    viewerUserId: filters?.viewerUserId ?? "",
    hasOwnerFilter: filters?.ownerUserId !== undefined,
    ownerUserId: filters?.ownerUserId ?? "",
  }
}

const DEFAULT_SEARCH_STATUSES: MemoStatus[] = ["active"]

const MAX_SUPERSESSION_HOPS = 32

export interface FullTextSearchParams {
  workspaceId: string
  query: string
  filters?: MemoSearchFilters
  limit?: number
}

export interface HybridSearchParams {
  workspaceId: string
  query: string
  embedding: number[]
  filters?: MemoSearchFilters
  limit?: number
  keywordWeight?: number
  semanticWeight?: number
  k?: number
  semanticDistanceThreshold?: number | null
  applyStructuralBoost?: boolean
}

function mapRowToMemo(row: MemoRow): Memo {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    memoType: row.memo_type as MemoType,
    sourceMessageId: row.source_message_id,
    sourceConversationId: row.source_conversation_id,
    title: row.title,
    abstract: row.abstract,
    keyPoints: row.key_points,
    sourceMessageIds: row.source_message_ids,
    participantIds: row.participant_ids,
    knowledgeType: row.knowledge_type as KnowledgeType,
    tags: row.tags,
    parentMemoId: row.parent_memo_id,
    status: row.status as MemoStatus,
    version: row.version,
    cardVersion: row.card_version,
    revisionReason: row.revision_reason,
    authoredByKind: row.authored_by_kind as AuthoredByKind,
    sourceSessionId: row.source_session_id,
    sourceStreamIds: row.source_stream_ids,
    requiresBrowse: row.requires_browse,
    scope: row.scope as MemoScope,
    scopeUserId: row.scope_user_id,
    originWorkspaceId: row.origin_workspace_id,
    sharedRootStreamId: row.shared_root_stream_id,
    ownerUserId: row.owner_user_id,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    earliestSourceAt: row.earliest_source_at,
    latestSourceAt: row.latest_source_at,
  }
}

const SELECT_FIELDS = `
  id, workspace_id, memo_type, source_message_id, source_conversation_id,
  title, abstract, key_points, source_message_ids, participant_ids,
  knowledge_type, tags, parent_memo_id, status, version, card_version, revision_reason,
  authored_by_kind, source_session_id, source_stream_ids, requires_browse, scope, scope_user_id,
  origin_workspace_id, shared_root_stream_id, owner_user_id, due_at, created_at, updated_at, archived_at,
  earliest_source_at, latest_source_at
`

const SELECT_FIELDS_PREFIXED = `
  m.id, m.workspace_id, m.memo_type, m.source_message_id, m.source_conversation_id,
  m.title, m.abstract, m.key_points, m.source_message_ids, m.participant_ids,
  m.knowledge_type, m.tags, m.parent_memo_id, m.status, m.version, m.card_version, m.revision_reason,
  m.authored_by_kind, m.source_session_id, m.source_stream_ids, m.requires_browse, m.scope, m.scope_user_id,
  m.origin_workspace_id, m.shared_root_stream_id, m.owner_user_id, m.due_at, m.created_at, m.updated_at, m.archived_at,
  m.earliest_source_at, m.latest_source_at
`
const SELECT_FIELDS_SQL = rawSql(SELECT_FIELDS)
const SELECT_FIELDS_PREFIXED_SQL = rawSql(SELECT_FIELDS_PREFIXED)

interface MemoSearchRow extends MemoRow {
  stream_id: string | null
  stream_type: string | null
  stream_name: string | null
  root_stream_id: string | null
  root_stream_type: string | null
  root_stream_name: string | null
}

function mapMemoSearchResult(row: MemoSearchRow, distance: number): MemoSearchResult {
  return {
    memo: mapRowToMemo(row),
    distance,
    sourceStream: row.stream_id
      ? {
          id: row.stream_id,
          type: row.stream_type!,
          name: row.stream_name,
        }
      : null,
    rootStream: row.root_stream_id
      ? {
          id: row.root_stream_id,
          type: row.root_stream_type!,
          name: row.root_stream_name,
        }
      : null,
  }
}

export const MemoRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<Memo | null> {
    const result = await db.query<MemoRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM memos WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async findByIdForUpdate(db: Querier, workspaceId: string, id: string): Promise<Memo | null> {
    const result = await db.query<MemoRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM memos
      WHERE id = ${id} AND workspace_id = ${workspaceId}
      FOR UPDATE
    `)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async findByIdsInWorkspace(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, Memo>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<MemoRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM memos
      WHERE id = ANY(${ids}) AND workspace_id = ${workspaceId}
    `)
    return new Map(result.rows.map((row) => [row.id, mapRowToMemo(row)]))
  },

  async filterVisibleIds(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    ids: readonly string[],
    audiences: readonly MemoAudience[]
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const result = await db.query<{ id: string }>(composeSql`
      SELECT m.id FROM memos m
      WHERE m.workspace_id = ${workspaceId}
        AND m.id = ANY(${ids as string[]}::text[])
        AND ${memoAudienceVisibleSql(host, workspaceId, audiences, "m")}
    `)
    return new Set(result.rows.map((row) => row.id))
  },

  async findEmbedSummaries(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    memoIds: string[],
    citingRootStreamId: string
  ): Promise<Map<string, MemoEmbedSummary>> {
    const summaries = await this.findEmbedSummariesByRoot(
      db,
      host,
      workspaceId,
      memoIds.map((memoId) => ({ memoId, citingRootStreamId }))
    )
    return summaries.get(citingRootStreamId) ?? new Map()
  },

  async findEmbedSummariesByRoot(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    pairs: readonly { memoId: string; citingRootStreamId: string }[]
  ): Promise<Map<string, Map<string, MemoEmbedSummary>>> {
    if (pairs.length === 0) return new Map()
    const citingRoot = rawSql("requested.citing_root_stream_id")
    const result = await db.query<{
      citing_root_stream_id: string
      id: string
      title: string
      knowledge_type: string
      memo_type: string
      tags: string[]
      updated_at: Date
      card_version: number
    }>(composeSql`
      SELECT DISTINCT requested.citing_root_stream_id,
        m.id, m.title, m.knowledge_type, m.memo_type, m.tags, m.updated_at, m.card_version
      FROM unnest(
        ${pairs.map((pair) => pair.memoId)}::text[],
        ${pairs.map((pair) => pair.citingRootStreamId)}::text[]
      ) AS requested(memo_id, citing_root_stream_id)
      JOIN memos m ON m.id = requested.memo_id
      LEFT JOIN messages src_msg ON src_msg.id = m.source_message_id AND src_msg.workspace_id = m.workspace_id
      LEFT JOIN conversations src_conv ON src_conv.id = m.source_conversation_id
        AND src_conv.workspace_id = m.workspace_id
      LEFT JOIN messages first_msg ON first_msg.id = m.source_message_ids[1] AND first_msg.workspace_id = m.workspace_id
      LEFT JOIN streams s ON s.id = COALESCE(src_msg.stream_id, src_conv.stream_id, first_msg.stream_id)
        AND s.workspace_id = ${workspaceId}
      LEFT JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id)
        AND root.workspace_id = ${workspaceId}
      WHERE m.workspace_id = ${workspaceId}
        AND m.scope <> 'user'
        AND root.id IS NOT NULL
        AND (root.id = requested.citing_root_stream_id
          OR ${host.access.roomReadableWithoutMembershipSql(workspaceId, citingRoot, "root")})
        AND ${memoAudienceVisibleSql(host, workspaceId, [{ kind: "room", roomStreamId: citingRoot }], "m")}
    `)
    const summariesByRoot = new Map<string, Map<string, MemoEmbedSummary>>()
    for (const row of result.rows) {
      const summaries = summariesByRoot.get(row.citing_root_stream_id) ?? new Map<string, MemoEmbedSummary>()
      summaries.set(row.id, {
        memoId: row.id,
        title: row.title,
        knowledgeType: row.knowledge_type as KnowledgeType,
        memoType: row.memo_type as MemoType,
        tags: row.tags,
        updatedAt: row.updated_at.toISOString(),
        version: row.card_version,
      })
      summariesByRoot.set(row.citing_root_stream_id, summaries)
    }
    return summariesByRoot
  },

  async findCitingStreamIds(
    db: Querier,
    workspaceId: string,
    memoIds: string[]
  ): Promise<Array<{ memoId: string; streamId: string }>> {
    if (memoIds.length === 0) return []
    const result = await db.query<{ memo_id: string; stream_id: string }>(sql`
      SELECT DISTINCT ids.memo_id, m.stream_id
      FROM unnest(${memoIds}::text[]) AS ids(memo_id)
      JOIN messages m
        ON m.workspace_id = ${workspaceId}
       AND m.deleted_at IS NULL
       AND m.content_markdown LIKE ('%(memo:' || ids.memo_id || ')%')
    `)
    return result.rows.map((row) => ({ memoId: row.memo_id, streamId: row.stream_id }))
  },

  async findByStream(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    streamId: string,
    options: {
      scopeUserId: string | null
      audiences: readonly MemoAudience[]
      status?: MemoStatus
      knowledgeType?: KnowledgeType
      limit?: number
      sharedRootStreamId?: string
    }
  ): Promise<Memo[]> {
    const filters = composeSql`(m.scope <> 'user' OR m.scope_user_id = ${options.scopeUserId})
        ${options.status ? composeSql`AND m.status = ${options.status}` : rawSql("")}
        ${options.knowledgeType ? composeSql`AND m.knowledge_type = ${options.knowledgeType}` : rawSql("")}
        ${capturedWhileSharedSql(options.sharedRootStreamId, "m")}
        AND ${memoAudienceVisibleSql(host, workspaceId, options.audiences, "m")}`

    const result = await db.query<MemoRow>(composeSql`
      SELECT ${SELECT_FIELDS_PREFIXED_SQL} FROM memos m
      JOIN conversations c ON m.source_conversation_id = c.id AND c.workspace_id = m.workspace_id
      WHERE m.workspace_id = ${workspaceId} AND ${inStreamTreeSql(workspaceId, streamId, "c.stream_id")} AND ${filters}
      UNION
      SELECT ${SELECT_FIELDS_PREFIXED_SQL} FROM memos m
      JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
      WHERE m.workspace_id = ${workspaceId} AND ${inStreamTreeSql(workspaceId, streamId, "msg.stream_id")} AND ${filters}
      ORDER BY latest_source_at DESC NULLS LAST, created_at DESC, id
      LIMIT ${options.limit ?? 50}
    `)
    return result.rows.map(mapRowToMemo)
  },

  async findConversationIdsWithMemos(
    db: Querier,
    workspaceId: string,
    conversationIds: string[]
  ): Promise<Set<string>> {
    if (conversationIds.length === 0) return new Set()
    const result = await db.query<{ source_conversation_id: string }>(sql`
      SELECT DISTINCT source_conversation_id FROM memos
      WHERE workspace_id = ${workspaceId}
        AND status = 'active'
        AND source_conversation_id = ANY(${conversationIds})
    `)
    return new Set(result.rows.map((row) => row.source_conversation_id))
  },

  async findActiveBySourceConversation(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    conversationId: string,
    audiences: readonly MemoAudience[],
    sharedRootStreamId?: string
  ): Promise<Memo[]> {
    const result = await db.query<MemoRow>(composeSql`
      SELECT ${SELECT_FIELDS_SQL} FROM memos
      WHERE workspace_id = ${workspaceId} AND source_conversation_id = ${conversationId} AND status = 'active'
        ${capturedWhileSharedSql(sharedRootStreamId, "memos")}
        AND ${memoAudienceVisibleSql(host, workspaceId, audiences, "memos")}
      ORDER BY latest_source_at ASC NULLS LAST, created_at ASC, id
    `)
    return result.rows.map(mapRowToMemo)
  },

  async findActiveMessageMemosCitingEdited(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    messageIds: string[],
    scopeUserId: string | null,
    audiences: readonly MemoAudience[],
    sharedRootStreamId?: string
  ): Promise<Memo[]> {
    if (messageIds.length === 0) return []
    const result = await db.query<MemoRow>(composeSql`
      SELECT ${SELECT_FIELDS_SQL} FROM memos
      WHERE workspace_id = ${workspaceId}
        AND status = 'active'
        AND memo_type = 'message'
        AND (scope <> 'user' OR scope_user_id = ${scopeUserId})
        AND source_message_ids && ${messageIds}::text[]
        AND EXISTS (
          SELECT 1 FROM messages
          WHERE messages.workspace_id = memos.workspace_id
            AND messages.id = ANY(memos.source_message_ids)
            AND messages.id = ANY(${messageIds}::text[])
            AND messages.edited_at > COALESCE(
              ${host.sql.sessionStartedAtSql(workspaceId, "memos")},
              memos.created_at
            )
        )
        AND ${memoAudienceVisibleSql(host, workspaceId, audiences, "memos")}
        ${capturedWhileSharedSql(sharedRootStreamId, "memos")}
      ORDER BY latest_source_at ASC NULLS LAST, created_at ASC, id
    `)
    return result.rows.map(mapRowToMemo)
  },

  async lockStreamSaves(db: Querier, rootStreamId: string): Promise<void> {
    await advisoryXactLock(db, "memo-batch", rootStreamId)
  },

  async findActiveCitingMessage(
    db: Querier,
    workspaceId: string,
    messageId: string
  ): Promise<Array<{ memo: Memo; hasLiveSource: boolean }>> {
    const result = await db.query<MemoRow & { has_live_source: boolean }>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)},
        EXISTS (
          SELECT 1 FROM messages
          JOIN streams ON streams.id = messages.stream_id AND streams.workspace_id = memos.workspace_id
          WHERE messages.id = ANY(memos.source_message_ids)
            AND messages.workspace_id = memos.workspace_id
            AND messages.deleted_at IS NULL
        ) AS has_live_source
      FROM memos
      WHERE workspace_id = ${workspaceId}
        AND status = 'active'
        AND source_message_ids @> ARRAY[${messageId}]::text[]
    `)
    return result.rows.map((row) => ({ memo: mapRowToMemo(row), hasLiveSource: row.has_live_source }))
  },

  async findNearDuplicate(
    db: Querier,
    host: MemoryQueryHost,
    params: {
      workspaceId: string
      streamId: string
      embedding: number[]
      maxDistance: number
      scope?: MemoScope
      scopeUserId?: string | null
      audiences: readonly MemoAudience[]
      sharedRootStreamId?: string
      ownerUserId?: string | null
    }
  ): Promise<{ memo: Memo; distance: number } | null> {
    const [nearest] = await MemoRepository.findNearestInStream(db, host, { ...params, limit: 1 })
    return nearest ?? null
  },

  async findNearestInStream(
    db: Querier,
    host: MemoryQueryHost,
    params: {
      workspaceId: string
      streamId: string
      embedding: number[]
      maxDistance?: number
      scope?: MemoScope
      scopeUserId?: string | null
      audiences: readonly MemoAudience[]
      sharedRootStreamId?: string
      ownerUserId?: string | null
      limit: number
    }
  ): Promise<{ memo: Memo; distance: number }[]> {
    const {
      workspaceId,
      streamId,
      embedding,
      maxDistance,
      scope = "workspace",
      scopeUserId = null,
      audiences,
      limit,
    } = params
    const embeddingLiteral = `[${embedding.join(",")}]`
    const audienceVisible = memoAudienceVisibleSql(host, workspaceId, audiences, "m")
    const sharedOnly = capturedWhileSharedSql(params.sharedRootStreamId, "m")
    const ownerEligible = ownerEligibleSql(params.ownerUserId)
    const withinDistance = composeSql`(${maxDistance === undefined} OR m.embedding <=> ${embeddingLiteral}::vector < ${maxDistance ?? 0})`

    const result = await db.query<MemoRow & { distance: number }>(composeSql`
      WITH stream_memos AS (
        SELECT ${SELECT_FIELDS_PREFIXED_SQL},
               m.embedding <=> ${embeddingLiteral}::vector AS distance
        FROM memos m
        JOIN conversations c ON m.source_conversation_id = c.id AND c.workspace_id = m.workspace_id
        WHERE ${inStreamTreeSql(workspaceId, streamId, "c.stream_id")}
          AND m.workspace_id = ${workspaceId}
          AND m.status = 'active'
          AND m.scope = ${scope}
          AND m.scope_user_id IS NOT DISTINCT FROM ${scopeUserId}
          ${sharedOnly}
          ${ownerEligible}
          AND m.embedding IS NOT NULL
          AND ${withinDistance}
          AND ${audienceVisible}
        UNION
        SELECT ${SELECT_FIELDS_PREFIXED_SQL},
               m.embedding <=> ${embeddingLiteral}::vector AS distance
        FROM memos m
        JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
        WHERE ${inStreamTreeSql(workspaceId, streamId, "msg.stream_id")}
          AND m.workspace_id = ${workspaceId}
          AND m.status = 'active'
          AND m.scope = ${scope}
          AND m.scope_user_id IS NOT DISTINCT FROM ${scopeUserId}
          ${sharedOnly}
          ${ownerEligible}
          AND m.embedding IS NOT NULL
          AND ${withinDistance}
          AND ${audienceVisible}
      )
      SELECT * FROM stream_memos
      ORDER BY distance ASC
      LIMIT ${limit}
    `)

    return result.rows.map((row) => ({ memo: mapRowToMemo(row), distance: row.distance }))
  },

  async findSameConversationNear(
    db: Querier,
    params: {
      workspaceId: string
      conversationId: string
      embedding: number[]
      maxDistance: number
      excludeIds?: string[]
      ownerUserId?: string | null
    }
  ): Promise<{ memo: Memo; distance: number }[]> {
    const embeddingLiteral = `[${params.embedding.join(",")}]`
    const result = await db.query<MemoRow & { distance: number }>(composeSql`
      SELECT ${SELECT_FIELDS_PREFIXED_SQL},
             m.embedding <=> ${embeddingLiteral}::vector AS distance
      FROM memos m
      WHERE m.workspace_id = ${params.workspaceId}
        AND m.source_conversation_id = ${params.conversationId}
        AND m.status = 'active'
        ${ownerEligibleSql(params.ownerUserId)}
        AND m.embedding IS NOT NULL
        AND m.embedding <=> ${embeddingLiteral}::vector < ${params.maxDistance}
        AND m.id <> ALL(${params.excludeIds ?? []}::text[])
      ORDER BY distance ASC
    `)
    return result.rows.map((row) => ({ memo: mapRowToMemo(row), distance: row.distance }))
  },

  async filterSupersedable(
    db: Querier,
    workspaceId: string,
    ids: string[],
    candidate: { conversationId: string | null; sourceMessageIds: string[] }
  ): Promise<string[]> {
    if (ids.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      SELECT m.id
      FROM memos m
      WHERE m.workspace_id = ${workspaceId}
        AND m.id = ANY(${ids}::text[])
        AND (
          m.source_conversation_id = ${candidate.conversationId}
          OR COALESCE(
            m.latest_source_at,
            (
              SELECT max(own.created_at)
              FROM messages own
              WHERE own.workspace_id = m.workspace_id
                AND own.id = ANY(array_append(m.source_message_ids, m.source_message_id))
            )
          ) <= (
            SELECT max(msg.created_at)
            FROM messages msg
            WHERE msg.workspace_id = m.workspace_id AND msg.id = ANY(${candidate.sourceMessageIds}::text[])
          )
        )
    `)
    const allowed = new Set(result.rows.map((row) => row.id))
    return ids.filter((id) => allowed.has(id))
  },

  async lockCardVersions(db: Querier, workspaceId: string, ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ id: string; card_version: number }>(sql`
      SELECT id, card_version FROM memos
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[])
      ORDER BY id
      FOR UPDATE
    `)
    return new Map(result.rows.map((row) => [row.id, row.card_version]))
  },

  async markSuperseded(
    db: Querier,
    workspaceId: string,
    ids: string[],
    revisionReason: string,
    supersededByMemoId: string | null
  ): Promise<string[]> {
    if (ids.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      UPDATE memos
      SET status = 'superseded', revision_reason = ${revisionReason},
        superseded_by_memo_id = ${supersededByMemoId}, updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[]) AND status = 'active'
      RETURNING id
    `)
    return result.rows.map((row) => row.id)
  },

  async archiveMany(db: Querier, workspaceId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return
    await db.query(sql`
      UPDATE memos
      SET status = 'archived', archived_at = NOW(), updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}::text[]) AND status = 'active'
    `)
  },

  async insert(db: Querier, params: InsertMemoParams): Promise<Memo> {
    const sourceIds = params.sourceMessageId
      ? [...params.sourceMessageIds, params.sourceMessageId]
      : params.sourceMessageIds
    const isActionItem = params.knowledgeType === "action_item"
    const result = await db.query<MemoRow>(sql`
      INSERT INTO memos (
        id, workspace_id, memo_type, source_message_id, source_conversation_id,
        title, abstract, key_points, search_config, source_message_ids, participant_ids,
        knowledge_type, tags, parent_memo_id, status, version,
        authored_by_kind, source_session_id, source_stream_ids, requires_browse, scope, scope_user_id,
        shared_root_stream_id, owner_user_id, due_at, earliest_source_at, latest_source_at
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.memoType},
        ${params.sourceMessageId ?? null},
        ${params.sourceConversationId ?? null},
        ${params.title},
        ${params.abstract},
        ${params.keyPoints ?? []},
        ${detectSearchConfig(memoSearchText(params))},
        ${params.sourceMessageIds},
        ${params.participantIds},
        ${params.knowledgeType},
        ${params.tags ?? []},
        ${params.parentMemoId ?? null},
        ${params.status ?? "active"},
        ${params.version ?? 1},
        ${params.authoredByKind ?? "pipeline"},
        ${params.sourceSessionId ?? null},
        ${params.sourceStreamIds ? [...new Set(params.sourceStreamIds)].sort() : null},
        ${params.requiresBrowse ?? false},
        ${params.scope ?? "workspace"},
        ${params.scopeUserId ?? null},
        ${params.sharedRootStreamId ?? null},
        ${isActionItem ? (params.ownerUserId ?? null) : null},
        ${isActionItem ? (params.dueAt ?? null) : null},
        (SELECT min(msg.created_at) FROM messages msg WHERE msg.workspace_id = ${params.workspaceId} AND msg.id = ANY(${sourceIds}::text[])),
        (SELECT max(msg.created_at) FROM messages msg WHERE msg.workspace_id = ${params.workspaceId} AND msg.id = ANY(${sourceIds}::text[]))
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToMemo(result.rows[0])
  },

  async update(db: Querier, workspaceId: string, id: string, params: UpdateMemoParams): Promise<Memo | null> {
    const updates: string[] = []
    const values: unknown[] = []
    let paramIndex = 1

    if (params.title !== undefined) {
      updates.push(`title = $${paramIndex++}`)
      values.push(params.title)
    }
    if (params.abstract !== undefined) {
      updates.push(`abstract = $${paramIndex++}`)
      values.push(params.abstract)
    }
    if (params.keyPoints !== undefined) {
      updates.push(`key_points = $${paramIndex++}`)
      values.push(params.keyPoints)
    }
    if (params.searchConfig !== undefined) {
      updates.push(`search_config = $${paramIndex++}`)
      values.push(params.searchConfig)
    }
    if (params.participantIds !== undefined) {
      updates.push(`participant_ids = $${paramIndex++}`)
      values.push(params.participantIds)
    }
    if (params.knowledgeType !== undefined) {
      updates.push(`knowledge_type = $${paramIndex++}`)
      values.push(params.knowledgeType)
    }
    if (params.tags !== undefined) {
      updates.push(`tags = $${paramIndex++}`)
      values.push(params.tags)
    }
    if (params.parentMemoId !== undefined) {
      updates.push(`parent_memo_id = $${paramIndex++}`)
      values.push(params.parentMemoId)
    }
    if (params.status !== undefined) {
      updates.push(`status = $${paramIndex++}`)
      values.push(params.status)
    }
    if (params.version !== undefined) {
      updates.push(`version = $${paramIndex++}`)
      values.push(params.version)
    }
    if (params.revisionReason !== undefined) {
      updates.push(`revision_reason = $${paramIndex++}`)
      values.push(params.revisionReason)
    }

    if (updates.length === 0) {
      const current = await db.query<MemoRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM memos WHERE id = ${id} AND workspace_id = ${workspaceId}
      `)
      return current.rows[0] ? mapRowToMemo(current.rows[0]) : null
    }

    updates.push(`card_version = card_version + 1`)
    updates.push(`updated_at = NOW()`)
    values.push(id, workspaceId)

    const query = `
      UPDATE memos
      SET ${updates.join(", ")}
      WHERE id = $${paramIndex} AND workspace_id = $${paramIndex + 1}
      RETURNING ${SELECT_FIELDS}
    `

    const result = await db.query<MemoRow>(query, values)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async fillMissingSearchConfigs(
    db: Querier,
    workspaceId: string,
    rows: Array<{ id: string; searchConfig: string }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const result = await db.query(sql`
      UPDATE memos m
      SET search_config = v.search_config
      FROM UNNEST(${rows.map((row) => row.id)}::text[], ${rows.map((row) => row.searchConfig)}::text[]) AS v(id, search_config)
      WHERE m.id = v.id AND m.workspace_id = ${workspaceId} AND m.search_config IS NULL
    `)
    return result.rowCount ?? 0
  },

  async updateEmbedding(db: Querier, workspaceId: string, id: string, embedding: number[]): Promise<void> {
    await db.query(sql`
      UPDATE memos
      SET embedding = ${JSON.stringify(embedding)}::vector,
          updated_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },

  async listSharedVersions(
    db: Querier,
    workspaceId: string,
    sharedRootStreamId: string,
    streamIds: string[]
  ): Promise<Array<{ id: string; cardVersion: number }>> {
    const result = await db.query<{ id: string; card_version: number }>(composeSql`
      SELECT m.id, m.card_version
      ${sharedFromChannelSql(workspaceId, sharedRootStreamId, streamIds)}
      ORDER BY m.id
    `)
    return result.rows.map((row) => ({ id: row.id, cardVersion: row.card_version }))
  },

  async findSharedWithEmbeddings(
    db: Querier,
    workspaceId: string,
    sharedRootStreamId: string,
    streamIds: string[],
    ids: string[]
  ): Promise<Array<{ memo: Memo; conversationId: string; streamId: string; embedding: number[] | null }>> {
    const result = await db.query<MemoRow & { conversation_id: string; stream_id: string; embedding: string | null }>(
      composeSql`
      SELECT ${SELECT_FIELDS_PREFIXED_SQL}, c.id AS conversation_id, c.stream_id, m.embedding::text AS embedding
      ${sharedFromChannelSql(workspaceId, sharedRootStreamId, streamIds)}
        AND m.id = ANY(${ids})
      ORDER BY m.id
    `
    )
    return result.rows.map((row) => ({
      memo: mapRowToMemo(row),
      conversationId: row.conversation_id,
      streamId: row.stream_id,
      embedding: row.embedding === null ? null : (JSON.parse(row.embedding) as number[]),
    }))
  },

  async listCopyVersions(
    db: Querier,
    workspaceId: string,
    originWorkspaceId: string,
    sharedRootStreamId: string
  ): Promise<Array<{ id: string; cardVersion: number }>> {
    const result = await db.query<{ id: string; card_version: number }>(sql`
      SELECT id, card_version FROM memos
      WHERE workspace_id = ${workspaceId}
        AND origin_workspace_id = ${originWorkspaceId}
        AND shared_root_stream_id = ${sharedRootStreamId}
      ORDER BY id
    `)
    return result.rows.map((row) => ({ id: row.id, cardVersion: row.card_version }))
  },

  async upsertCopies(
    db: Querier,
    workspaceId: string,
    originWorkspaceId: string,
    sharedRootStreamId: string,
    copies: MemoCopy[]
  ): Promise<{ inserted: string[]; updated: string[] }> {
    if (copies.length === 0) return { inserted: [], updated: [] }
    const rows = copies.map((copy) => ({
      id: copy.id,
      conversation_id: copy.conversationId,
      title: copy.title,
      abstract: copy.abstract,
      key_points: copy.keyPoints,
      search_config: detectSearchConfig(memoSearchText(copy)),
      source_message_ids: copy.sourceMessageIds,
      participant_ids: copy.participantIds,
      knowledge_type: copy.knowledgeType,
      tags: copy.tags,
      version: copy.version,
      card_version: copy.cardVersion,
      embedding: JSON.stringify(copy.embedding),
      created_at: copy.createdAt,
      earliest_source_at: copy.earliestSourceAt,
      latest_source_at: copy.latestSourceAt,
    }))
    const result = await db.query<{ id: string; inserted: boolean }>(sql`
      INSERT INTO memos (
        id, workspace_id, memo_type, source_conversation_id,
        title, abstract, key_points, search_config, source_message_ids, participant_ids,
        knowledge_type, tags, status, version, card_version, authored_by_kind, scope,
        shared_root_stream_id, origin_workspace_id, embedding, created_at, earliest_source_at, latest_source_at
      )
      SELECT
        x.id, ${workspaceId}, 'conversation', x.conversation_id,
        x.title, x.abstract, ARRAY(SELECT jsonb_array_elements_text(x.key_points)), x.search_config,
        ARRAY(SELECT jsonb_array_elements_text(x.source_message_ids)),
        ARRAY(SELECT jsonb_array_elements_text(x.participant_ids)),
        x.knowledge_type, ARRAY(SELECT jsonb_array_elements_text(x.tags)), 'active', x.version, x.card_version,
        'pipeline', 'workspace', ${sharedRootStreamId}, ${originWorkspaceId}, x.embedding::vector, x.created_at,
        COALESCE(x.earliest_source_at, local_span.earliest), COALESCE(x.latest_source_at, local_span.latest)
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
        id text, conversation_id text, title text, abstract text, key_points jsonb, search_config text,
        source_message_ids jsonb, participant_ids jsonb, knowledge_type text, tags jsonb,
        version int, card_version int, embedding text, created_at timestamptz,
        earliest_source_at timestamptz, latest_source_at timestamptz
      )
      CROSS JOIN LATERAL (
        SELECT min(msg.created_at) AS earliest, max(msg.created_at) AS latest
        FROM messages msg
        WHERE msg.workspace_id = ${workspaceId}
          AND msg.id IN (SELECT jsonb_array_elements_text(x.source_message_ids))
      ) local_span
      ON CONFLICT (workspace_id, id) DO UPDATE SET
        source_conversation_id = EXCLUDED.source_conversation_id,
        title = EXCLUDED.title,
        abstract = EXCLUDED.abstract,
        key_points = EXCLUDED.key_points,
        search_config = EXCLUDED.search_config,
        source_message_ids = EXCLUDED.source_message_ids,
        participant_ids = EXCLUDED.participant_ids,
        knowledge_type = EXCLUDED.knowledge_type,
        tags = EXCLUDED.tags,
        version = EXCLUDED.version,
        card_version = EXCLUDED.card_version,
        embedding = EXCLUDED.embedding,
        earliest_source_at = COALESCE(EXCLUDED.earliest_source_at, memos.earliest_source_at),
        latest_source_at = COALESCE(EXCLUDED.latest_source_at, memos.latest_source_at),
        updated_at = NOW()
      WHERE memos.origin_workspace_id = EXCLUDED.origin_workspace_id
        AND memos.shared_root_stream_id = EXCLUDED.shared_root_stream_id
        AND memos.card_version < EXCLUDED.card_version
      RETURNING id, (xmax = 0) AS inserted
    `)
    return {
      inserted: result.rows.filter((row) => row.inserted).map((row) => row.id),
      updated: result.rows.filter((row) => !row.inserted).map((row) => row.id),
    }
  },

  async deleteCopies(
    db: Querier,
    workspaceId: string,
    originWorkspaceId: string,
    copies: Array<{ id: string; cardVersion: number }>
  ): Promise<string[]> {
    if (copies.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      DELETE FROM memos m
      USING UNNEST(${copies.map((copy) => copy.id)}::text[], ${copies.map((copy) => copy.cardVersion)}::int[])
        AS v(id, card_version)
      WHERE m.workspace_id = ${workspaceId}
        AND m.origin_workspace_id = ${originWorkspaceId}
        AND m.id = v.id
        AND m.card_version = v.card_version
      RETURNING m.id
    `)
    return result.rows.map((row) => row.id)
  },

  async archive(db: Querier, workspaceId: string, id: string): Promise<Memo | null> {
    const result = await db.query<MemoRow>(sql`
      UPDATE memos
      SET status = 'archived',
          archived_at = NOW(),
          updated_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND status = 'active'
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async unarchive(db: Querier, workspaceId: string, id: string): Promise<Memo | null> {
    const result = await db.query<MemoRow>(sql`
      UPDATE memos
      SET status = 'active',
          archived_at = NULL,
          updated_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND status = 'archived'
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async delete(db: Querier, workspaceId: string, id: string): Promise<boolean> {
    const result = await db.query(sql`
      DELETE FROM memos WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async findActiveSuccessor(db: Querier, workspaceId: string, memoId: string): Promise<Memo | null> {
    const result = await db.query<MemoRow>(sql`
      WITH RECURSIVE chain AS (
        SELECT superseded_by_memo_id AS id, 1 AS depth
        FROM memos
        WHERE workspace_id = ${workspaceId} AND id = ${memoId}
        UNION ALL
        SELECT m.superseded_by_memo_id, chain.depth + 1
        FROM chain
        JOIN memos m ON m.workspace_id = ${workspaceId} AND m.id = chain.id
        WHERE m.status = 'superseded' AND chain.depth < ${MAX_SUPERSESSION_HOPS}
      )
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM memos
      WHERE workspace_id = ${workspaceId} AND status = 'active' AND id IN (SELECT id FROM chain)
      LIMIT 1
    `)
    if (!result.rows[0]) return null
    return mapRowToMemo(result.rows[0])
  },

  async getAllTags(
    db: Querier,
    host: MemoryQueryHost,
    workspaceId: string,
    scope: { scopeUserId: string | null; rootStreamId: string; sharedRootStreamId?: string }
  ): Promise<string[]> {
    const result = await db.query<{ tag: string }>(composeSql`
      SELECT DISTINCT unnest(m.tags) as tag
      FROM memos m
      LEFT JOIN messages src_msg ON src_msg.id = m.source_message_id AND src_msg.workspace_id = m.workspace_id
      LEFT JOIN conversations src_conv ON src_conv.id = m.source_conversation_id
        AND src_conv.workspace_id = m.workspace_id
      LEFT JOIN messages first_msg ON first_msg.id = m.source_message_ids[1] AND first_msg.workspace_id = m.workspace_id
      LEFT JOIN streams s ON s.id = COALESCE(src_msg.stream_id, src_conv.stream_id, first_msg.stream_id)
        AND s.workspace_id = m.workspace_id
      LEFT JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id) AND root.workspace_id = s.workspace_id
      WHERE m.workspace_id = ${workspaceId} AND m.status = 'active'
        ${capturedWhileSharedSql(scope.sharedRootStreamId, "m")}
        AND (
          (m.scope = 'user' AND m.scope_user_id = ${scope.scopeUserId})
          OR (m.scope <> 'user' AND (
            root.id = ${scope.rootStreamId}
            OR ${host.access.roomReadableWithoutMembershipSql(workspaceId, scope.rootStreamId, "root")}
          ) AND ${memoAudienceVisibleSql(host, workspaceId, [{ kind: "room", roomStreamId: scope.rootStreamId }], "m")})
        )
      ORDER BY tag
    `)
    return result.rows.map((r) => r.tag)
  },

  async fullTextSearch(db: Querier, host: MemoryQueryHost, params: FullTextSearchParams): Promise<MemoSearchResult[]> {
    const { workspaceId, query, filters, limit = 10 } = params
    const streamIds = filters?.streamIds
    const hasStreamFilter = streamIds !== undefined
    const hasMemoTypeFilter = Boolean(filters?.memoTypes?.length)
    const hasKnowledgeTypeFilter = Boolean(filters?.knowledgeTypes?.length)
    const hasTagFilter = Boolean(filters?.tags?.length)
    const scopeCond = scopeConditions(filters)
    const statuses = filters?.statuses ?? DEFAULT_SEARCH_STATUSES
    const audienceVisible = memoAudienceVisibleSql(host, workspaceId, filters?.audiences ?? [], "m")

    if (!query.trim()) {
      const result = await db.query<MemoSearchRow>(composeSql`
        WITH memo_with_stream AS (
          SELECT
            ${SELECT_FIELDS_PREFIXED_SQL},
            COALESCE(msg_stream.id, conv_stream.id) as stream_id,
            COALESCE(msg_stream.type, conv_stream.type) as stream_type,
            COALESCE(msg_stream.display_name, msg_stream.slug, conv_stream.display_name, conv_stream.slug) as stream_name,
            root_stream.id as root_stream_id,
            root_stream.type as root_stream_type,
            COALESCE(root_stream.display_name, root_stream.slug) as root_stream_name
          FROM memos m
          LEFT JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
          LEFT JOIN streams msg_stream ON msg.stream_id = msg_stream.id AND msg_stream.workspace_id = m.workspace_id
          LEFT JOIN conversations conv ON m.source_conversation_id = conv.id AND conv.workspace_id = m.workspace_id
          LEFT JOIN streams conv_stream ON conv.stream_id = conv_stream.id AND conv_stream.workspace_id = m.workspace_id
          LEFT JOIN streams root_stream ON root_stream.id = COALESCE(msg_stream.root_stream_id, conv_stream.root_stream_id)
            AND root_stream.workspace_id = m.workspace_id
          WHERE m.workspace_id = ${workspaceId}
            AND m.status = ANY(${statuses})
            AND (${!hasMemoTypeFilter} OR m.memo_type = ANY(${filters?.memoTypes ?? []}))
            AND (${!hasKnowledgeTypeFilter} OR m.knowledge_type = ANY(${filters?.knowledgeTypes ?? []}))
            AND (${!hasTagFilter} OR m.tags && ${filters?.tags ?? []})
            AND (${!scopeCond.hasScopeFilter} OR m.scope = ${scopeCond.scope})
            AND (m.scope <> 'user' OR (${scopeCond.hasViewer} AND m.scope_user_id = ${scopeCond.viewerUserId}))
            AND (${!scopeCond.hasOwnerFilter} OR m.owner_user_id = ${scopeCond.ownerUserId})
            AND (${filters?.before === undefined} OR COALESCE(m.earliest_source_at, m.created_at) < ${filters?.before ?? new Date()})
            AND (${filters?.after === undefined} OR COALESCE(m.latest_source_at, m.created_at) >= ${filters?.after ?? new Date(0)})
            AND ${audienceVisible}
        )
        SELECT mws.* FROM memo_with_stream mws
        WHERE (${!hasStreamFilter} OR stream_id = ANY(${streamIds ?? []}) OR root_stream_id = ANY(${streamIds ?? []}))
        ORDER BY latest_source_at DESC NULLS LAST, updated_at DESC, id
        LIMIT ${limit}
      `)

      return result.rows.map((row) => mapMemoSearchResult(row, 0))
    }

    const result = await db.query<MemoSearchRow & { rank: number }>(composeSql`
      WITH memo_with_stream AS (
        SELECT
          ${SELECT_FIELDS_PREFIXED_SQL},
          ts_rank(${MEMO_TSVECTOR}, websearch_to_tsquery(${MEMO_ROW_CONFIG}, ${query})) as rank,
          COALESCE(msg_stream.id, conv_stream.id) as stream_id,
          COALESCE(msg_stream.type, conv_stream.type) as stream_type,
          COALESCE(msg_stream.display_name, msg_stream.slug, conv_stream.display_name, conv_stream.slug) as stream_name,
          root_stream.id as root_stream_id,
          root_stream.type as root_stream_type,
          COALESCE(root_stream.display_name, root_stream.slug) as root_stream_name
        FROM memos m
        LEFT JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
        LEFT JOIN streams msg_stream ON msg.stream_id = msg_stream.id AND msg_stream.workspace_id = m.workspace_id
        LEFT JOIN conversations conv ON m.source_conversation_id = conv.id AND conv.workspace_id = m.workspace_id
        LEFT JOIN streams conv_stream ON conv.stream_id = conv_stream.id AND conv_stream.workspace_id = m.workspace_id
        LEFT JOIN streams root_stream ON root_stream.id = COALESCE(msg_stream.root_stream_id, conv_stream.root_stream_id)
          AND root_stream.workspace_id = m.workspace_id
        WHERE m.workspace_id = ${workspaceId}
          AND m.status = ANY(${statuses})
          AND (${!hasMemoTypeFilter} OR m.memo_type = ANY(${filters?.memoTypes ?? []}))
          AND (${!hasKnowledgeTypeFilter} OR m.knowledge_type = ANY(${filters?.knowledgeTypes ?? []}))
          AND (${!hasTagFilter} OR m.tags && ${filters?.tags ?? []})
          AND (${!scopeCond.hasScopeFilter} OR m.scope = ${scopeCond.scope})
          AND (m.scope <> 'user' OR (${scopeCond.hasViewer} AND m.scope_user_id = ${scopeCond.viewerUserId}))
          AND (${!scopeCond.hasOwnerFilter} OR m.owner_user_id = ${scopeCond.ownerUserId})
          AND (${filters?.before === undefined} OR COALESCE(m.earliest_source_at, m.created_at) < ${filters?.before ?? new Date()})
          AND (${filters?.after === undefined} OR COALESCE(m.latest_source_at, m.created_at) >= ${filters?.after ?? new Date(0)})
          AND ${audienceVisible}
          AND ${MEMO_TSVECTOR} @@ websearch_to_tsquery(${MEMO_ROW_CONFIG}, ${query})
      )
      SELECT mws.* FROM memo_with_stream mws
      WHERE (${!hasStreamFilter} OR stream_id = ANY(${streamIds ?? []}) OR root_stream_id = ANY(${streamIds ?? []}))
      ORDER BY rank DESC
      LIMIT ${limit}
    `)

    return result.rows.map((row) => mapMemoSearchResult(row, 1 - row.rank))
  },

  async hybridSearch(db: Querier, host: MemoryQueryHost, params: HybridSearchParams): Promise<MemoSearchResult[]> {
    const {
      workspaceId,
      query,
      embedding,
      filters,
      limit = 10,
      keywordWeight = 0.5,
      semanticWeight = 0.5,
      k = 60,
      semanticDistanceThreshold = 0.8,
      applyStructuralBoost = true,
    } = params

    if (!query.trim()) return []

    const streamIds = filters?.streamIds
    const hasStreamFilter = streamIds !== undefined
    const hasMemoTypeFilter = Boolean(filters?.memoTypes?.length)
    const hasKnowledgeTypeFilter = Boolean(filters?.knowledgeTypes?.length)
    const hasTagFilter = Boolean(filters?.tags?.length)
    const scopeCond = scopeConditions(filters)
    const statuses = filters?.statuses ?? DEFAULT_SEARCH_STATUSES
    const audienceVisible = memoAudienceVisibleSql(host, workspaceId, filters?.audiences ?? [], "m")

    const embeddingLiteral = `[${embedding.join(",")}]`
    const streamJoins = rawSql(`
      LEFT JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
      LEFT JOIN streams msg_stream ON msg.stream_id = msg_stream.id AND msg_stream.workspace_id = m.workspace_id
      LEFT JOIN conversations conv ON m.source_conversation_id = conv.id AND conv.workspace_id = m.workspace_id
      LEFT JOIN streams conv_stream ON conv.stream_id = conv_stream.id AND conv_stream.workspace_id = m.workspace_id
      LEFT JOIN streams root_stream ON root_stream.id = COALESCE(msg_stream.root_stream_id, conv_stream.root_stream_id)
        AND root_stream.workspace_id = m.workspace_id
    `)

    const internalLimit = Math.max(limit, 50)

    const boost = buildBoostExpression(applyStructuralBoost)

    const result = await db.query<MemoSearchRow & { score: number }>(composeSql`
      WITH keyword_ranked AS (
        SELECT
          m.id,
          ROW_NUMBER() OVER (
            ORDER BY ts_rank(${MEMO_TSVECTOR}, websearch_to_tsquery(${MEMO_ROW_CONFIG}, ${query})) DESC
          ) as rank
        FROM memos m
        ${streamJoins}
        WHERE m.workspace_id = ${workspaceId}
          AND m.status = ANY(${statuses})
          AND (
            ${!hasStreamFilter}
            OR COALESCE(msg_stream.id, conv_stream.id) = ANY(${streamIds ?? []})
            OR root_stream.id = ANY(${streamIds ?? []})
          )
          AND (${!hasMemoTypeFilter} OR m.memo_type = ANY(${filters?.memoTypes ?? []}))
          AND (${!hasKnowledgeTypeFilter} OR m.knowledge_type = ANY(${filters?.knowledgeTypes ?? []}))
          AND (${!hasTagFilter} OR m.tags && ${filters?.tags ?? []})
          AND (${!scopeCond.hasScopeFilter} OR m.scope = ${scopeCond.scope})
          AND (m.scope <> 'user' OR (${scopeCond.hasViewer} AND m.scope_user_id = ${scopeCond.viewerUserId}))
          AND (${!scopeCond.hasOwnerFilter} OR m.owner_user_id = ${scopeCond.ownerUserId})
          AND (${filters?.before === undefined} OR COALESCE(m.earliest_source_at, m.created_at) < ${filters?.before ?? new Date()})
          AND (${filters?.after === undefined} OR COALESCE(m.latest_source_at, m.created_at) >= ${filters?.after ?? new Date(0)})
          AND ${audienceVisible}
          AND ${MEMO_TSVECTOR} @@ websearch_to_tsquery(${MEMO_ROW_CONFIG}, ${query})
        LIMIT ${internalLimit}
      ),
      semantic_ranked AS (
        SELECT
          m.id,
          ROW_NUMBER() OVER (ORDER BY m.embedding <=> ${embeddingLiteral}::vector) as rank
        FROM memos m
        ${streamJoins}
        WHERE m.workspace_id = ${workspaceId}
          AND m.status = ANY(${statuses})
          AND m.embedding IS NOT NULL
          AND (${semanticDistanceThreshold === null} OR m.embedding <=> ${embeddingLiteral}::vector < ${semanticDistanceThreshold ?? 0})
          AND (
            ${!hasStreamFilter}
            OR COALESCE(msg_stream.id, conv_stream.id) = ANY(${streamIds ?? []})
            OR root_stream.id = ANY(${streamIds ?? []})
          )
          AND (${!hasMemoTypeFilter} OR m.memo_type = ANY(${filters?.memoTypes ?? []}))
          AND (${!hasKnowledgeTypeFilter} OR m.knowledge_type = ANY(${filters?.knowledgeTypes ?? []}))
          AND (${!hasTagFilter} OR m.tags && ${filters?.tags ?? []})
          AND (${!scopeCond.hasScopeFilter} OR m.scope = ${scopeCond.scope})
          AND (m.scope <> 'user' OR (${scopeCond.hasViewer} AND m.scope_user_id = ${scopeCond.viewerUserId}))
          AND (${!scopeCond.hasOwnerFilter} OR m.owner_user_id = ${scopeCond.ownerUserId})
          AND (${filters?.before === undefined} OR COALESCE(m.earliest_source_at, m.created_at) < ${filters?.before ?? new Date()})
          AND (${filters?.after === undefined} OR COALESCE(m.latest_source_at, m.created_at) >= ${filters?.after ?? new Date(0)})
          AND ${audienceVisible}
        LIMIT ${internalLimit}
      ),
      fused AS (
        SELECT
          COALESCE(kr.id, sr.id) as id,
          COALESCE(${keywordWeight}::float / (${k}::float + kr.rank), 0) +
          COALESCE(${semanticWeight}::float / (${k}::float + sr.rank), 0) as score
        FROM keyword_ranked kr
        FULL OUTER JOIN semantic_ranked sr ON kr.id = sr.id
      )
      SELECT
        ${SELECT_FIELDS_PREFIXED_SQL},
        (f.score * ${boost}) as score,
        COALESCE(msg_stream.id, conv_stream.id) as stream_id,
        COALESCE(msg_stream.type, conv_stream.type) as stream_type,
        COALESCE(msg_stream.display_name, msg_stream.slug, conv_stream.display_name, conv_stream.slug) as stream_name,
        root_stream.id as root_stream_id,
        root_stream.type as root_stream_type,
        COALESCE(root_stream.display_name, root_stream.slug) as root_stream_name
      FROM fused f
      JOIN memos m ON m.id = f.id AND m.workspace_id = ${workspaceId}
      ${streamJoins}
      ORDER BY (f.score * ${boost}) DESC
      LIMIT ${limit}
    `)

    return result.rows.map((row) => mapMemoSearchResult(row, 1 / (1 + row.score)))
  },

  async exactSearch(db: Querier, host: MemoryQueryHost, params: FullTextSearchParams): Promise<MemoSearchResult[]> {
    const { workspaceId, query, filters, limit = 10 } = params
    const streamIds = filters?.streamIds
    const hasStreamFilter = streamIds !== undefined
    const hasMemoTypeFilter = Boolean(filters?.memoTypes?.length)
    const hasKnowledgeTypeFilter = Boolean(filters?.knowledgeTypes?.length)
    const hasTagFilter = Boolean(filters?.tags?.length)
    const scopeCond = scopeConditions(filters)
    const statuses = filters?.statuses ?? DEFAULT_SEARCH_STATUSES
    const audienceVisible = memoAudienceVisibleSql(host, workspaceId, filters?.audiences ?? [], "m")

    if (!query.trim()) {
      return this.fullTextSearch(db, host, { workspaceId, query, filters, limit })
    }

    const escapedQuery = query.replace(/[%_\\]/g, "\\$&")

    const result = await db.query<MemoSearchRow>(composeSql`
      WITH memo_with_stream AS (
        SELECT
          ${SELECT_FIELDS_PREFIXED_SQL},
          COALESCE(msg_stream.id, conv_stream.id) as stream_id,
          COALESCE(msg_stream.type, conv_stream.type) as stream_type,
          COALESCE(msg_stream.display_name, msg_stream.slug, conv_stream.display_name, conv_stream.slug) as stream_name,
          root_stream.id as root_stream_id,
          root_stream.type as root_stream_type,
          COALESCE(root_stream.display_name, root_stream.slug) as root_stream_name
        FROM memos m
        LEFT JOIN messages msg ON m.source_message_id = msg.id AND msg.workspace_id = m.workspace_id
        LEFT JOIN streams msg_stream ON msg.stream_id = msg_stream.id AND msg_stream.workspace_id = m.workspace_id
        LEFT JOIN conversations conv ON m.source_conversation_id = conv.id AND conv.workspace_id = m.workspace_id
        LEFT JOIN streams conv_stream ON conv.stream_id = conv_stream.id AND conv_stream.workspace_id = m.workspace_id
        LEFT JOIN streams root_stream ON root_stream.id = COALESCE(msg_stream.root_stream_id, conv_stream.root_stream_id)
          AND root_stream.workspace_id = m.workspace_id
        WHERE m.workspace_id = ${workspaceId}
          AND m.status = ANY(${statuses})
          AND (${!hasMemoTypeFilter} OR m.memo_type = ANY(${filters?.memoTypes ?? []}))
          AND (${!hasKnowledgeTypeFilter} OR m.knowledge_type = ANY(${filters?.knowledgeTypes ?? []}))
          AND (${!hasTagFilter} OR m.tags && ${filters?.tags ?? []})
          AND (${!scopeCond.hasScopeFilter} OR m.scope = ${scopeCond.scope})
          AND (m.scope <> 'user' OR (${scopeCond.hasViewer} AND m.scope_user_id = ${scopeCond.viewerUserId}))
          AND (${!scopeCond.hasOwnerFilter} OR m.owner_user_id = ${scopeCond.ownerUserId})
          AND (${filters?.before === undefined} OR COALESCE(m.earliest_source_at, m.created_at) < ${filters?.before ?? new Date()})
          AND (${filters?.after === undefined} OR COALESCE(m.latest_source_at, m.created_at) >= ${filters?.after ?? new Date(0)})
          AND ${audienceVisible}
          AND (
            m.title ILIKE '%' || ${escapedQuery} || '%'
            OR m.abstract ILIKE '%' || ${escapedQuery} || '%'
            OR EXISTS (
              SELECT 1
              FROM unnest(m.key_points) AS key_point
              WHERE key_point ILIKE '%' || ${escapedQuery} || '%'
            )
          )
      )
      SELECT mws.* FROM memo_with_stream mws
      WHERE (${!hasStreamFilter} OR stream_id = ANY(${streamIds ?? []}) OR root_stream_id = ANY(${streamIds ?? []}))
      ORDER BY latest_source_at DESC NULLS LAST, updated_at DESC, id
      LIMIT ${limit}
    `)

    return result.rows.map((row) => mapMemoSearchResult(row, 0))
  },
}
