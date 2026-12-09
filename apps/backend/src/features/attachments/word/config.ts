import { z } from "zod"

export const WORD_SUMMARY_MODEL_ID = "openrouter:openai/gpt-6-luna"

export const WORD_SUMMARY_TEMPERATURE = 0.3

export const WORD_IMAGE_CAPTION_MODEL_ID = "openrouter:openai/gpt-5.6-luna"

export const WORD_IMAGE_CAPTION_TEMPERATURE = 0.1

export const WORD_MIME_TYPES = [
  "application/msword", // .doc
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
] as const

export const WORD_EXTENSIONS = [".doc", ".docx"] as const

export const WORD_MAGIC_BYTES = {
  /** DOCX: ZIP archive starting with PK (0x50 0x4B) */
  docx: [0x50, 0x4b, 0x03, 0x04] as const,
  /** DOC: OLE compound document */
  doc: [0xd0, 0xcf, 0x11, 0xe0] as const,
} as const

/**
 * Byte thresholds approximate token counts (1 token ~= 4 chars); kept in sync
 * with text processing for consistent injection strategy across file types.
 */
export const WORD_SIZE_THRESHOLDS = {
  smallBytes: 8 * 1024,
  mediumBytes: 32 * 1024,
} as const

/**
 * Treats "application/octet-stream" as Word when the extension matches, since
 * some clients upload documents with a generic MIME type.
 */
export function isWordAttachment(mimeType: string, filename: string): boolean {
  if (WORD_MIME_TYPES.includes(mimeType as (typeof WORD_MIME_TYPES)[number])) {
    return true
  }

  if (mimeType === "application/octet-stream") {
    const lowerFilename = filename.toLowerCase()
    return WORD_EXTENSIONS.some((ext) => lowerFilename.endsWith(ext))
  }

  return false
}

export const wordSummarySchema = z.object({
  summary: z.string().describe("2-3 sentence summary of the document content"),
  keyTopics: z.array(z.string()).describe("Main topics or concepts covered"),
})

export const embeddedImageCaptionSchema = z.object({
  caption: z.string().describe("Brief description of the image content"),
})

export const WORD_SUMMARY_SYSTEM_PROMPT = `You are a document summarization specialist. Analyze the provided Word document content and create a structured summary.

Guidelines:
- Write a 2-3 sentence summary capturing the main purpose and content
- List key topics or concepts covered
- Be factual and concise
- Focus on information that would help someone understand what the document contains without reading it`

export const WORD_SUMMARY_USER_PROMPT = `Summarize this Word document. The file is named "{filename}" and contains approximately {wordCount} words.

Content preview (first section):
{contentPreview}`

export const EMBEDDED_IMAGE_CAPTION_SYSTEM_PROMPT = `You are an image analysis specialist. Provide a brief, factual description of the image content that would help someone understand what the image shows in the context of a document.

Guidelines:
- Write a single sentence describing the image
- Focus on the main subject or content
- Be specific and factual
- Keep it concise (under 50 words)`

export const EMBEDDED_IMAGE_CAPTION_USER_PROMPT = `Describe this image briefly.`
