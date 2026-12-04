/** Largest attachment whose bytes are read into memory for extraction or model input */
export const EXTRACTION_MAX_SIZE_BYTES = 100 * 1024 * 1024

export function exceedsExtractionCeiling(sizeBytes: number): boolean {
  return sizeBytes > EXTRACTION_MAX_SIZE_BYTES
}
