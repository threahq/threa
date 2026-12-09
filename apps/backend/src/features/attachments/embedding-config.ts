import { ExtractionContentTypes, type ExtractionContentType } from "@threahq/types"

const INELIGIBLE_CONTENT_TYPES = new Set<ExtractionContentType>([
  ExtractionContentTypes.PHOTO,
  ExtractionContentTypes.OTHER,
])

export function isContentTypeEmbeddable(contentType: ExtractionContentType): boolean {
  return !INELIGIBLE_CONTENT_TYPES.has(contentType)
}

export const MIN_SUMMARY_LENGTH = 10
