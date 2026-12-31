import type { QueryConfig } from "pg"
import { sql, composeSql, type Querier } from "../../db"
import { tsqueryAcrossConfigsSql } from "@threahq/backend-common/text-search-config"
import { streamAccessPredicateSql } from "../streams"
import {
  AttachmentSafetyStatuses,
  BINDABLE_ATTACHMENT_SAFETY_STATUSES,
  ProcessingStatuses,
  mimePrefixesForCategory,
  type StorageProvider,
  type ProcessingStatus,
  type ExtractionContentType,
  type AttachmentSafetyStatus,
  type AttachmentCategory,
} from "@threahq/types"

interface AttachmentRow {
  id: string
  workspace_id: string
  stream_id: string | null
  message_id: string | null
  uploaded_by: string | null
  filename: string
  mime_type: string
  size_bytes: string
  storage_provider: string
  storage_path: string
  processing_status: string
  safety_status: string
  e2e_only: boolean
  thumbnail_storage_path: string | null
  width: number | null
  height: number | null
  normalized_audio_storage_path: string | null
  duration_ms: number | null
  waveform: string | null
  created_at: Date
}

export interface Attachment {
  id: string
  workspaceId: string
  streamId: string | null
  messageId: string | null
  uploadedBy: string | null
  filename: string
  mimeType: string
  sizeBytes: number
  storageProvider: StorageProvider
  storagePath: string
  processingStatus: ProcessingStatus
  safetyStatus: AttachmentSafetyStatus
  e2eOnly: boolean
  thumbnailStoragePath: string | null
  width: number | null
  height: number | null
  normalizedAudioStoragePath: string | null
  durationMs: number | null
  waveform: string | null
  createdAt: Date
}

export interface InsertAttachmentCopyParams {
  id: string
  streamId: string | null
  messageId: string | null
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
  width: number | null
  height: number | null
  safetyStatus: AttachmentSafetyStatus
  processingStatus: ProcessingStatus
}

export interface InsertAttachmentParams {
  id: string
  workspaceId: string
  streamId?: string
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
  storageProvider?: StorageProvider
  safetyStatus?: AttachmentSafetyStatus
  processingStatus?: ProcessingStatus
  e2eOnly?: boolean
}

interface AttachmentWithExtractionRow extends AttachmentRow {
  extraction_content_type: string | null
  extraction_summary: string | null
  extraction_full_text: string | null
}

export interface AttachmentWithExtraction extends Attachment {
  extraction: {
    contentType: ExtractionContentType
    summary: string
    fullText: string | null
  } | null
}

function mapRowToAttachment(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    messageId: row.message_id,
    uploadedBy: row.uploaded_by,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    storageProvider: row.storage_provider as StorageProvider,
    storagePath: row.storage_path,
    processingStatus: row.processing_status as ProcessingStatus,
    safetyStatus: row.safety_status as AttachmentSafetyStatus,
    e2eOnly: row.e2e_only,
    thumbnailStoragePath: row.thumbnail_storage_path ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    normalizedAudioStoragePath: row.normalized_audio_storage_path ?? null,
    durationMs: row.duration_ms ?? null,
    waveform: row.waveform ?? null,
    createdAt: row.created_at,
  }
}

function mapRowToAttachmentWithExtraction(row: AttachmentWithExtractionRow): AttachmentWithExtraction {
  return {
    ...mapRowToAttachment(row),
    extraction: row.extraction_content_type
      ? {
          contentType: row.extraction_content_type as ExtractionContentType,
          summary: row.extraction_summary ?? "",
          fullText: row.extraction_full_text,
        }
      : null,
  }
}

const SELECT_FIELDS = `
  id, workspace_id, stream_id, message_id, uploaded_by,
  filename, mime_type, size_bytes,
  storage_provider, storage_path, processing_status, safety_status, e2e_only,
  thumbnail_storage_path, width, height,
  normalized_audio_storage_path, duration_ms, waveform,
  created_at
`

const DOC_ATTACHMENT_NODE_PATH = '$.** ? (@.type == "attachmentReference" && @.attrs.id == $id)'

const fromEndedShareSql = composeSql`EXISTS (
  SELECT 1
  FROM streams es_s
  LEFT JOIN users es_u ON es_u.workspace_id = es_s.workspace_id AND es_u.id = a.uploaded_by
  LEFT JOIN actor_copies es_ac ON es_ac.workspace_id = es_s.workspace_id AND es_ac.id = a.uploaded_by
  WHERE es_s.workspace_id = a.workspace_id AND es_s.id = a.stream_id
    AND COALESCE(es_u.origin_workspace_id, es_ac.origin_workspace_id) IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM stream_connections es_sc
      WHERE es_sc.workspace_id = es_s.workspace_id
        AND es_sc.stream_id = CASE WHEN es_s.root_stream_id IS NULL THEN es_s.id ELSE es_s.root_stream_id END
        AND es_sc.remote_workspace_id = COALESCE(es_u.origin_workspace_id, es_ac.origin_workspace_id)
        AND es_sc.role <> 'peer'
        AND es_sc.state = 'active'
    )
)`

function onlyInDeletedMessagesSql(referenceReadable: QueryConfig): QueryConfig {
  return composeSql`(
    EXISTS (
      SELECT 1 FROM messages dm
      WHERE dm.workspace_id = a.workspace_id AND dm.id = a.message_id AND dm.deleted_at IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1 FROM attachment_references r
      JOIN messages rm ON rm.workspace_id = r.workspace_id AND rm.id = r.message_id AND rm.deleted_at IS NULL
      WHERE r.workspace_id = a.workspace_id AND r.attachment_id = a.id AND ${referenceReadable}
    )
  )`
}

export const AttachmentRepository = {
  async findById(client: Querier, workspaceId: string, id: string): Promise<Attachment | null> {
    const result = await client.query<AttachmentRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM attachments WHERE workspace_id = ${workspaceId} AND id = ${id}`
    )
    return result.rows[0] ? mapRowToAttachment(result.rows[0]) : null
  },

  async listFromEndedShare(client: Querier, workspaceId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const result = await client.query<{ id: string }>(composeSql`
      SELECT a.id FROM attachments a
      WHERE a.workspace_id = ${workspaceId} AND a.id = ANY(${ids}) AND ${fromEndedShareSql}
    `)
    return new Set(result.rows.map((row) => row.id))
  },

  async findByIds(client: Querier, workspaceId: string, ids: string[]): Promise<Attachment[]> {
    if (ids.length === 0) return []
    const result = await client.query<AttachmentRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM attachments WHERE workspace_id = ${workspaceId} AND id = ANY(${ids})`
    )
    return result.rows.map(mapRowToAttachment)
  },

  async listReachableFromStreams(
    client: Querier,
    workspaceId: string,
    ids: string[],
    streamIds: string[]
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const result = await client.query<{ id: string }>(sql`
      SELECT a.id FROM attachments a
      WHERE a.workspace_id = ${workspaceId}
        AND a.id = ANY(${ids})
        AND (
          a.stream_id = ANY(${streamIds})
          OR EXISTS (
            SELECT 1 FROM attachment_references r
            WHERE r.workspace_id = ${workspaceId} AND r.attachment_id = a.id AND r.stream_id = ANY(${streamIds})
          )
        )
    `)
    return new Set(result.rows.map((row) => row.id))
  },

  async findByMessageId(client: Querier, workspaceId: string, messageId: string): Promise<Attachment[]> {
    const result = await client.query<AttachmentRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM attachments WHERE workspace_id = ${workspaceId} AND message_id = ${messageId}`
    )
    return result.rows.map(mapRowToAttachment)
  },

  async findByMessageIds(
    client: Querier,
    workspaceId: string,
    messageIds: string[]
  ): Promise<Map<string, Attachment[]>> {
    if (messageIds.length === 0) return new Map()
    const result = await client.query<AttachmentRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM attachments WHERE workspace_id = ${workspaceId} AND message_id = ANY(${messageIds})`
    )

    const byMessage = new Map<string, Attachment[]>()
    for (const row of result.rows) {
      if (!row.message_id) continue
      const existing = byMessage.get(row.message_id) ?? []
      existing.push(mapRowToAttachment(row))
      byMessage.set(row.message_id, existing)
    }
    return byMessage
  },

  async findByIdForUpdate(client: Querier, workspaceId: string, id: string): Promise<Attachment | null> {
    const result = await client.query<AttachmentRow>(
      sql`SELECT ${sql.raw(SELECT_FIELDS)} FROM attachments WHERE workspace_id = ${workspaceId} AND id = ${id} FOR UPDATE`
    )
    return result.rows[0] ? mapRowToAttachment(result.rows[0]) : null
  },

  async findByMessageIdsWithExtractions(
    client: Querier,
    workspaceId: string,
    messageIds: string[]
  ): Promise<Map<string, AttachmentWithExtraction[]>> {
    if (messageIds.length === 0) return new Map()

    const result = await client.query<AttachmentWithExtractionRow>(composeSql`
      SELECT
        a.id, a.workspace_id, a.stream_id, a.message_id, a.uploaded_by,
        a.filename, a.mime_type, a.size_bytes,
        a.storage_provider, a.storage_path, a.processing_status, a.safety_status, a.e2e_only,
        a.thumbnail_storage_path, a.width, a.height,
        a.normalized_audio_storage_path, a.duration_ms, a.waveform,
        a.created_at,
        e.content_type AS extraction_content_type,
        e.summary AS extraction_summary,
        e.full_text AS extraction_full_text
      FROM attachments a
      LEFT JOIN attachment_extractions e ON e.attachment_id = a.id AND e.workspace_id = ${workspaceId}
        AND NOT ${fromEndedShareSql}
      WHERE a.workspace_id = ${workspaceId} AND a.message_id = ANY(${messageIds})
    `)

    const byMessage = new Map<string, AttachmentWithExtraction[]>()
    for (const row of result.rows) {
      if (!row.message_id) continue
      const existing = byMessage.get(row.message_id) ?? []
      existing.push(mapRowToAttachmentWithExtraction(row))
      byMessage.set(row.message_id, existing)
    }
    return byMessage
  },

  async insert(client: Querier, params: InsertAttachmentParams): Promise<Attachment> {
    const result = await client.query<AttachmentRow>(sql`
      INSERT INTO attachments (
        id, workspace_id, stream_id, uploaded_by,
        filename, mime_type, size_bytes,
        storage_provider, storage_path, safety_status, processing_status, e2e_only
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.streamId ?? null},
        ${params.uploadedBy},
        ${params.filename},
        ${params.mimeType},
        ${params.sizeBytes},
        ${params.storageProvider ?? "s3"},
        ${params.storagePath},
        ${params.safetyStatus ?? AttachmentSafetyStatuses.PENDING_SCAN},
        ${params.processingStatus ?? ProcessingStatuses.PENDING},
        ${params.e2eOnly ?? false}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToAttachment(result.rows[0])
  },

  async insertCopies(client: Querier, workspaceId: string, rows: InsertAttachmentCopyParams[]): Promise<Attachment[]> {
    if (rows.length === 0) return []
    const result = await client.query<AttachmentRow>(sql`
      INSERT INTO attachments (
        id, workspace_id, stream_id, message_id, uploaded_by,
        filename, mime_type, size_bytes, storage_path,
        width, height, safety_status, processing_status
      )
      SELECT
        id, ${workspaceId}::text, stream_id, message_id, uploaded_by,
        filename, mime_type, size_bytes, storage_path,
        width, height, safety_status, processing_status
      FROM UNNEST(
        ${rows.map((r) => r.id)}::text[],
        ${rows.map((r) => r.streamId)}::text[],
        ${rows.map((r) => r.messageId)}::text[],
        ${rows.map((r) => r.uploadedBy)}::text[],
        ${rows.map((r) => r.filename)}::text[],
        ${rows.map((r) => r.mimeType)}::text[],
        ${rows.map((r) => r.sizeBytes)}::bigint[],
        ${rows.map((r) => r.storagePath)}::text[],
        ${rows.map((r) => r.width)}::int[],
        ${rows.map((r) => r.height)}::int[],
        ${rows.map((r) => r.safetyStatus)}::text[],
        ${rows.map((r) => r.processingStatus)}::text[]
      ) AS t(
        id, stream_id, message_id, uploaded_by,
        filename, mime_type, size_bytes, storage_path,
        width, height, safety_status, processing_status
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows.map(mapRowToAttachment)
  },

  async attachToMessage(
    client: Querier,
    workspaceId: string,
    attachmentIds: string[],
    messageId: string,
    streamId: string
  ): Promise<number> {
    if (attachmentIds.length === 0) return 0
    const result = await client.query(sql`
      UPDATE attachments
      SET message_id = ${messageId}, stream_id = ${streamId}
      WHERE workspace_id = ${workspaceId} AND id = ANY(${attachmentIds}) AND message_id IS NULL
        AND (stream_id IS NULL OR stream_id = ${streamId})
        AND safety_status = ANY(${[...BINDABLE_ATTACHMENT_SAFETY_STATUSES]})
    `)
    return result.rowCount ?? 0
  },

  async attachToStream(
    client: Querier,
    workspaceId: string,
    attachmentIds: string[],
    streamId: string,
    uploadedBy: string
  ): Promise<number> {
    if (attachmentIds.length === 0) return 0
    const result = await client.query(sql`
      UPDATE attachments
      SET stream_id = ${streamId}
      WHERE workspace_id = ${workspaceId} AND id = ANY(${attachmentIds})
        AND stream_id IS NULL AND message_id IS NULL AND uploaded_by = ${uploadedBy} AND e2e_only = false
        AND safety_status = ANY(${[...BINDABLE_ATTACHMENT_SAFETY_STATUSES]})
    `)
    return result.rowCount ?? 0
  },

  async delete(client: Querier, workspaceId: string, id: string): Promise<boolean> {
    const result = await client.query(sql`
      DELETE FROM attachments WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async deleteIfUnbound(client: Querier, workspaceId: string, id: string): Promise<string | null> {
    const result = await client.query<{ storage_path: string }>(sql`
      DELETE FROM attachments
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND message_id IS NULL AND stream_id IS NULL
      RETURNING storage_path
    `)
    return result.rows[0]?.storage_path ?? null
  },

  async deletePersonaBindings(client: Querier, workspaceId: string, id: string): Promise<void> {
    await client.query(
      sql`DELETE FROM persona_attachments WHERE workspace_id = ${workspaceId} AND attachment_id = ${id}`
    )
  },

  async deleteUnattachedByIds(client: Querier, workspaceId: string, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0
    const result = await client.query(sql`
      DELETE FROM attachments WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}) AND message_id IS NULL
    `)
    return result.rowCount ?? 0
  },

  async updateProcessingStatus(
    client: Querier,
    workspaceId: string,
    id: string,
    status: ProcessingStatus,
    options?: { onlyIfStatus?: ProcessingStatus; onlyIfStatusIn?: ProcessingStatus[] }
  ): Promise<boolean> {
    if (options?.onlyIfStatusIn) {
      const result = await client.query(sql`
        UPDATE attachments
        SET processing_status = ${status}
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND processing_status = ANY(${options.onlyIfStatusIn})
      `)
      return (result.rowCount ?? 0) > 0
    }

    if (options?.onlyIfStatus) {
      const result = await client.query(sql`
        UPDATE attachments
        SET processing_status = ${status}
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND processing_status = ${options.onlyIfStatus}
      `)
      return (result.rowCount ?? 0) > 0
    }

    const result = await client.query(sql`
      UPDATE attachments
      SET processing_status = ${status}
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async updateImageVariant(
    client: Querier,
    workspaceId: string,
    id: string,
    params: { thumbnailStoragePath: string; width: number; height: number }
  ): Promise<boolean> {
    const result = await client.query(sql`
      UPDATE attachments
      SET thumbnail_storage_path = ${params.thumbnailStoragePath},
          width = ${params.width},
          height = ${params.height}
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async updateAudioResult(
    client: Querier,
    workspaceId: string,
    id: string,
    params: { normalizedAudioStoragePath: string | null; durationMs: number; waveform: string }
  ): Promise<boolean> {
    const result = await client.query(sql`
      UPDATE attachments
      SET normalized_audio_storage_path = ${params.normalizedAudioStoragePath},
          duration_ms = ${params.durationMs},
          waveform = ${params.waveform},
          processing_status = ${ProcessingStatuses.COMPLETED}
      WHERE workspace_id = ${workspaceId} AND id = ${id}
        AND processing_status = ${ProcessingStatuses.PROCESSING}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async updateSafetyStatus(
    client: Querier,
    workspaceId: string,
    id: string,
    status: AttachmentSafetyStatus,
    options?: { onlyIfStatus?: AttachmentSafetyStatus; onlyIfStatusIn?: AttachmentSafetyStatus[] }
  ): Promise<boolean> {
    if (options?.onlyIfStatusIn) {
      const result = await client.query(sql`
        UPDATE attachments
        SET safety_status = ${status}
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND safety_status = ANY(${options.onlyIfStatusIn})
      `)
      return (result.rowCount ?? 0) > 0
    }

    if (options?.onlyIfStatus) {
      const result = await client.query(sql`
        UPDATE attachments
        SET safety_status = ${status}
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND safety_status = ${options.onlyIfStatus}
      `)
      return (result.rowCount ?? 0) > 0
    }

    const result = await client.query(sql`
      UPDATE attachments
      SET safety_status = ${status}
      WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async quarantineStuckPendingScans(
    client: Querier,
    refs: { workspaceId: string; attachmentId: string }[]
  ): Promise<{ workspaceId: string; attachmentId: string }[]> {
    if (refs.length === 0) return []
    const result = await client.query<{ workspace_id: string; id: string }>(sql`
      UPDATE attachments a
      SET safety_status = ${AttachmentSafetyStatuses.QUARANTINED},
          processing_status = ${ProcessingStatuses.SKIPPED}
      FROM unnest(${refs.map((ref) => ref.workspaceId)}::text[], ${refs.map((ref) => ref.attachmentId)}::text[])
        AS ref(workspace_id, attachment_id)
      WHERE a.workspace_id = ref.workspace_id AND a.id = ref.attachment_id
        AND a.safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN}
      RETURNING a.workspace_id, a.id
    `)
    return result.rows.map((row) => ({ workspaceId: row.workspace_id, attachmentId: row.id }))
  },

  async quarantineStalePendingScans(client: Querier, options: { olderThan: Date; limit: number }): Promise<string[]> {
    const result = await client.query<{ id: string }>(sql`
      -- threa:cross-workspace attachments -- the stale-scan sweep covers every workspace
      WITH stale AS (
        SELECT id, workspace_id
        FROM attachments
        WHERE safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN}
          AND created_at < ${options.olderThan}
          AND NOT EXISTS (
            SELECT 1 FROM attachment_uploads au
            WHERE au.workspace_id = attachments.workspace_id AND au.attachment_id = attachments.id
          )
        ORDER BY created_at ASC
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE attachments a
      SET
        safety_status = ${AttachmentSafetyStatuses.QUARANTINED},
        processing_status = ${ProcessingStatuses.SKIPPED}
      FROM stale
      WHERE a.workspace_id = stale.workspace_id AND a.id = stale.id
        AND a.safety_status = ${AttachmentSafetyStatuses.PENDING_SCAN}
      RETURNING a.id
    `)

    return result.rows.map((row) => row.id)
  },

  async searchWithExtractions(
    client: Querier,
    opts: {
      workspaceId: string
      streamIds: string[]
      query?: string
      contentTypes?: ExtractionContentType[]
      safetyStatuses?: AttachmentSafetyStatus[]
      limit?: number
    }
  ): Promise<AttachmentWithExtraction[]> {
    const { workspaceId, streamIds, query, contentTypes, safetyStatuses, limit = 20 } = opts

    if (streamIds.length === 0) return []

    const hasQuery = query !== undefined
    const searchPattern = `%${query ?? ""}%`
    const hasSafetyStatusFilter = Boolean(safetyStatuses?.length)

    if (contentTypes?.length) {
      const result = await client.query<AttachmentWithExtractionRow>(composeSql`
        SELECT
          a.id, a.workspace_id, a.stream_id, a.message_id, a.uploaded_by,
          a.filename, a.mime_type, a.size_bytes,
          a.storage_provider, a.storage_path, a.processing_status, a.safety_status, a.e2e_only,
          a.thumbnail_storage_path, a.width, a.height,
          a.normalized_audio_storage_path, a.duration_ms, a.waveform,
          a.created_at,
          e.content_type AS extraction_content_type,
          e.summary AS extraction_summary,
          e.full_text AS extraction_full_text
        FROM attachments a
        LEFT JOIN attachment_extractions e ON e.attachment_id = a.id AND e.workspace_id = ${workspaceId}
        WHERE a.workspace_id = ${workspaceId}
          AND a.stream_id = ANY(${streamIds})
          AND (${!hasSafetyStatusFilter} OR a.safety_status = ANY(${safetyStatuses ?? []}))
          AND (
            ${!hasQuery}
            OR a.filename ILIKE ${searchPattern}
            OR e.summary ILIKE ${searchPattern}
            OR e.full_text ILIKE ${searchPattern}
          )
          AND e.content_type = ANY(${contentTypes})
          AND NOT ${fromEndedShareSql}
          AND NOT ${onlyInDeletedMessagesSql(sql`r.stream_id = ANY(${streamIds})`)}
        ORDER BY a.created_at DESC
        LIMIT ${limit}
      `)
      return result.rows.map(mapRowToAttachmentWithExtraction)
    }

    const result = await client.query<AttachmentWithExtractionRow>(composeSql`
      SELECT
        a.id, a.workspace_id, a.stream_id, a.message_id, a.uploaded_by,
        a.filename, a.mime_type, a.size_bytes,
        a.storage_provider, a.storage_path, a.processing_status, a.safety_status, a.e2e_only,
        a.thumbnail_storage_path, a.width, a.height,
        a.normalized_audio_storage_path, a.duration_ms, a.waveform,
        a.created_at,
        e.content_type AS extraction_content_type,
        e.summary AS extraction_summary,
        e.full_text AS extraction_full_text
      FROM attachments a
      LEFT JOIN attachment_extractions e ON e.attachment_id = a.id AND e.workspace_id = ${workspaceId}
      WHERE a.workspace_id = ${workspaceId}
        AND a.stream_id = ANY(${streamIds})
        AND (${!hasSafetyStatusFilter} OR a.safety_status = ANY(${safetyStatuses ?? []}))
        AND (
          ${!hasQuery}
          OR a.filename ILIKE ${searchPattern}
          OR e.summary ILIKE ${searchPattern}
          OR e.full_text ILIKE ${searchPattern}
        )
        AND NOT ${fromEndedShareSql}
        AND NOT ${onlyInDeletedMessagesSql(sql`r.stream_id = ANY(${streamIds})`)}
      ORDER BY a.created_at DESC
      LIMIT ${limit}
    `)

    return result.rows.map(mapRowToAttachmentWithExtraction)
  },

  async search(client: Querier, opts: AttachmentSearchParams): Promise<AttachmentSearchRow[]> {
    const {
      workspaceId,
      userId,
      streamIds,
      categories,
      uploadedBy,
      before,
      after,
      queryText,
      exact = false,
      nameSubstring,
      cursor,
      limit,
    } = opts

    const fetchLimit = limit + 1
    const hasStreamScope = streamIds !== undefined && streamIds.length > 0
    const scopedStreamIds = hasStreamScope ? streamIds : []
    const hasCategories = Boolean(categories?.length)
    const mimePatterns = hasCategories
      ? Array.from(new Set(categories!.flatMap((c) => mimePrefixesForCategory(c))))
      : []
    const trimmedQuery = queryText?.trim()
    const hasQueryText = Boolean(trimmedQuery)
    const ilikePattern = hasQueryText ? `%${trimmedQuery}%` : ""
    const nameLikePattern = nameSubstring ? `%${nameSubstring}%` : ""
    const useFts = hasQueryText && !exact
    const useIlike = hasQueryText && exact
    const ftsQuery = tsqueryAcrossConfigsSql("websearch_to_tsquery", trimmedQuery ?? "")
    const cursorCreatedAt = cursor?.createdAt ?? null
    const cursorId = cursor?.id ?? ""

    const result = await client.query<AttachmentSearchRowDb>(composeSql`
      WITH accessible_streams AS (
        SELECT s.id
        FROM streams s
        WHERE s.workspace_id = ${workspaceId}
          AND ${streamAccessPredicateSql(workspaceId, userId, "s.id")}
      ),
      scoped_streams AS (
        SELECT acc.id
        FROM accessible_streams acc
        LEFT JOIN streams s ON s.id = acc.id AND s.workspace_id = ${workspaceId}
        WHERE
          ${!hasStreamScope}
          OR acc.id = ANY(${scopedStreamIds})
          OR s.root_stream_id = ANY(${scopedStreamIds})
      )
      SELECT
        a.id, a.workspace_id, a.stream_id, a.message_id, a.uploaded_by,
        a.filename, a.mime_type, a.size_bytes,
        a.storage_provider, a.storage_path, a.processing_status, a.safety_status, a.e2e_only,
        a.thumbnail_storage_path, a.width, a.height,
        a.normalized_audio_storage_path, a.duration_ms, a.waveform,
        a.created_at,
        e.content_type AS extraction_content_type,
        e.summary AS extraction_summary,
        s.slug AS stream_slug,
        s.display_name AS stream_name,
        s.type AS stream_type,
        u.slug AS uploader_slug,
        u.name AS uploader_name,
        COALESCE(ref_count.count, 0)::int AS reference_count,
        doc_block.block_id AS doc_block_id
      FROM attachments a
      JOIN scoped_streams ss ON ss.id = a.stream_id
      LEFT JOIN LATERAL (
        SELECT ds.block_id
        FROM doc_sections ds
        WHERE a.message_id IS NULL
          AND ds.workspace_id = ${workspaceId}
          AND ds.doc_id = a.stream_id
          AND jsonb_path_exists(ds.content_json, ${DOC_ATTACHMENT_NODE_PATH}::jsonpath, jsonb_build_object('id', a.id))
        ORDER BY ds.position
        LIMIT 1
      ) doc_block ON TRUE
      LEFT JOIN attachment_extractions e ON e.attachment_id = a.id AND e.workspace_id = ${workspaceId}
      LEFT JOIN streams s ON s.id = a.stream_id AND s.workspace_id = ${workspaceId}
      LEFT JOIN users u ON u.id = a.uploaded_by AND u.workspace_id = ${workspaceId}
      LEFT JOIN (
        SELECT attachment_id, COUNT(*)::int AS count
        FROM attachment_references
        WHERE workspace_id = ${workspaceId}
        GROUP BY attachment_id
      ) ref_count ON ref_count.attachment_id = a.id
      WHERE a.workspace_id = ${workspaceId}
        AND (a.message_id IS NOT NULL OR doc_block.block_id IS NOT NULL)
        AND a.safety_status = ${AttachmentSafetyStatuses.CLEAN}
        AND NOT ${fromEndedShareSql}
        AND NOT ${onlyInDeletedMessagesSql(streamAccessPredicateSql(workspaceId, userId, "r.stream_id"))}
        AND (${!hasCategories} OR a.mime_type ILIKE ANY(${mimePatterns}))
        AND (${uploadedBy === undefined} OR a.uploaded_by = ${uploadedBy ?? ""})
        AND (${before === undefined} OR a.created_at < ${before ?? new Date(0)})
        AND (${after === undefined} OR a.created_at >= ${after ?? new Date(0)})
        AND (
          ${!useFts}
          OR (
            a.search_vector @@ ${ftsQuery}
            OR e.search_vector @@ ${ftsQuery}
          )
        )
        AND (
          ${!useIlike}
          OR a.filename ILIKE ${ilikePattern}
          OR e.summary ILIKE ${ilikePattern}
          OR e.full_text ILIKE ${ilikePattern}
        )
        AND (${nameSubstring === undefined} OR a.filename ILIKE ${nameLikePattern})
        AND (
          ${cursorCreatedAt === null}
          OR (a.created_at, a.id) < (${cursorCreatedAt ?? new Date(0)}::timestamptz, ${cursorId}::text)
        )
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${fetchLimit}
    `)

    return result.rows.map(mapRowToSearchRow)
  },
}

export interface AttachmentSearchParams {
  workspaceId: string
  userId: string
  streamIds?: string[]
  categories?: AttachmentCategory[]
  uploadedBy?: string
  before?: Date
  after?: Date
  queryText?: string
  exact?: boolean
  nameSubstring?: string
  cursor?: AttachmentSearchCursor
  limit: number
}

export interface AttachmentSearchCursor {
  createdAt: Date
  id: string
}

export interface AttachmentSearchRow extends Attachment {
  extraction: { contentType: ExtractionContentType; summary: string } | null
  streamSlug: string | null
  streamName: string | null
  streamType: string | null
  uploaderSlug: string | null
  uploaderName: string | null
  referenceCount: number
  docBlockId: string | null
}

interface AttachmentSearchRowDb extends AttachmentRow {
  extraction_content_type: string | null
  extraction_summary: string | null
  stream_slug: string | null
  stream_name: string | null
  stream_type: string | null
  uploader_slug: string | null
  uploader_name: string | null
  reference_count: number
  doc_block_id: string | null
}

function mapRowToSearchRow(row: AttachmentSearchRowDb): AttachmentSearchRow {
  return {
    ...mapRowToAttachment(row),
    extraction: row.extraction_content_type
      ? {
          contentType: row.extraction_content_type as ExtractionContentType,
          summary: row.extraction_summary ?? "",
        }
      : null,
    streamSlug: row.stream_slug,
    streamName: row.stream_name,
    streamType: row.stream_type,
    uploaderSlug: row.uploader_slug,
    uploaderName: row.uploader_name,
    referenceCount: row.reference_count,
    docBlockId: row.doc_block_id,
  }
}
