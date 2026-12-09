import { sql, type Querier } from "../../db"
import { AttachmentUploadStatuses, type AttachmentUploadStatus } from "@threahq/types"

interface AttachmentUploadRow {
  id: string
  workspace_id: string
  attachment_id: string
  uploaded_by: string
  status: string
  expected_size_bytes: string
  multipart_part_size_bytes: string | null
  multipart_upload_id: string | null
  error_code: string | null
  error_message: string | null
  created_at: Date
  updated_at: Date
}

export interface AttachmentUpload {
  id: string
  workspaceId: string
  attachmentId: string
  uploadedBy: string
  status: AttachmentUploadStatus
  expectedSizeBytes: number
  multipartPartSizeBytes: number | null
  multipartUploadId: string | null
  errorCode: string | null
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
}

export interface InsertAttachmentUploadParams {
  id: string
  workspaceId: string
  attachmentId: string
  uploadedBy: string
  expectedSizeBytes: number
  multipartPartSizeBytes?: number | null
}

export interface SweptAttachmentUpload {
  attachmentId: string
  workspaceId: string
  status: AttachmentUploadStatus
  messageId: string | null
  streamId: string | null
  storagePath: string | null
}

interface SweptUploadRow {
  attachment_id: string
  workspace_id: string
  status: string
  message_id: string | null
  stream_id: string | null
  storage_path: string | null
}

function mapRow(row: AttachmentUploadRow): AttachmentUpload {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    attachmentId: row.attachment_id,
    uploadedBy: row.uploaded_by,
    status: row.status as AttachmentUploadStatus,
    expectedSizeBytes: Number(row.expected_size_bytes),
    multipartPartSizeBytes: row.multipart_part_size_bytes === null ? null : Number(row.multipart_part_size_bytes),
    multipartUploadId: row.multipart_upload_id,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const SELECT_FIELDS = `
  id, workspace_id, attachment_id, uploaded_by, status,
  expected_size_bytes, multipart_part_size_bytes, multipart_upload_id,
  error_code, error_message, created_at, updated_at
`

const RESTARTABLE_UPLOAD_STATUSES: readonly AttachmentUploadStatus[] = [
  AttachmentUploadStatuses.RESERVED,
  AttachmentUploadStatuses.UPLOADING,
  AttachmentUploadStatuses.FAILED,
  AttachmentUploadStatuses.ABANDONED,
]

export const AttachmentUploadRepository = {
  RESTARTABLE_UPLOAD_STATUSES,

  async insert(client: Querier, params: InsertAttachmentUploadParams): Promise<AttachmentUpload> {
    const result = await client.query<AttachmentUploadRow>(sql`
      INSERT INTO attachment_uploads (
        id, workspace_id, attachment_id, uploaded_by, status, expected_size_bytes, multipart_part_size_bytes
      )
      VALUES (
        ${params.id}, ${params.workspaceId}, ${params.attachmentId}, ${params.uploadedBy},
        ${AttachmentUploadStatuses.RESERVED}, ${params.expectedSizeBytes}, ${params.multipartPartSizeBytes ?? null}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRow(result.rows[0])
  },

  async setMultipartUploadId(
    client: Querier,
    workspaceId: string,
    attachmentId: string,
    uploadId: string
  ): Promise<string | null> {
    const result = await client.query<{ multipart_upload_id: string }>(sql`
      UPDATE attachment_uploads
      SET multipart_upload_id = COALESCE(multipart_upload_id, ${uploadId}), updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
      RETURNING multipart_upload_id
    `)
    return result.rows[0]?.multipart_upload_id ?? null
  },

  async clearMultipartUploadId(
    client: Querier,
    workspaceId: string,
    attachmentId: string,
    uploadId: string
  ): Promise<void> {
    await client.query(sql`
      UPDATE attachment_uploads
      SET multipart_upload_id = NULL, updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
        AND multipart_upload_id = ${uploadId}
    `)
  },

  async insertMany(client: Querier, rows: InsertAttachmentUploadParams[]): Promise<void> {
    if (rows.length === 0) return
    await client.query(sql`
      INSERT INTO attachment_uploads (id, workspace_id, attachment_id, uploaded_by, status, expected_size_bytes)
      SELECT * FROM UNNEST(
        ${rows.map((r) => r.id)}::text[],
        ${rows.map((r) => r.workspaceId)}::text[],
        ${rows.map((r) => r.attachmentId)}::text[],
        ${rows.map((r) => r.uploadedBy)}::text[],
        ${rows.map(() => AttachmentUploadStatuses.RESERVED)}::text[],
        ${rows.map((r) => r.expectedSizeBytes)}::bigint[]
      )
    `)
  },

  async findByAttachmentId(
    client: Querier,
    workspaceId: string,
    attachmentId: string
  ): Promise<AttachmentUpload | null> {
    const result = await client.query<AttachmentUploadRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_uploads
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByAttachmentIds(
    client: Querier,
    workspaceId: string,
    attachmentIds: string[]
  ): Promise<Map<string, AttachmentUpload>> {
    if (attachmentIds.length === 0) return new Map()
    const result = await client.query<AttachmentUploadRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_uploads
      WHERE workspace_id = ${workspaceId} AND attachment_id = ANY(${attachmentIds})
    `)
    return new Map(result.rows.map((row) => [row.attachment_id, mapRow(row)]))
  },

  async deleteByAttachmentId(client: Querier, workspaceId: string, attachmentId: string): Promise<string | null> {
    const result = await client.query<{ multipart_upload_id: string | null }>(sql`
      DELETE FROM attachment_uploads WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
      RETURNING multipart_upload_id
    `)
    return result.rows[0]?.multipart_upload_id ?? null
  },

  async deleteByAttachmentIds(client: Querier, workspaceId: string, attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return
    await client.query(
      sql`DELETE FROM attachment_uploads WHERE workspace_id = ${workspaceId} AND attachment_id = ANY(${attachmentIds})`
    )
  },

  async markUploading(client: Querier, workspaceId: string, attachmentId: string): Promise<AttachmentUpload | null> {
    const result = await client.query<AttachmentUploadRow>(sql`
      UPDATE attachment_uploads
      SET status = ${AttachmentUploadStatuses.UPLOADING},
          error_code = NULL,
          error_message = NULL,
          updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
        AND status = ANY(${[...RESTARTABLE_UPLOAD_STATUSES]})
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markUploaded(client: Querier, workspaceId: string, attachmentId: string): Promise<AttachmentUpload | null> {
    const result = await client.query<AttachmentUploadRow>(sql`
      UPDATE attachment_uploads
      SET status = ${AttachmentUploadStatuses.UPLOADED},
          error_code = NULL,
          error_message = NULL,
          updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
        AND status = ANY(${[...RESTARTABLE_UPLOAD_STATUSES]})
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async markFailed(
    client: Querier,
    workspaceId: string,
    attachmentId: string,
    error: { code: string; message?: string | null }
  ): Promise<AttachmentUpload | null> {
    const result = await client.query<AttachmentUploadRow>(sql`
      UPDATE attachment_uploads
      SET status = ${AttachmentUploadStatuses.FAILED},
          error_code = ${error.code},
          error_message = ${error.message ?? null},
          updated_at = NOW()
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
        AND status = ANY(
          ${[AttachmentUploadStatuses.RESERVED, AttachmentUploadStatuses.UPLOADING, AttachmentUploadStatuses.UPLOADED]}
        )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async failStale(client: Querier, options: { olderThan: Date; limit: number }): Promise<SweptAttachmentUpload[]> {
    const result = await client.query<SweptUploadRow>(sql`
      -- threa:cross-workspace attachment_uploads -- the upload sweep covers every workspace
      WITH stale AS (
        SELECT id, workspace_id, attachment_id
        FROM attachment_uploads
        WHERE status = ANY(${[AttachmentUploadStatuses.RESERVED, AttachmentUploadStatuses.UPLOADING]})
          AND updated_at < ${options.olderThan}
        ORDER BY updated_at ASC
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE attachment_uploads au
      SET status = ${AttachmentUploadStatuses.FAILED},
          error_code = 'stale',
          error_message = 'Upload did not complete',
          updated_at = NOW()
      FROM stale
      LEFT JOIN attachments a ON a.workspace_id = stale.workspace_id AND a.id = stale.attachment_id
      WHERE au.workspace_id = stale.workspace_id AND au.id = stale.id
      RETURNING au.attachment_id, au.workspace_id, au.status, a.message_id, a.stream_id, a.storage_path
    `)
    return result.rows.map((row) => ({
      attachmentId: row.attachment_id,
      workspaceId: row.workspace_id,
      status: row.status as AttachmentUploadStatus,
      messageId: row.message_id,
      streamId: row.stream_id,
      storagePath: row.storage_path,
    }))
  },

  async abandonStaleFailed(
    client: Querier,
    options: { olderThan: Date; limit: number }
  ): Promise<(SweptAttachmentUpload & { multipartUploadId: string | null })[]> {
    const result = await client.query<SweptUploadRow & { multipart_upload_id: string | null }>(sql`
      -- threa:cross-workspace attachment_uploads -- the upload sweep covers every workspace
      WITH stale AS (
        SELECT id, workspace_id, attachment_id, multipart_upload_id
        FROM attachment_uploads
        WHERE status = ${AttachmentUploadStatuses.FAILED}
          AND updated_at < ${options.olderThan}
        ORDER BY updated_at ASC
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE attachment_uploads au
      SET status = ${AttachmentUploadStatuses.ABANDONED},
          multipart_upload_id = NULL,
          updated_at = NOW()
      FROM stale
      LEFT JOIN attachments a ON a.workspace_id = stale.workspace_id AND a.id = stale.attachment_id
      WHERE au.workspace_id = stale.workspace_id AND au.id = stale.id
      RETURNING au.attachment_id, au.workspace_id, au.status, a.message_id, a.stream_id, a.storage_path,
        stale.multipart_upload_id
    `)
    return result.rows.map((row) => ({
      attachmentId: row.attachment_id,
      workspaceId: row.workspace_id,
      status: row.status as AttachmentUploadStatus,
      messageId: row.message_id,
      streamId: row.stream_id,
      storagePath: row.storage_path,
      multipartUploadId: row.multipart_upload_id,
    }))
  },

  async deleteStaleUploaded(
    client: Querier,
    options: { olderThan: Date; limit: number }
  ): Promise<SweptAttachmentUpload[]> {
    const result = await client.query<SweptUploadRow>(sql`
      -- threa:cross-workspace attachment_uploads -- the upload sweep covers every workspace
      WITH stale AS (
        SELECT id, workspace_id, attachment_id
        FROM attachment_uploads
        WHERE status = ${AttachmentUploadStatuses.UPLOADED}
          AND updated_at < ${options.olderThan}
        ORDER BY updated_at ASC
        LIMIT ${options.limit}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM attachment_uploads au
      USING stale
      LEFT JOIN attachments a ON a.workspace_id = stale.workspace_id AND a.id = stale.attachment_id
      WHERE au.workspace_id = stale.workspace_id AND au.id = stale.id
      RETURNING au.attachment_id, au.workspace_id, au.status, a.message_id, a.stream_id, a.storage_path
    `)
    return result.rows.map((row) => ({
      attachmentId: row.attachment_id,
      workspaceId: row.workspace_id,
      status: row.status as AttachmentUploadStatus,
      messageId: row.message_id,
      streamId: row.stream_id,
      storagePath: row.storage_path,
    }))
  },
}
