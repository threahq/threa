import { z } from "zod"

export const EXCEL_SUMMARY_MODEL_ID = "openrouter:openai/gpt-6-luna"

export const EXCEL_SUMMARY_TEMPERATURE = 0.3

export const EXCEL_MIME_TYPES = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/vnd.ms-excel", // .xls
  "application/vnd.ms-excel.sheet.macroEnabled.12", // .xlsm
] as const

export const EXCEL_EXTENSIONS = [".xlsx", ".xls", ".xlsm"] as const

/**
 * xlsx shares PK magic bytes with docx (both are ZIP archives).
 * Format detection after routing uses internal ZIP structure to distinguish.
 */
export const EXCEL_MAGIC_BYTES = {
  /** XLSX/XLSM: ZIP archive starting with PK (0x50 0x4B) */
  xlsx: [0x50, 0x4b, 0x03, 0x04] as const,
  /** XLS: OLE compound document */
  xls: [0xd0, 0xcf, 0x11, 0xe0] as const,
} as const

/**
 * Thresholds based on total cells across all sheets: tabular data is dense, so
 * cell count is more meaningful than byte count.
 */
export const EXCEL_SIZE_THRESHOLDS = {
  smallCells: 5_000,
  mediumCells: 20_000,
} as const

export const EXCEL_SHEET_THRESHOLDS = {
  alwaysFullRows: 100,
  alwaysSampleRows: 1_000,
} as const

export const EXCEL_SAMPLE_ROWS = 5

export const EXCEL_MAX_ROWS_PER_REQUEST = 500

/**
 * Treats "application/octet-stream" as Excel when the extension matches, since
 * some clients upload spreadsheets with a generic MIME type.
 */
export function isExcelAttachment(mimeType: string, filename: string): boolean {
  if (EXCEL_MIME_TYPES.includes(mimeType as (typeof EXCEL_MIME_TYPES)[number])) {
    return true
  }

  if (mimeType === "application/octet-stream") {
    const lowerFilename = filename.toLowerCase()
    return EXCEL_EXTENSIONS.some((ext) => lowerFilename.endsWith(ext))
  }

  return false
}

export const excelSummarySchema = z.object({
  summary: z.string().describe("2-3 sentence summary of the workbook content"),
  keyTopics: z.array(z.string()).describe("Main topics or data categories covered"),
})

export const EXCEL_SUMMARY_SYSTEM_PROMPT = `You are a data analysis specialist. Analyze the provided Excel workbook content and create a structured summary.

Guidelines:
- Write a 2-3 sentence summary capturing the main purpose and content of the workbook
- List key topics or data categories covered
- Be factual and concise
- Focus on information that would help someone understand what the workbook contains without opening it`

export const EXCEL_SUMMARY_USER_PROMPT = `Summarize this Excel workbook. The file is named "{filename}" and contains {sheetCount} sheet(s) with approximately {totalRows} total rows and {totalCells} total cells.

Sheet overview:
{sheetOverview}

Sample data:
{sampleData}`
