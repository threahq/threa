import { sql, type Querier } from "../../db"
import { detectSearchConfig } from "@threahq/backend-common/text-search-config"
import { stripNul, toJsonWithoutNul } from "./extraction-sanitization"
import type {
  ExtractionContentType,
  ExtractionSourceType,
  PdfSizeTier,
  ChartData,
  TableData,
  DiagramData,
  TextMetadata,
  WordMetadata,
  ExcelMetadata,
} from "@threahq/types"

interface AttachmentExtractionRow {
  id: string
  attachment_id: string
  workspace_id: string
  content_type: string
  summary: string
  full_text: string | null
  structured_data: unknown | null
  source_type: string
  pdf_metadata: unknown | null
  text_metadata: unknown | null
  word_metadata: unknown | null
  excel_metadata: unknown | null
  summary_embedding: boolean
  created_at: Date
  updated_at: Date
}

export interface PdfMetadata {
  totalPages: number
  sizeTier: PdfSizeTier
  sections?: PdfSection[]
}

export interface PdfSection {
  startPage: number
  endPage: number
  title: string
}

export interface AttachmentExtraction {
  id: string
  attachmentId: string
  workspaceId: string
  contentType: ExtractionContentType
  summary: string
  fullText: string | null
  structuredData: ChartData | TableData | DiagramData | null
  sourceType: ExtractionSourceType
  pdfMetadata: PdfMetadata | null
  textMetadata: TextMetadata | null
  wordMetadata: WordMetadata | null
  excelMetadata: ExcelMetadata | null
  hasSummaryEmbedding: boolean
  createdAt: Date
  updatedAt: Date
}

export interface InsertAttachmentExtractionParams {
  id: string
  attachmentId: string
  workspaceId: string
  contentType: ExtractionContentType
  summary: string
  fullText?: string | null
  structuredData?: ChartData | TableData | DiagramData | null
  sourceType?: ExtractionSourceType
  pdfMetadata?: PdfMetadata | null
  textMetadata?: TextMetadata | null
  wordMetadata?: WordMetadata | null
  excelMetadata?: ExcelMetadata | null
}

export function extractionSearchText(params: { summary: string; fullText?: string | null }): string {
  return `${params.summary} ${params.fullText ?? ""}`
}

function mapRowToExtraction(row: AttachmentExtractionRow): AttachmentExtraction {
  return {
    id: row.id,
    attachmentId: row.attachment_id,
    workspaceId: row.workspace_id,
    contentType: row.content_type as ExtractionContentType,
    summary: row.summary,
    fullText: row.full_text,
    structuredData: row.structured_data as ChartData | TableData | DiagramData | null,
    sourceType: row.source_type as ExtractionSourceType,
    pdfMetadata: row.pdf_metadata as PdfMetadata | null,
    textMetadata: row.text_metadata as TextMetadata | null,
    wordMetadata: row.word_metadata as WordMetadata | null,
    excelMetadata: row.excel_metadata as ExcelMetadata | null,
    hasSummaryEmbedding: row.summary_embedding,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const SELECT_FIELDS = `
  id, attachment_id, workspace_id,
  content_type, summary, full_text, structured_data,
  source_type, pdf_metadata, text_metadata, word_metadata, excel_metadata,
  (summary_embedding IS NOT NULL) AS summary_embedding,
  created_at, updated_at
`

export const AttachmentExtractionRepository = {
  async insert(client: Querier, input: InsertAttachmentExtractionParams): Promise<AttachmentExtraction> {
    const params = {
      ...input,
      summary: stripNul(input.summary),
      fullText: input.fullText == null ? input.fullText : stripNul(input.fullText),
    }
    const result = await client.query<AttachmentExtractionRow>(sql`
      INSERT INTO attachment_extractions (
        id, attachment_id, workspace_id,
        content_type, summary, full_text, search_config, structured_data,
        source_type, pdf_metadata, text_metadata, word_metadata, excel_metadata
      )
      VALUES (
        ${params.id},
        ${params.attachmentId},
        ${params.workspaceId},
        ${params.contentType},
        ${params.summary},
        ${params.fullText ?? null},
        ${detectSearchConfig(extractionSearchText(params))},
        ${params.structuredData ? toJsonWithoutNul(params.structuredData) : null},
        ${params.sourceType ?? "image"},
        ${params.pdfMetadata ? toJsonWithoutNul(params.pdfMetadata) : null},
        ${params.textMetadata ? toJsonWithoutNul(params.textMetadata) : null},
        ${params.wordMetadata ? toJsonWithoutNul(params.wordMetadata) : null},
        ${params.excelMetadata ? toJsonWithoutNul(params.excelMetadata) : null}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToExtraction(result.rows[0])
  },

  async copyForAttachment(
    client: Querier,
    params: { id: string; sourceAttachmentId: string; attachmentId: string; workspaceId: string }
  ): Promise<boolean> {
    const result = await client.query(sql`
      INSERT INTO attachment_extractions (
        id, attachment_id, workspace_id,
        content_type, summary, full_text, search_config, structured_data,
        source_type, pdf_metadata, text_metadata, word_metadata, excel_metadata,
        summary_embedding
      )
      SELECT
        ${params.id}, ${params.attachmentId}, ${params.workspaceId},
        content_type, summary, full_text, search_config, structured_data,
        source_type, pdf_metadata, text_metadata, word_metadata, excel_metadata,
        summary_embedding
      FROM attachment_extractions
      WHERE attachment_id = ${params.sourceAttachmentId} AND workspace_id = ${params.workspaceId}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async findByAttachmentId(
    client: Querier,
    workspaceId: string,
    attachmentId: string
  ): Promise<AttachmentExtraction | null> {
    const result = await client.query<AttachmentExtractionRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_extractions
      WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
    `)
    return result.rows[0] ? mapRowToExtraction(result.rows[0]) : null
  },

  async findByAttachmentIds(
    client: Querier,
    workspaceId: string,
    attachmentIds: string[]
  ): Promise<Map<string, AttachmentExtraction>> {
    if (attachmentIds.length === 0) return new Map()

    const result = await client.query<AttachmentExtractionRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_extractions
      WHERE workspace_id = ${workspaceId} AND attachment_id = ANY(${attachmentIds})
    `)

    const byAttachment = new Map<string, AttachmentExtraction>()
    for (const row of result.rows) {
      byAttachment.set(row.attachment_id, mapRowToExtraction(row))
    }
    return byAttachment
  },

  async findByWorkspace(
    client: Querier,
    workspaceId: string,
    options?: {
      contentType?: ExtractionContentType
      limit?: number
      offset?: number
    }
  ): Promise<AttachmentExtraction[]> {
    const limit = options?.limit ?? 100
    const offset = options?.offset ?? 0

    if (options?.contentType) {
      const result = await client.query<AttachmentExtractionRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_extractions
        WHERE workspace_id = ${workspaceId} AND content_type = ${options.contentType}
        ORDER BY created_at DESC
        LIMIT ${limit} OFFSET ${offset}
      `)
      return result.rows.map(mapRowToExtraction)
    }

    const result = await client.query<AttachmentExtractionRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)} FROM attachment_extractions
      WHERE workspace_id = ${workspaceId}
      ORDER BY created_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `)
    return result.rows.map(mapRowToExtraction)
  },

  async deleteByAttachmentId(client: Querier, workspaceId: string, attachmentId: string): Promise<boolean> {
    const result = await client.query(sql`
      DELETE FROM attachment_extractions WHERE workspace_id = ${workspaceId} AND attachment_id = ${attachmentId}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async fillMissingSearchConfigs(
    client: Querier,
    workspaceId: string,
    rows: Array<{ id: string; searchConfig: string }>
  ): Promise<number> {
    if (rows.length === 0) return 0
    const result = await client.query(sql`
      UPDATE attachment_extractions e
      SET search_config = v.search_config
      FROM UNNEST(${rows.map((row) => row.id)}::text[], ${rows.map((row) => row.searchConfig)}::text[]) AS v(id, search_config)
      WHERE e.id = v.id AND e.workspace_id = ${workspaceId} AND e.search_config IS NULL
    `)
    return result.rowCount ?? 0
  },

  async updateSummaryEmbedding(
    client: Querier,
    workspaceId: string,
    attachmentId: string,
    embedding: number[]
  ): Promise<boolean> {
    const embeddingLiteral = `[${embedding.join(",")}]`
    const result = await client.query(sql`
      UPDATE attachment_extractions
      SET summary_embedding = ${embeddingLiteral}::vector,
          updated_at = NOW()
      WHERE attachment_id = ${attachmentId}
        AND workspace_id = ${workspaceId}
    `)
    return (result.rowCount ?? 0) > 0
  },
}
