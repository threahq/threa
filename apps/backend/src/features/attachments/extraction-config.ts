import { ATTACHMENT_PROCESSING_MAX_BYTES } from "@threahq/types"

export function exceedsExtractionCeiling(sizeBytes: number): boolean {
  return sizeBytes > ATTACHMENT_PROCESSING_MAX_BYTES
}
