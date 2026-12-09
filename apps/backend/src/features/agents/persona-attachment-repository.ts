import { advisoryXactLock, sql, type Querier } from "../../db"
import { ProcessingStatuses, type ProcessingStatus } from "@threahq/types"

export function personaAttachmentExtractionFailed(item: {
  hasExtraction: boolean
  processingStatus: ProcessingStatus
}): boolean {
  return (
    !item.hasExtraction &&
    (item.processingStatus === ProcessingStatuses.FAILED || item.processingStatus === ProcessingStatuses.SKIPPED)
  )
}

interface PersonaAttachmentBindingRow {
  attachment_id: string
  workspace_id: string
  persona_id: string
  position: number
  created_by: string
  created_at: Date
}

export interface PersonaAttachmentBinding {
  attachmentId: string
  workspaceId: string
  personaId: string
  position: number
  createdBy: string
  createdAt: Date
}

function mapBinding(row: PersonaAttachmentBindingRow): PersonaAttachmentBinding {
  return {
    attachmentId: row.attachment_id,
    workspaceId: row.workspace_id,
    personaId: row.persona_id,
    position: row.position,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }
}

interface PersonaAttachmentListRow {
  attachment_id: string
  filename: string
  mime_type: string
  size_bytes: string
  position: number
  created_at: Date
  processing_status: string
  has_extraction: boolean
  full_text_chars: number | null
  summary_chars: number | null
}

export interface PersonaAttachmentListItem {
  attachmentId: string
  filename: string
  mimeType: string
  sizeBytes: number
  position: number
  createdAt: Date
  processingStatus: ProcessingStatus
  hasExtraction: boolean
  fullTextChars: number | null
  summaryChars: number | null
}

function mapListRow(row: PersonaAttachmentListRow): PersonaAttachmentListItem {
  return {
    attachmentId: row.attachment_id,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    position: row.position,
    createdAt: row.created_at,
    processingStatus: row.processing_status as ProcessingStatus,
    hasExtraction: row.has_extraction,
    fullTextChars: row.full_text_chars,
    summaryChars: row.summary_chars,
  }
}

interface PersonaAttachmentContentRow {
  attachment_id: string
  filename: string
  position: number
  full_text: string | null
  summary: string | null
  processing_status: string
  has_extraction: boolean
}

export interface PersonaAttachmentContentItem {
  attachmentId: string
  filename: string
  position: number
  fullText: string | null
  summary: string | null
  processingStatus: ProcessingStatus
  hasExtraction: boolean
}

function mapContentRow(row: PersonaAttachmentContentRow): PersonaAttachmentContentItem {
  return {
    attachmentId: row.attachment_id,
    filename: row.filename,
    position: row.position,
    fullText: row.full_text,
    summary: row.summary && row.summary.length > 0 ? row.summary : null,
    processingStatus: row.processing_status as ProcessingStatus,
    hasExtraction: row.has_extraction,
  }
}

export const PersonaAttachmentRepository = {
  async insertBinding(
    db: Querier,
    params: { attachmentId: string; workspaceId: string; personaId: string; createdBy: string; maxCount: number }
  ): Promise<PersonaAttachmentBinding | null> {
    await advisoryXactLock(db, "persona_attachments", params.workspaceId, params.personaId)
    const result = await db.query<PersonaAttachmentBindingRow>(sql`
      INSERT INTO persona_attachments (attachment_id, workspace_id, persona_id, position, created_by)
      SELECT
        ${params.attachmentId},
        ${params.workspaceId},
        ${params.personaId},
        (
          SELECT COALESCE(MAX(position), -1) + 1 FROM persona_attachments
          WHERE workspace_id = ${params.workspaceId} AND persona_id = ${params.personaId}
        ),
        ${params.createdBy}
      WHERE (
        SELECT count(*) FROM persona_attachments
        WHERE workspace_id = ${params.workspaceId} AND persona_id = ${params.personaId}
      ) < ${params.maxCount}
      RETURNING attachment_id, workspace_id, persona_id, position, created_by, created_at
    `)
    return result.rows[0] ? mapBinding(result.rows[0]) : null
  },

  async listForPersona(db: Querier, workspaceId: string, personaId: string): Promise<PersonaAttachmentListItem[]> {
    const result = await db.query<PersonaAttachmentListRow>(sql`
      SELECT
        pa.attachment_id,
        a.filename,
        a.mime_type,
        a.size_bytes,
        pa.position,
        pa.created_at,
        a.processing_status,
        (e.attachment_id IS NOT NULL) AS has_extraction,
        LENGTH(e.full_text) AS full_text_chars,
        LENGTH(e.summary) AS summary_chars
      FROM persona_attachments pa
      JOIN attachments a ON a.id = pa.attachment_id AND a.workspace_id = pa.workspace_id
      LEFT JOIN attachment_extractions e ON e.attachment_id = pa.attachment_id AND e.workspace_id = pa.workspace_id
      WHERE pa.workspace_id = ${workspaceId} AND pa.persona_id = ${personaId}
      ORDER BY pa.position ASC
    `)
    return result.rows.map(mapListRow)
  },

  async listForPersonaWithContent(
    db: Querier,
    workspaceId: string,
    personaId: string
  ): Promise<PersonaAttachmentContentItem[]> {
    const result = await db.query<PersonaAttachmentContentRow>(sql`
      SELECT
        pa.attachment_id,
        a.filename,
        pa.position,
        e.full_text,
        e.summary,
        a.processing_status,
        (e.attachment_id IS NOT NULL) AS has_extraction
      FROM persona_attachments pa
      JOIN attachments a ON a.id = pa.attachment_id AND a.workspace_id = pa.workspace_id
      LEFT JOIN attachment_extractions e ON e.attachment_id = pa.attachment_id AND e.workspace_id = pa.workspace_id
      WHERE pa.workspace_id = ${workspaceId} AND pa.persona_id = ${personaId}
      ORDER BY pa.position ASC
    `)
    return result.rows.map(mapContentRow)
  },

  async deleteBinding(db: Querier, workspaceId: string, personaId: string, attachmentId: string): Promise<boolean> {
    const result = await db.query(sql`
      DELETE FROM persona_attachments
      WHERE workspace_id = ${workspaceId} AND persona_id = ${personaId} AND attachment_id = ${attachmentId}
    `)
    return (result.rowCount ?? 0) > 0
  },
}
