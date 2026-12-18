import type { Querier } from "../../db"
import { composeSql, sql } from "../../db"
import type {
  AuthorType,
  StreamType,
  StreamPurpose,
  Visibility,
  CompanionMode,
  MemoryMode,
  ThreadSummary,
  E2eActor,
  ThreaDocument,
  TitleSource,
} from "@threahq/types"
import { StreamTypes, TitleSources } from "@threahq/types"
import {
  archiveStatusSql,
  effectivelyArchivedSql,
  escapeLikePattern,
  MAX_STREAM_CHAIN_DEPTH,
  parseArchiveStatusFilter,
  type ArchiveStatus,
} from "@threahq/record"
import { streamAccessPredicateSql } from "./access"

export type { StreamType, Visibility, CompanionMode, MemoryMode, ArchiveStatus }

interface StreamRow {
  id: string
  workspace_id: string
  type: string
  display_name: string | null
  display_name_source: TitleSource | null
  display_name_revision: number
  display_name_updated_by_user_id: string | null
  slug: string | null
  description: string | null
  description_json: ThreaDocument | null
  visibility: string
  parent_stream_id: string | null
  parent_anchor_id: string | null
  root_stream_id: string | null
  reply_count: number
  last_reply_at: Date | null
  message_count: number | null
  message_count_revision: number
  companion_mode: string
  companion_persona_id: string | null
  memory_mode: string
  purpose: string | null
  origin_workspace_id: string | null
  created_by: string
  created_at: Date
  updated_at: Date
  archived_at: Date | null
  disconnected_at: Date | null
  e2e_owner_user_key_id?: string | null
  e2e_actors?: { kind: string; keyId: string | null }[] | null
  e2e_name_ciphertext?: Buffer | null
  e2e_name_envelope?: unknown | null
}

interface ThreadSummaryRow {
  anchor_id: string
  latest_message_id: string
  latest_author_id: string
  latest_author_type: string
  latest_content_markdown: string
  last_reply_at: Date
  participant_ids: string[]
  participant_types: string[]
  archived_at: Date | null
}

function threadSummaryFromRow(row: ThreadSummaryRow): ThreadSummary {
  const participants = row.participant_ids.map((id, i) => ({
    id,
    type: (row.participant_types[i] ?? "user") as AuthorType,
  }))
  return {
    lastReplyAt: row.last_reply_at.toISOString(),
    participants,
    latestReply: {
      messageId: row.latest_message_id,
      actorId: row.latest_author_id,
      actorType: row.latest_author_type as AuthorType,
      contentMarkdown: row.latest_content_markdown,
    },
    archivedAt: row.archived_at?.toISOString() ?? null,
  }
}

export interface Stream {
  id: string
  workspaceId: string
  type: StreamType
  displayName: string | null
  displayNameSource?: TitleSource | null
  displayNameRevision?: number
  displayNameUpdatedByUserId?: string | null
  slug: string | null
  description: string | null
  descriptionJson: ThreaDocument | null
  visibility: Visibility
  parentStreamId: string | null
  parentAnchorId: string | null
  rootStreamId: string | null
  replyCount: number
  lastReplyAt: Date | null
  messageCount?: number
  messageCountRevision?: number
  companionMode: CompanionMode
  companionPersonaId: string | null
  purpose?: StreamPurpose | null
  memoryMode?: MemoryMode
  originWorkspaceId: string | null
  createdBy: string
  createdAt: Date
  updatedAt: Date
  archivedAt: Date | null
  disconnectedAt: Date | null
  e2eEnabled?: boolean
  e2eOwnerKeyId?: string | null
  e2eActors?: E2eActor[]
  agentBotId?: string | null
  agentModel?: string | null
}

export interface StreamAgent {
  agentBotId: string | null
  agentModel: string | null
}

export const NO_AGENT: StreamAgent = { agentBotId: null, agentModel: null }

export interface InsertStreamParams {
  id: string
  workspaceId: string
  type: StreamType
  displayName?: string
  displayNameSource?: TitleSource
  displayNameUpdatedByUserId?: string | null
  slug?: string
  description?: string | null
  descriptionJson?: ThreaDocument | null
  visibility?: Visibility
  parentStreamId?: string
  parentAnchorId?: string
  rootStreamId?: string
  companionMode?: CompanionMode
  companionPersonaId?: string
  memoryMode?: MemoryMode
  purpose?: StreamPurpose | null
  originWorkspaceId?: string | null
  uniquenessKey?: string
  createdBy: string
}

export interface UpdateStreamParams {
  slug?: string
  description?: string | null
  descriptionJson?: ThreaDocument | null
  visibility?: Visibility
  companionMode?: CompanionMode
  companionPersonaId?: string | null
  memoryMode?: MemoryMode
  archivedAt?: Date | null
}

export interface LastMessagePreview {
  authorId: string
  authorType: AuthorType
  content: any
  createdAt: Date
}

export interface StreamWithPreview extends Stream {
  lastMessagePreview: LastMessagePreview | null
}

export interface DmPeer {
  userId: string
  streamId: string
}

function mapRowToStream(row: StreamRow): Stream {
  const e2eOwnerKeyId = row.e2e_owner_user_key_id ?? undefined
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    type: row.type as StreamType,
    displayName: row.display_name,
    displayNameSource:
      row.display_name_source ?? (row.display_name !== null || row.e2e_name_ciphertext ? TitleSources.LEGACY : null),
    displayNameRevision: row.display_name_revision,
    displayNameUpdatedByUserId: row.display_name_updated_by_user_id,
    slug: row.slug,
    description: row.description,
    descriptionJson: row.description_json,
    visibility: row.visibility as Visibility,
    parentStreamId: row.parent_stream_id,
    parentAnchorId: row.parent_anchor_id,
    rootStreamId: row.root_stream_id,
    replyCount: row.reply_count,
    lastReplyAt: row.last_reply_at,
    ...(row.message_count !== null && { messageCount: row.message_count }),
    messageCountRevision: row.message_count_revision,
    companionMode: row.companion_mode as CompanionMode,
    companionPersonaId: row.companion_persona_id,
    memoryMode: row.memory_mode as MemoryMode,
    purpose: (row.purpose as StreamPurpose | null) ?? null,
    originWorkspaceId: row.origin_workspace_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    disconnectedAt: row.disconnected_at,
    ...(e2eOwnerKeyId !== undefined && {
      e2eEnabled: true,
      e2eOwnerKeyId,
      e2eActors: (row.e2e_actors ?? []) as E2eActor[],
      sealedNameCiphertext: row.e2e_name_ciphertext ? row.e2e_name_ciphertext.toString("base64") : null,
      sealedNameEnvelope: row.e2e_name_envelope ?? null,
    }),
  }
}

interface StreamWithPreviewRow extends StreamRow {
  last_message_author_id: string | null
  last_message_author_type: string | null
  last_message_content: any | null
  last_message_at: Date | null
}

function mapRowToStreamWithPreview(row: StreamWithPreviewRow): StreamWithPreview {
  const stream = mapRowToStream(row)
  const lastMessagePreview: LastMessagePreview | null =
    row.last_message_author_id && row.last_message_content && row.last_message_at
      ? {
          authorId: row.last_message_author_id,
          authorType: row.last_message_author_type as AuthorType,
          content: row.last_message_content,
          createdAt: row.last_message_at,
        }
      : null

  return {
    ...stream,
    lastMessagePreview,
  }
}

const SELECT_FIELDS = `
  id, workspace_id, type, display_name, display_name_source, display_name_revision, display_name_updated_by_user_id, slug, description, description_json, visibility,
  parent_stream_id, parent_anchor_id, root_stream_id, reply_count, last_reply_at, message_count, message_count_revision,
  companion_mode, companion_persona_id, memory_mode, purpose, origin_workspace_id,
  created_by, created_at, updated_at, archived_at, disconnected_at
`

const SELECT_FIELDS_WITH_E2E = `
  s.id, s.workspace_id, s.type, s.display_name, s.display_name_source, s.display_name_revision, s.display_name_updated_by_user_id, s.slug, s.description, s.description_json, s.visibility,
  s.parent_stream_id, s.parent_anchor_id, s.root_stream_id, s.reply_count, s.last_reply_at, s.message_count, s.message_count_revision,
  s.companion_mode, s.companion_persona_id, s.memory_mode, s.purpose, s.origin_workspace_id,
  s.created_by, s.created_at, s.updated_at, s.archived_at, s.disconnected_at,
  e.owner_user_key_id AS e2e_owner_user_key_id,
  e.name_ciphertext AS e2e_name_ciphertext,
  e.name_envelope AS e2e_name_envelope,
  (
    SELECT COALESCE(json_agg(json_build_object('kind', a.kind, 'actorId', a.actor_id, 'keyId', a.key_id) ORDER BY a.added_at), '[]'::json)
    FROM e2e_stream_actors a
    WHERE a.workspace_id = s.workspace_id AND a.stream_id = s.id
  ) AS e2e_actors
`

const FROM_STREAMS_WITH_E2E = `streams s LEFT JOIN e2e_streams e ON e.stream_id = s.id AND e.workspace_id = s.workspace_id`

interface MessageCountRow {
  id: string
  workspace_id: string
  root_stream_id: string | null
  access_visibility: string
  message_count: number | null
  message_count_revision: number
}

export interface MessageCountChange {
  streamId: string
  workspaceId: string
  rootStreamId: string | null
  accessVisibility: Visibility
  messageCount: number
  messageCountRevision: number
}

const MESSAGE_COUNT_RETURNING = `
  s.id, s.workspace_id, s.root_stream_id, s.message_count, s.message_count_revision,
  COALESCE((SELECT r.visibility FROM streams r WHERE r.workspace_id = s.workspace_id AND r.id = s.root_stream_id), s.visibility) AS access_visibility
`

function mapMessageCountRow(row: MessageCountRow | undefined): MessageCountChange | null {
  if (!row || row.message_count === null) return null
  return {
    streamId: row.id,
    workspaceId: row.workspace_id,
    rootStreamId: row.root_stream_id,
    accessVisibility: row.access_visibility as Visibility,
    messageCount: row.message_count,
    messageCountRevision: row.message_count_revision,
  }
}

const SELECT_FIELDS_ALIASED = SELECT_FIELDS.split(",")
  .map((field) => `s.${field.trim()}`)
  .join(", ")

function selectStreamsWithPreviewSql(workspaceId: string) {
  return sql`
    SELECT
      ${sql.raw(SELECT_FIELDS_ALIASED)},
      lm.author_id as last_message_author_id,
      lm.author_type as last_message_author_type,
      lm.content_json as last_message_content,
      lm.created_at as last_message_at,
      e.owner_user_key_id AS e2e_owner_user_key_id,
      e.name_ciphertext AS e2e_name_ciphertext,
      e.name_envelope AS e2e_name_envelope,
      (
        SELECT COALESCE(json_agg(json_build_object('kind', a.kind, 'actorId', a.actor_id, 'keyId', a.key_id) ORDER BY a.added_at), '[]'::json)
        FROM e2e_stream_actors a
        WHERE a.workspace_id = s.workspace_id AND a.stream_id = s.id
      ) AS e2e_actors
    FROM streams s
    LEFT JOIN LATERAL (
      SELECT m.author_id, m.author_type, m.content_json, m.created_at
      FROM messages m
      WHERE m.stream_id = s.id AND m.workspace_id = s.workspace_id AND m.deleted_at IS NULL
      ORDER BY m.sequence DESC
      LIMIT 1
    ) lm ON true
    LEFT JOIN e2e_streams e ON e.stream_id = s.id AND e.workspace_id = s.workspace_id
    WHERE s.workspace_id = ${workspaceId}
  `
}

function docSubtreeCte(workspaceId: string, docId: string, rootStreamId: string) {
  return composeSql`WITH RECURSIVE subtree AS (
    SELECT id FROM streams WHERE workspace_id = ${workspaceId} AND id = ${docId}
    UNION ALL
    SELECT s.id FROM streams s JOIN subtree t ON s.parent_stream_id = t.id
    WHERE s.workspace_id = ${workspaceId} AND s.root_stream_id = ${rootStreamId}
  )`
}

const purposeIsNull = (alias?: string) => `${alias ? `${alias}.` : ""}purpose IS NULL`

export const StreamRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<Stream | null> {
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS_WITH_E2E)} FROM ${sql.raw(FROM_STREAMS_WITH_E2E)} WHERE s.workspace_id = ${workspaceId} AND s.id = ${id}`
    )
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findByIdForShare(db: Querier, workspaceId: string, id: string): Promise<Stream | null> {
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS_WITH_E2E)} FROM ${sql.raw(FROM_STREAMS_WITH_E2E)} WHERE s.workspace_id = ${workspaceId} AND s.id = ${id} FOR SHARE OF s`
    )
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findByIdForUpdateBlocking(db: Querier, workspaceId: string, id: string): Promise<Stream | null> {
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)},
        (SELECT e.name_ciphertext FROM e2e_streams e WHERE e.stream_id = streams.id AND e.workspace_id = streams.workspace_id) AS e2e_name_ciphertext
        FROM streams WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`
    )
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findByIdsForUpdateBlocking(db: Querier, workspaceId: string, ids: readonly string[]): Promise<Stream[]> {
    const stableIds = [...new Set(ids)].sort()
    if (stableIds.length === 0) return []
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM streams
      WHERE workspace_id = ${workspaceId} AND id = ANY(${stableIds})
      ORDER BY id
      FOR UPDATE
    `)
    return result.rows.map(mapRowToStream)
  },

  async findByIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<Stream[]> {
    if (ids.length === 0) return []
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS_WITH_E2E)} FROM ${sql.raw(FROM_STREAMS_WITH_E2E)} WHERE s.workspace_id = ${workspaceId} AND s.id = ANY(${ids})`
    )
    return result.rows.map(mapRowToStream)
  },

  async findAgents(db: Querier, workspaceId: string, ids: readonly string[]): Promise<Map<string, StreamAgent>> {
    if (ids.length === 0) return new Map()
    const result = await db.query<{ root_stream_id: string; actor_id: string; model: string | null }>(sql`
      SELECT root_stream_id, actor_id, model FROM stream_active_actors
      WHERE workspace_id = ${workspaceId} AND root_stream_id = ANY(${ids as string[]}) AND actor_type = 'bot'
    `)
    return new Map(result.rows.map((row) => [row.root_stream_id, { agentBotId: row.actor_id, agentModel: row.model }]))
  },

  async filterEffectivelyActiveIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      SELECT s.id
      FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND s.id = ANY(${ids as string[]})
        AND NOT ${sql.raw(effectivelyArchivedSql("s"))}
    `)
    return result.rows.map((row) => row.id)
  },

  async isSharedCopy(db: Querier, workspaceId: string, streamId: string): Promise<boolean> {
    const result = await db.query<{ exists: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM streams
        WHERE workspace_id = ${workspaceId} AND id = ${streamId} AND origin_workspace_id IS NOT NULL
      ) AS exists
    `)
    return result.rows[0]?.exists ?? false
  },

  async syncCopiesDisconnected(db: Querier, roots: { workspaceId: string; streamId: string }[]): Promise<Stream[]> {
    if (roots.length === 0) return []
    const workspaceIds = roots.map((r) => r.workspaceId)
    const streamIds = roots.map((r) => r.streamId)
    await db.query(sql`
      SELECT s.id FROM streams s
      JOIN unnest(${workspaceIds}::text[], ${streamIds}::text[]) AS r(workspace_id, stream_id)
        ON s.workspace_id = r.workspace_id AND (s.id = r.stream_id OR s.root_stream_id = r.stream_id)
      WHERE s.origin_workspace_id IS NOT NULL
      ORDER BY s.id
      FOR UPDATE OF s
    `)
    const result = await db.query<StreamRow>(sql`
      WITH root AS (
        SELECT r.workspace_id, r.stream_id, EXISTS (
          SELECT 1 FROM stream_connections sc
          WHERE sc.workspace_id = r.workspace_id AND sc.stream_id = r.stream_id
            AND sc.role = 'partner' AND sc.state = 'active'
        ) AS connected
        FROM unnest(${workspaceIds}::text[], ${streamIds}::text[]) AS r(workspace_id, stream_id)
      )
      UPDATE streams s
      SET disconnected_at = CASE WHEN root.connected THEN NULL ELSE NOW() END, updated_at = NOW()
      FROM root
      WHERE s.workspace_id = root.workspace_id
        AND (s.id = root.stream_id OR s.root_stream_id = root.stream_id)
        AND s.origin_workspace_id IS NOT NULL
        AND (s.disconnected_at IS NULL) <> root.connected
      RETURNING ${sql.raw(SELECT_FIELDS_ALIASED)}
    `)
    return result.rows.map(mapRowToStream)
  },

  async findSharedCopyRefs(
    db: Querier,
    refs: { workspaceId: string; streamId: string }[]
  ): Promise<{ workspaceId: string; streamId: string }[]> {
    if (refs.length === 0) return []
    const result = await db.query<{ workspace_id: string; id: string }>(sql`
      SELECT s.workspace_id, s.id
      FROM unnest(${refs.map((ref) => ref.workspaceId)}::text[], ${refs.map((ref) => ref.streamId)}::text[])
        AS ref(workspace_id, stream_id)
      JOIN streams s ON s.workspace_id = ref.workspace_id AND s.id = ref.stream_id
      WHERE s.origin_workspace_id IS NOT NULL
    `)
    return result.rows.map((row) => ({ workspaceId: row.workspace_id, streamId: row.id }))
  },

  async isEffectivelyArchived(db: Querier, workspaceId: string, streamId: string): Promise<boolean> {
    return (await this.filterEffectivelyArchivedIds(db, workspaceId, [streamId])).length > 0
  },

  async filterEffectivelyArchivedIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      SELECT s.id
      FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND s.id = ANY(${ids as string[]})
        AND ${sql.raw(effectivelyArchivedSql("s"))}
    `)
    return result.rows.map((row) => row.id)
  },

  async findNearestArchivedAncestor(
    db: Querier,
    workspaceId: string,
    streamId: string
  ): Promise<{ streamId: string; archivedAt: Date } | null> {
    const result = await db.query<{ id: string; archived_at: Date }>(sql`
      WITH RECURSIVE chain AS (
        SELECT p.id, p.parent_stream_id, p.archived_at, 0 AS depth
        FROM streams s
        JOIN streams p ON p.id = s.parent_stream_id AND p.workspace_id = ${workspaceId}
        WHERE s.id = ${streamId} AND s.workspace_id = ${workspaceId}
        UNION ALL
        SELECT p.id, p.parent_stream_id, p.archived_at, c.depth + 1
        FROM chain c
        JOIN streams p ON p.id = c.parent_stream_id AND p.workspace_id = ${workspaceId}
        WHERE c.depth < ${MAX_STREAM_CHAIN_DEPTH}
      )
      SELECT id, archived_at FROM chain
      WHERE archived_at IS NOT NULL
      ORDER BY depth
      LIMIT 1
    `)
    const row = result.rows[0]
    return row ? { streamId: row.id, archivedAt: row.archived_at } : null
  },

  async listAncestorChainIds(db: Querier, workspaceId: string, ids: readonly string[]): Promise<string[]> {
    if (ids.length === 0) return []
    const result = await db.query<{ id: string }>(sql`
      WITH RECURSIVE chain AS (
        SELECT id, parent_stream_id, root_stream_id, 0 AS depth
        FROM streams
        WHERE workspace_id = ${workspaceId} AND id = ANY(${ids as string[]})
        UNION ALL
        SELECT p.id, p.parent_stream_id, p.root_stream_id, c.depth + 1
        FROM chain c
        JOIN streams p ON p.id = c.parent_stream_id AND p.workspace_id = ${workspaceId}
        WHERE c.depth < ${MAX_STREAM_CHAIN_DEPTH}
      )
      SELECT DISTINCT x.id
      FROM chain, LATERAL (VALUES (chain.id), (chain.root_stream_id)) AS x(id)
      WHERE x.id IS NOT NULL
    `)
    return result.rows.map((row) => row.id)
  },

  async findNearestDocAncestor(db: Querier, workspaceId: string, streamId: string): Promise<string | null> {
    const result = await db.query<{ id: string }>(sql`
      WITH RECURSIVE chain AS (
        SELECT id, type, parent_stream_id, root_stream_id, 0 AS depth
        FROM streams
        WHERE workspace_id = ${workspaceId} AND id = ${streamId}
        UNION ALL
        SELECT p.id, p.type, p.parent_stream_id, p.root_stream_id, c.depth + 1
        FROM chain c
        JOIN streams p ON p.id = c.parent_stream_id AND p.workspace_id = ${workspaceId}
        WHERE c.depth < ${MAX_STREAM_CHAIN_DEPTH}
          AND c.id <> CASE WHEN c.root_stream_id IS NULL THEN c.id ELSE c.root_stream_id END
      )
      SELECT id FROM chain WHERE type = ${StreamTypes.DOC}
      ORDER BY depth LIMIT 1
    `)
    return result.rows[0]?.id ?? null
  },

  async listSelfAndDescendantIds(db: Querier, workspaceId: string, streamId: string): Promise<string[]> {
    const result = await db.query<{ id: string }>(sql`
      WITH RECURSIVE subtree AS (
        SELECT id FROM streams WHERE workspace_id = ${workspaceId} AND id = ${streamId}
        UNION ALL
        SELECT s.id FROM streams s JOIN subtree t ON s.parent_stream_id = t.id WHERE s.workspace_id = ${workspaceId}
      )
      SELECT id FROM subtree
    `)
    return result.rows.map((row) => row.id)
  },

  async listDocSubtreeIds(db: Querier, workspaceId: string, docId: string, rootStreamId: string): Promise<string[]> {
    const result = await db.query<{ id: string }>(
      composeSql`
      -- threa:cross-workspace cte:subtree -- subtree is the docSubtreeCte fragment, pinned there
      ${docSubtreeCte(workspaceId, docId, rootStreamId)}
      SELECT id FROM subtree
    `
    )
    return result.rows.map((row) => row.id)
  },

  async moveDocSubtree(
    db: Querier,
    params: {
      workspaceId: string
      docId: string
      fromRootStreamId: string
      parentStreamId: string | null
      root: Pick<Stream, "id" | "visibility" | "memoryMode">
      threadCompanion: { companionMode: CompanionMode; companionPersonaId: string | null }
    }
  ): Promise<string[]> {
    const { companionMode, companionPersonaId } = params.threadCompanion
    const result = await db.query<{ id: string }>(
      composeSql`
      -- threa:cross-workspace cte:subtree -- subtree is the docSubtreeCte fragment, pinned there
      ${docSubtreeCte(params.workspaceId, params.docId, params.fromRootStreamId)}
      UPDATE streams s
      SET parent_stream_id = CASE WHEN s.id = ${params.docId} THEN ${params.parentStreamId}::text ELSE s.parent_stream_id END,
        root_stream_id = CASE WHEN s.id = ${params.root.id} THEN NULL ELSE ${params.root.id}::text END,
        visibility = ${params.root.visibility},
        memory_mode = ${params.root.memoryMode},
        companion_mode = CASE WHEN s.type = ${StreamTypes.THREAD} THEN ${companionMode} ELSE s.companion_mode END,
        companion_persona_id = CASE WHEN s.type = ${StreamTypes.THREAD} THEN ${companionPersonaId}::text ELSE s.companion_persona_id END,
        updated_at = NOW()
      FROM subtree
      WHERE s.workspace_id = ${params.workspaceId} AND s.id = subtree.id
      RETURNING s.id
    `
    )
    return result.rows.map((row) => row.id)
  },

  async listThreadsByRoot(db: Querier, workspaceId: string, rootStreamId: string): Promise<Stream[]> {
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
      WHERE workspace_id = ${workspaceId} AND root_stream_id = ${rootStreamId} AND type = ${StreamTypes.THREAD}
    `)
    return result.rows.map(mapRowToStream)
  },

  async listArchivalCascadeIds(db: Querier, workspaceId: string, streamId: string): Promise<string[]> {
    const result = await db.query<{ id: string }>(sql`
      WITH RECURSIVE subtree AS (
        SELECT id FROM streams WHERE id = ${streamId} AND workspace_id = ${workspaceId}
        UNION ALL
        SELECT s.id
        FROM streams s
        JOIN subtree t ON s.parent_stream_id = t.id
        WHERE s.workspace_id = ${workspaceId} AND s.archived_at IS NULL
      )
      SELECT id FROM subtree WHERE id != ${streamId}
    `)
    return result.rows.map((row) => row.id)
  },

  async listByIds(
    db: Querier,
    workspaceId: string,
    ids: string[],
    filters?: {
      types?: StreamType[]
      parentStreamId?: string
      query?: string
      limit?: number
      cursorCreatedAt?: Date
      cursorId?: string
      includeArchived?: boolean
    }
  ): Promise<Stream[]> {
    if (ids.length === 0) return []

    const limit = filters?.limit ?? 50
    const conditions = [`s.id = ANY($2)`, purposeIsNull("s")]
    if (!filters?.includeArchived) conditions.push(`NOT ${effectivelyArchivedSql("s")}`)
    const values: unknown[] = [workspaceId, ids]
    let paramIndex = 3

    if (filters?.types?.length) {
      conditions.push(`s.type = ANY($${paramIndex++})`)
      values.push(filters.types)
    }
    if (filters?.parentStreamId) {
      conditions.push(`s.parent_stream_id = $${paramIndex++}`)
      values.push(filters.parentStreamId)
    }
    if (filters?.query) {
      const pattern = `%${escapeLikePattern(filters.query)}%`
      conditions.push(`(s.display_name ILIKE $${paramIndex} ESCAPE '\\' OR s.slug ILIKE $${paramIndex} ESCAPE '\\')`)
      paramIndex++
      values.push(pattern)
    }
    if (filters?.cursorCreatedAt && filters?.cursorId) {
      conditions.push(`(date_trunc('milliseconds', s.created_at), s.id) < ($${paramIndex}, $${paramIndex + 1})`)
      values.push(filters.cursorCreatedAt, filters.cursorId)
      paramIndex += 2
    }
    values.push(limit)

    const result = await db.query<StreamRow>(
      `SELECT ${SELECT_FIELDS_WITH_E2E} FROM ${FROM_STREAMS_WITH_E2E}
        WHERE s.workspace_id = $1 AND ${conditions.join(" AND ")}
        ORDER BY date_trunc('milliseconds', s.created_at) DESC, s.id DESC
        LIMIT $${paramIndex}`,
      values
    )
    return result.rows.map(mapRowToStream)
  },

  async findBySlug(db: Querier, workspaceId: string, slug: string): Promise<Stream | null> {
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
          WHERE workspace_id = ${workspaceId} AND LOWER(slug) = LOWER(${slug})
          LIMIT 1`
    )
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findBySlugs(db: Querier, workspaceId: string, slugs: string[]): Promise<Stream[]> {
    if (slugs.length === 0) return []
    const lowered = slugs.map((slug) => slug.toLowerCase())
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
          WHERE workspace_id = ${workspaceId} AND LOWER(slug) = ANY(${lowered})`
    )
    return result.rows.map(mapRowToStream)
  },

  async findByUniquenessKey(db: Querier, workspaceId: string, uniquenessKey: string): Promise<Stream | null> {
    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
          WHERE workspace_id = ${workspaceId} AND uniqueness_key = ${uniquenessKey}
          LIMIT 1`
    )
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async listDmPeersForMember(
    db: Querier,
    workspaceId: string,
    userId: string,
    options?: { streamIds?: string[]; archiveStatus?: ArchiveStatus[] }
  ): Promise<DmPeer[]> {
    const scopedStreamIds = options?.streamIds
    const hasStreamScope = scopedStreamIds !== undefined
    if (hasStreamScope && scopedStreamIds.length === 0) {
      return []
    }
    const { includeActive, includeArchived } = parseArchiveStatusFilter(options?.archiveStatus)

    // eslint-disable-next-line threa/stream-members-is-not-access -- membership, not access: a DM's peers are its members
    const result = await db.query<{ stream_id: string; member_id: string }>(sql`
      WITH dm_members AS (
        SELECT
          sm.stream_id,
          array_agg(DISTINCT sm.member_id ORDER BY sm.member_id) AS member_ids
        FROM stream_members sm
        JOIN streams s ON s.id = sm.stream_id AND sm.workspace_id = s.workspace_id
        WHERE s.workspace_id = ${workspaceId}
          AND s.type = 'dm'
          AND ((${includeActive} AND s.archived_at IS NULL) OR (${includeArchived} AND s.archived_at IS NOT NULL))
          AND (${!hasStreamScope} OR s.id = ANY(${scopedStreamIds ?? []}))
        GROUP BY sm.stream_id
        HAVING COUNT(DISTINCT sm.member_id) = 2
          AND bool_or(sm.member_id = ${userId})
      )
      SELECT
        stream_id,
        CASE
          WHEN member_ids[1] = ${userId} THEN member_ids[2]
          ELSE member_ids[1]
        END AS member_id
      FROM dm_members
    `)

    return result.rows.map((row) => ({
      userId: row.member_id,
      streamId: row.stream_id,
    }))
  },

  async list(
    db: Querier,
    workspaceId: string,
    filters?: {
      types?: StreamType[]
      parentStreamId?: string
      viewerUserId?: string
      archiveStatus?: ArchiveStatus[]
    }
  ): Promise<Stream[]> {
    const types = filters?.types
    const parentStreamId = filters?.parentStreamId
    const viewerUserId = filters?.viewerUserId
    const archiveStatus = filters?.archiveStatus

    const archiveCondition = sql.raw(archiveStatusSql("s", archiveStatus))

    if (parentStreamId) {
      const children = sql`SELECT ${sql.raw(SELECT_FIELDS_ALIASED)} FROM streams s
            WHERE s.workspace_id = ${workspaceId}
              AND s.parent_stream_id = ${parentStreamId}`
      const typeCondition = types && types.length > 0 ? sql`AND s.type = ANY(${types})` : composeSql``
      const rest = sql`AND ${archiveCondition}
              AND ${sql.raw(purposeIsNull("s"))}
            ORDER BY s.created_at DESC`
      const result = await db.query<StreamRow>(composeSql`${children} ${typeCondition} ${rest}`)
      return result.rows.map(mapRowToStream)
    }

    if (viewerUserId !== undefined) {
      const selectStreams = sql`SELECT ${sql.raw(SELECT_FIELDS_ALIASED)} FROM streams s WHERE s.workspace_id = ${workspaceId}`
      const archived = sql`${archiveCondition}`
      const unpurposed = sql`${sql.raw(purposeIsNull("s"))}`
      const readable = streamAccessPredicateSql(workspaceId, viewerUserId, "s.id")

      if (types && types.length > 0) {
        const result = await db.query<StreamRow>(
          composeSql`${selectStreams}
                AND s.type = ANY(${types})
                AND ${archived}
                AND ${readable}
                AND ${unpurposed}
              ORDER BY s.created_at DESC`
        )
        return result.rows.map(mapRowToStream)
      }

      const result = await db.query<StreamRow>(
        composeSql`${selectStreams}
              AND ${archived}
              AND ${readable}
              AND ${unpurposed}
            ORDER BY s.created_at DESC`
      )
      return result.rows.map(mapRowToStream)
    }

    if (types && types.length > 0) {
      const result = await db.query<StreamRow>(
        sql`SELECT ${sql.raw(SELECT_FIELDS_ALIASED)} FROM streams s
            WHERE s.workspace_id = ${workspaceId}
              AND s.type = ANY(${types})
              AND ${archiveCondition}
              AND ${sql.raw(purposeIsNull("s"))}
            ORDER BY s.created_at DESC`
      )
      return result.rows.map(mapRowToStream)
    }

    const result = await db.query<StreamRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS_ALIASED)} FROM streams s
          WHERE s.workspace_id = ${workspaceId}
            AND ${archiveCondition}
            AND ${sql.raw(purposeIsNull("s"))}
          ORDER BY s.created_at DESC`
    )
    return result.rows.map(mapRowToStream)
  },

  async listWithPreviews(
    db: Querier,
    workspaceId: string,
    filters?: {
      types?: StreamType[]
      viewerUserId?: string
      archiveStatus?: ArchiveStatus[]
    }
  ): Promise<StreamWithPreview[]> {
    const types = filters?.types
    const viewerUserId = filters?.viewerUserId
    const archiveStatus = filters?.archiveStatus

    const archiveCondition = sql`${sql.raw(archiveStatusSql("s", archiveStatus))}`
    const excludePurposedStreams = sql`${sql.raw(`AND ${purposeIsNull("s")}`)}`

    if (viewerUserId !== undefined) {
      const readable = streamAccessPredicateSql(workspaceId, viewerUserId, "s.id")

      if (types && types.length > 0) {
        const result = await db.query<StreamWithPreviewRow>(
          composeSql`${selectStreamsWithPreviewSql(workspaceId)}
              AND s.type = ANY(${types})
              AND ${archiveCondition}
              AND ${readable}
              ${excludePurposedStreams}
              ORDER BY COALESCE(lm.created_at, s.created_at) DESC`
        )
        return result.rows.map(mapRowToStreamWithPreview)
      }

      const result = await db.query<StreamWithPreviewRow>(
        composeSql`${selectStreamsWithPreviewSql(workspaceId)}
            AND ${archiveCondition}
            AND ${readable}
            ${excludePurposedStreams}
            ORDER BY COALESCE(lm.created_at, s.created_at) DESC`
      )
      return result.rows.map(mapRowToStreamWithPreview)
    }

    if (types && types.length > 0) {
      const result = await db.query<StreamWithPreviewRow>(
        composeSql`${selectStreamsWithPreviewSql(workspaceId)}
            AND s.type = ANY(${types})
            AND ${archiveCondition}
            ${excludePurposedStreams}
            ORDER BY COALESCE(lm.created_at, s.created_at) DESC`
      )
      return result.rows.map(mapRowToStreamWithPreview)
    }

    const result = await db.query<StreamWithPreviewRow>(
      composeSql`${selectStreamsWithPreviewSql(workspaceId)}
          AND ${archiveCondition}
          ${excludePurposedStreams}
          ORDER BY COALESCE(lm.created_at, s.created_at) DESC`
    )
    return result.rows.map(mapRowToStreamWithPreview)
  },

  async listArchivedStreams(db: Querier, workspaceId: string, userId: string): Promise<Stream[]> {
    const selectStreams = sql`SELECT ${sql.raw(SELECT_FIELDS_WITH_E2E)} FROM ${sql.raw(FROM_STREAMS_WITH_E2E)}
      WHERE s.workspace_id = ${workspaceId}`
    const unpurposed = sql`${sql.raw(purposeIsNull("s"))}`
    const result = await db.query<StreamRow>(
      composeSql`${selectStreams}
            AND s.archived_at IS NOT NULL
            AND ${streamAccessPredicateSql(workspaceId, userId, "s.id")}
            AND ${unpurposed}
          ORDER BY s.archived_at DESC`
    )
    return result.rows.map(mapRowToStream)
  },

  async insert(db: Querier, params: InsertStreamParams): Promise<Stream> {
    const result = await db.query<StreamRow>(sql`
      INSERT INTO streams (
        id, workspace_id, type, display_name, display_name_source, display_name_revision, display_name_updated_by_user_id, slug, description, description_json, visibility,
        parent_stream_id, parent_anchor_id, root_stream_id,
        companion_mode, companion_persona_id, memory_mode, purpose, origin_workspace_id, uniqueness_key, created_by
      ) VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.type},
        ${params.displayName ?? null},
        ${params.displayName === undefined ? null : (params.displayNameSource ?? TitleSources.EXPLICIT)},
        ${params.displayName === undefined ? 0 : 1},
        ${params.displayNameUpdatedByUserId ?? null},
        ${params.slug ?? null},
        ${params.description ?? null},
        ${params.descriptionJson ? JSON.stringify(params.descriptionJson) : null},
        ${params.visibility ?? "private"},
        ${params.parentStreamId ?? null},
        ${params.parentAnchorId ?? null},
        ${params.rootStreamId ?? null},
        ${params.companionMode ?? "off"},
        ${params.companionPersonaId ?? null},
        ${params.memoryMode ?? "auto"},
        ${params.purpose ?? null},
        ${params.originWorkspaceId ?? null},
        ${params.uniquenessKey ?? null},
        ${params.createdBy}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToStream(result.rows[0])
  },

  async insertOrFindByUniquenessKey(
    db: Querier,
    params: Omit<InsertStreamParams, "originWorkspaceId"> & { uniquenessKey: string }
  ): Promise<{ stream: Stream; created: boolean }> {
    const insertResult = await db.query<StreamRow>(sql`
      INSERT INTO streams (
        id, workspace_id, type, display_name, display_name_source, display_name_revision, display_name_updated_by_user_id, slug, description, description_json, visibility,
        parent_stream_id, parent_anchor_id, root_stream_id,
        companion_mode, companion_persona_id, memory_mode, purpose, uniqueness_key, created_by
      ) VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.type},
        ${params.displayName ?? null},
        ${params.displayName === undefined ? null : (params.displayNameSource ?? TitleSources.EXPLICIT)},
        ${params.displayName === undefined ? 0 : 1},
        ${params.displayNameUpdatedByUserId ?? null},
        ${params.slug ?? null},
        ${params.description ?? null},
        ${params.descriptionJson ? JSON.stringify(params.descriptionJson) : null},
        ${params.visibility ?? "private"},
        ${params.parentStreamId ?? null},
        ${params.parentAnchorId ?? null},
        ${params.rootStreamId ?? null},
        ${params.companionMode ?? "off"},
        ${params.companionPersonaId ?? null},
        ${params.memoryMode ?? "auto"},
        ${params.purpose ?? null},
        ${params.uniquenessKey},
        ${params.createdBy}
      )
      ON CONFLICT (workspace_id, uniqueness_key)
        WHERE uniqueness_key IS NOT NULL
      DO NOTHING
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)

    if (insertResult.rows.length > 0) {
      return { stream: mapRowToStream(insertResult.rows[0]), created: true }
    }

    const existing = await this.findByUniquenessKey(db, params.workspaceId, params.uniquenessKey)
    if (!existing) {
      throw new Error("Stream uniqueness conflict but existing stream not found")
    }
    return { stream: existing, created: false }
  },

  async insertThreadOrFind(
    db: Querier,
    params: Omit<InsertStreamParams, "originWorkspaceId">
  ): Promise<{ stream: Stream; created: boolean }> {
    const anchorId = params.parentAnchorId ?? null
    if (!params.parentStreamId || !anchorId) {
      throw new Error("parentStreamId and parentAnchorId are required for thread creation")
    }
    const insertResult = await db.query<StreamRow>(sql`
      INSERT INTO streams (
        id, workspace_id, type, display_name, display_name_source, display_name_revision, display_name_updated_by_user_id, slug, description, visibility,
        parent_stream_id, parent_anchor_id, root_stream_id,
        companion_mode, companion_persona_id, memory_mode, uniqueness_key, created_by
      ) VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.type},
        ${params.displayName ?? null},
        ${params.displayName === undefined ? null : (params.displayNameSource ?? TitleSources.EXPLICIT)},
        ${params.displayName === undefined ? 0 : 1},
        ${params.displayNameUpdatedByUserId ?? null},
        ${params.slug ?? null},
        ${params.description ?? null},
        ${params.visibility ?? "private"},
        ${params.parentStreamId ?? null},
        ${anchorId},
        ${params.rootStreamId ?? null},
        ${params.companionMode ?? "off"},
        ${params.companionPersonaId ?? null},
        ${params.memoryMode ?? "auto"},
        ${params.uniquenessKey ?? null},
        ${params.createdBy}
      )
      ON CONFLICT (workspace_id, parent_stream_id, parent_anchor_id) WHERE parent_anchor_id IS NOT NULL AND type = 'thread' DO NOTHING
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)

    if (insertResult.rows.length > 0) {
      return { stream: mapRowToStream(insertResult.rows[0]), created: true }
    }

    const existing = await this.findByAnchor(db, params.workspaceId, params.parentStreamId, anchorId)
    if (!existing) {
      throw new Error("Thread creation conflict but existing thread not found")
    }
    return { stream: existing, created: false }
  },

  async update(db: Querier, workspaceId: string, id: string, params: UpdateStreamParams): Promise<Stream | null> {
    const sets: string[] = []
    const values: unknown[] = []
    let paramIndex = 1

    if (params.slug !== undefined) {
      sets.push(`slug = $${paramIndex++}`)
      values.push(params.slug)
    }
    if (params.description !== undefined) {
      sets.push(`description = $${paramIndex++}`)
      values.push(params.description)
    }
    if (params.descriptionJson !== undefined) {
      sets.push(`description_json = $${paramIndex++}`)
      values.push(params.descriptionJson === null ? null : JSON.stringify(params.descriptionJson))
    }
    if (params.visibility !== undefined) {
      sets.push(`visibility = $${paramIndex++}`)
      values.push(params.visibility)
    }
    if (params.companionMode !== undefined) {
      sets.push(`companion_mode = $${paramIndex++}`)
      values.push(params.companionMode)
    }
    if (params.companionPersonaId !== undefined) {
      sets.push(`companion_persona_id = $${paramIndex++}`)
      values.push(params.companionPersonaId)
    }
    if (params.memoryMode !== undefined) {
      sets.push(`memory_mode = $${paramIndex++}`)
      values.push(params.memoryMode)
    }
    if (params.archivedAt !== undefined) {
      sets.push(`archived_at = $${paramIndex++}`)
      values.push(params.archivedAt)
    }

    if (sets.length === 0) return this.findById(db, workspaceId, id)

    sets.push(`updated_at = NOW()`)
    values.push(workspaceId, id)

    const query = `
      UPDATE streams SET ${sets.join(", ")}
      WHERE workspace_id = $${paramIndex} AND id = $${paramIndex + 1}
      RETURNING ${SELECT_FIELDS}
    `
    const result = await db.query<StreamRow>(query, values)
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async updateDisplayName(
    db: Querier,
    params: {
      workspaceId: string
      streamId: string
      displayName: string | null
      source: TitleSource
      updatedByUserId?: string | null
      expectedRevision?: number
      expectedSource?: TitleSource | null
    }
  ): Promise<Stream | null> {
    const result = await db.query<StreamRow>(sql`
      UPDATE streams SET
        display_name = ${params.displayName},
        display_name_source = ${params.source},
        display_name_revision = display_name_revision + 1,
        display_name_updated_by_user_id = ${params.updatedByUserId ?? null},
        updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId} AND id = ${params.streamId}
        AND (${params.expectedRevision === undefined} OR display_name_revision = ${params.expectedRevision ?? 0})
        AND (${params.expectedSource === undefined} OR COALESCE(
          display_name_source,
          CASE WHEN display_name IS NOT NULL OR EXISTS (
            SELECT 1 FROM e2e_streams e
            WHERE e.workspace_id = streams.workspace_id
              AND e.stream_id = streams.id
              AND e.name_ciphertext IS NOT NULL
          ) THEN ${TitleSources.LEGACY} END
        ) IS NOT DISTINCT FROM ${params.expectedSource ?? null}
        )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async slugExistsInWorkspace(
    db: Querier,
    workspaceId: string,
    slug: string,
    exceptStreamId: string | null = null
  ): Promise<boolean> {
    const result = await db.query(sql`
      SELECT 1 FROM streams
      WHERE workspace_id = ${workspaceId} AND slug = ${slug}
        AND id IS DISTINCT FROM ${exceptStreamId}
    `)
    return result.rows.length > 0
  },

  async insertSystemStream(
    db: Querier,
    params: { id: string; workspaceId: string; createdBy: string }
  ): Promise<Stream> {
    const result = await db.query<StreamRow>(sql`
      INSERT INTO streams (
        id, workspace_id, type, display_name, display_name_source, display_name_revision, display_name_updated_by_user_id, visibility,
        companion_mode, created_by
      ) VALUES (
        ${params.id},
        ${params.workspaceId},
        ${"system"},
        ${"Threa"},
        ${TitleSources.EXPLICIT},
        ${1},
        ${null},
        ${"private"},
        ${"off"},
        ${params.createdBy}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)

    return mapRowToStream(result.rows[0])
  },

  async findByTypeAndOwner(
    db: Querier,
    workspaceId: string,
    type: StreamType,
    createdBy: string
  ): Promise<Stream | null> {
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
      WHERE workspace_id = ${workspaceId} AND type = ${type} AND created_by = ${createdBy}
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findByAnchor(
    db: Querier,
    workspaceId: string,
    parentStreamId: string,
    parentAnchorId: string
  ): Promise<Stream | null> {
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM streams
      WHERE workspace_id = ${workspaceId}
        AND parent_stream_id = ${parentStreamId}
        AND parent_anchor_id = ${parentAnchorId}
        AND type = 'thread'
    `)
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async findThreadsForMessageIds(
    db: Querier,
    workspaceId: string,
    parentStreamId: string,
    messageIds: string[]
  ): Promise<Map<string, string>> {
    if (messageIds.length === 0) return new Map()
    const result = await db.query<{ anchor_id: string; id: string }>(sql`
      SELECT parent_anchor_id AS anchor_id, id FROM streams
      WHERE workspace_id = ${workspaceId}
        AND parent_stream_id = ${parentStreamId}
        AND parent_anchor_id = ANY(${messageIds})
        AND type = 'thread'
    `)
    const map = new Map<string, string>()
    for (const row of result.rows) {
      map.set(row.anchor_id, row.id)
    }
    return map
  },

  async moveChildThreadsToParent(
    db: Querier,
    params: {
      workspaceId: string
      sourceParentStreamId: string
      destinationParentStreamId: string
      parentMessageIds: string[]
    }
  ): Promise<void> {
    if (params.parentMessageIds.length === 0) return

    await db.query(sql`
      UPDATE streams
      SET parent_stream_id = ${params.destinationParentStreamId}, updated_at = NOW()
      WHERE workspace_id = ${params.workspaceId}
        AND parent_stream_id = ${params.sourceParentStreamId}
        AND parent_anchor_id = ANY(${params.parentMessageIds})
        AND type = 'thread'
    `)
  },

  async findThreadsWithReplyCounts(
    db: Querier,
    workspaceId: string,
    parentStreamId: string | string[],
    anchorIds?: string[]
  ): Promise<Map<string, { threadId: string; replyCount: number }>> {
    if (anchorIds !== undefined && anchorIds.length === 0) {
      return new Map<string, { threadId: string; replyCount: number }>()
    }
    const result = await db.query<{ anchor_id: string; id: string; reply_count: number }>(sql`
      SELECT
        s.parent_anchor_id AS anchor_id,
        s.id,
        s.reply_count
      FROM streams s
      WHERE s.workspace_id = ${workspaceId}
        AND s.parent_stream_id = ANY(${Array.isArray(parentStreamId) ? parentStreamId : [parentStreamId]})
        AND s.type = 'thread'
        AND s.parent_anchor_id IS NOT NULL
        AND (${anchorIds === undefined} OR s.parent_anchor_id = ANY(${anchorIds ?? []}))
    `)
    const map = new Map<string, { threadId: string; replyCount: number }>()
    for (const row of result.rows) {
      map.set(row.anchor_id, {
        threadId: row.id,
        replyCount: row.reply_count,
      })
    }
    return map
  },

  async bumpThreadReplyCount(
    db: Querier,
    workspaceId: string,
    threadId: string,
    delta: number
  ): Promise<Stream | null> {
    const result = await db.query<StreamRow>(sql`
      UPDATE streams
      SET reply_count = GREATEST(0, reply_count + ${delta}),
          last_reply_at = (
            SELECT MAX(created_at) FROM messages
            WHERE workspace_id = ${workspaceId} AND stream_id = ${threadId} AND deleted_at IS NULL
          ),
          updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ${threadId} AND type = 'thread'
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRowToStream(result.rows[0]) : null
  },

  async adjustMessageCount(
    db: Querier,
    workspaceId: string,
    streamId: string,
    delta: number
  ): Promise<MessageCountChange | null> {
    const result = await db.query<MessageCountRow>(sql`
      UPDATE streams s
      SET message_count = CASE WHEN s.message_count IS NOT NULL THEN GREATEST(0, s.message_count + ${delta}) END,
          message_count_revision = s.message_count_revision + 1
      WHERE s.workspace_id = ${workspaceId} AND s.id = ${streamId}
      RETURNING ${sql.raw(MESSAGE_COUNT_RETURNING)}
    `)
    return mapMessageCountRow(result.rows[0])
  },

  async recountMessages(db: Querier, workspaceId: string, streamId: string): Promise<MessageCountChange | null> {
    const result = await db.query<MessageCountRow>(sql`
      WITH live AS (
        SELECT count(*)::int AS n FROM messages
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND deleted_at IS NULL
      )
      UPDATE streams s
      SET message_count = live.n,
          message_count_revision = s.message_count_revision + 1
      FROM live
      WHERE s.workspace_id = ${workspaceId} AND s.id = ${streamId} AND s.message_count IS DISTINCT FROM live.n
      RETURNING ${sql.raw(MESSAGE_COUNT_RETURNING)}
    `)
    return mapMessageCountRow(result.rows[0])
  },

  async findThreadSummaries(
    db: Querier,
    workspaceId: string,
    parentStreamId: string | string[],
    anchorIds?: string[]
  ): Promise<Map<string, ThreadSummary>> {
    if (anchorIds !== undefined && anchorIds.length === 0) {
      return new Map<string, ThreadSummary>()
    }
    const result = await db.query<ThreadSummaryRow>(sql`
      WITH thread_messages AS (
        SELECT
          s.parent_anchor_id AS anchor_id,
          m.id,
          m.author_id,
          m.author_type,
          m.content_markdown,
          m.created_at,
          s.archived_at
        FROM streams s
        JOIN messages m ON m.stream_id = s.id AND m.workspace_id = s.workspace_id
        WHERE s.workspace_id = ${workspaceId}
          AND s.parent_stream_id = ANY(${Array.isArray(parentStreamId) ? parentStreamId : [parentStreamId]})
          AND s.type = 'thread'
          AND s.parent_anchor_id IS NOT NULL
          AND m.deleted_at IS NULL
          AND (${anchorIds === undefined} OR s.parent_anchor_id = ANY(${anchorIds ?? []}))
      ),
      latest AS (
        SELECT DISTINCT ON (anchor_id)
          anchor_id, id, author_id, author_type, content_markdown, created_at, archived_at
        FROM thread_messages
        ORDER BY anchor_id, created_at DESC, id DESC
      ),
      participants_distinct AS (
        -- Pick the earliest reply row per (anchor, author) so first_reply_at
        -- and first_reply_id come from the same row. Independent MIN()s could
        -- pair an early timestamp with a later id from the same author and
        -- destabilize the (first_reply_at, first_reply_id) tie-break.
        SELECT DISTINCT ON (anchor_id, author_id, author_type)
          anchor_id,
          author_id,
          author_type,
          created_at AS first_reply_at,
          id AS first_reply_id
        FROM thread_messages
        ORDER BY anchor_id, author_id, author_type, created_at ASC, id ASC
      ),
      participants AS (
        SELECT
          anchor_id,
          (ARRAY_AGG(author_id ORDER BY first_reply_at, first_reply_id))[1:3] AS author_ids,
          (ARRAY_AGG(author_type ORDER BY first_reply_at, first_reply_id))[1:3] AS author_types
        FROM participants_distinct
        GROUP BY anchor_id
      )
      SELECT
        l.anchor_id,
        l.id AS latest_message_id,
        l.author_id AS latest_author_id,
        l.author_type AS latest_author_type,
        l.content_markdown AS latest_content_markdown,
        l.created_at AS last_reply_at,
        COALESCE(p.author_ids, ARRAY[]::TEXT[]) AS participant_ids,
        COALESCE(p.author_types, ARRAY[]::TEXT[]) AS participant_types,
        l.archived_at
      FROM latest l
      LEFT JOIN participants p USING (anchor_id)
    `)

    const map = new Map<string, ThreadSummary>()
    for (const row of result.rows) {
      map.set(row.anchor_id, threadSummaryFromRow(row))
    }
    return map
  },

  async findThreadSummaryByParentMessage(
    db: Querier,
    workspaceId: string,
    parentStreamId: string,
    anchorId: string
  ): Promise<ThreadSummary | null> {
    const result = await db.query<ThreadSummaryRow>(sql`
      WITH thread_messages AS (
        SELECT
          s.parent_anchor_id AS anchor_id,
          m.id,
          m.author_id,
          m.author_type,
          m.content_markdown,
          m.created_at,
          s.archived_at
        FROM streams s
        JOIN messages m ON m.stream_id = s.id AND m.workspace_id = s.workspace_id
        WHERE s.workspace_id = ${workspaceId}
          AND s.parent_stream_id = ${parentStreamId}
          AND s.parent_anchor_id = ${anchorId}
          AND s.type = 'thread'
          AND m.deleted_at IS NULL
      ),
      participants_distinct AS (
        -- Same DISTINCT ON pattern as findThreadSummaries — keep the SQL in
        -- sync so single-parent and batch results agree on participant order.
        SELECT DISTINCT ON (author_id, author_type)
          author_id,
          author_type,
          created_at AS first_reply_at,
          id AS first_reply_id
        FROM thread_messages
        ORDER BY author_id, author_type, created_at ASC, id ASC
      ),
      participants AS (
        SELECT
          (ARRAY_AGG(author_id ORDER BY first_reply_at, first_reply_id))[1:3] AS author_ids,
          (ARRAY_AGG(author_type ORDER BY first_reply_at, first_reply_id))[1:3] AS author_types
        FROM participants_distinct
      )
      SELECT
        l.anchor_id,
        l.id AS latest_message_id,
        l.author_id AS latest_author_id,
        l.author_type AS latest_author_type,
        l.content_markdown AS latest_content_markdown,
        l.created_at AS last_reply_at,
        COALESCE((SELECT author_ids FROM participants), ARRAY[]::TEXT[]) AS participant_ids,
        COALESCE((SELECT author_types FROM participants), ARRAY[]::TEXT[]) AS participant_types,
        l.archived_at
      FROM thread_messages l
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT 1
    `)

    if (result.rows.length === 0) return null
    return threadSummaryFromRow(result.rows[0])
  },

  async searchByName(
    db: Querier,
    params: {
      workspaceId: string
      streamIds: string[]
      query: string
      types?: StreamType[]
      archiveStatus: ArchiveStatus[]
      limit?: number
    }
  ): Promise<Stream[]> {
    const { workspaceId, streamIds, query, types, archiveStatus, limit = 10 } = params
    if (streamIds.length === 0) return []

    const typeFilter = types && types.length > 0 ? types : null
    const archiveCondition = sql.raw(archiveStatusSql("streams", archiveStatus, { archivedIncludesSealed: true }))

    const pattern = `%${query}%`
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)},
        GREATEST(
          COALESCE(similarity(display_name, ${query}), 0),
          COALESCE(similarity(slug, ${query}), 0)
        ) AS sim_score
      FROM streams
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${streamIds})
        AND (${typeFilter}::text[] IS NULL OR type = ANY(${typeFilter}::text[]))
        AND ${sql.raw(purposeIsNull())}
        AND ${archiveCondition}
        AND (
          display_name % ${query}
          OR slug % ${query}
          OR display_name ILIKE ${pattern}
          OR slug ILIKE ${pattern}
        )
      ORDER BY sim_score DESC, display_name NULLS LAST
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToStream)
  },

  async listRecentlyActive(
    db: Querier,
    params: {
      workspaceId: string
      streamIds: string[]
      types: StreamType[]
      archiveStatus: ArchiveStatus[]
      limit?: number
    }
  ): Promise<Stream[]> {
    const { workspaceId, streamIds, types, archiveStatus, limit = 10 } = params
    if (streamIds.length === 0) return []

    const archiveCondition = sql.raw(archiveStatusSql("streams", archiveStatus, { archivedIncludesSealed: true }))
    const result = await db.query<StreamRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM streams
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${streamIds})
        AND type = ANY(${types})
        AND ${sql.raw(purposeIsNull())}
        AND ${archiveCondition}
      ORDER BY COALESCE(
        (SELECT m.created_at FROM messages m
          WHERE m.workspace_id = streams.workspace_id AND m.stream_id = streams.id AND m.deleted_at IS NULL
          ORDER BY m.sequence DESC LIMIT 1),
        streams.created_at
      ) DESC, streams.id DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToStream)
  },
}
