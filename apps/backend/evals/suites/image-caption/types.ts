import type { ExtractionContentType } from "@threahq/types"
import type { ImageAnalysisOutput } from "../../../src/features/attachments"

export interface ImageCaptionInput {
  fixture: string
  description: string
}

export interface ImageCaptionOutput {
  input: ImageCaptionInput
  analysis: ImageAnalysisOutput | null
  flatText: string | null
  error?: string
}

export interface ImageCaptionExpected {
  contentType: ExtractionContentType
  requiredText: string[]
  summaryMentions: string[]
  structuredData: "required" | "absent"
  forbiddenText?: string[]
}
