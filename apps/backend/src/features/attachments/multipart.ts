import { ATTACHMENT_SINGLE_REQUEST_MAX_BYTES } from "@threahq/types"

const MIB = 1024 * 1024

/** S3's single PutObject and CopyObject both stop at 5 GiB, and the persona copy uses CopyObject. */
export const LARGE_UPLOAD_MAX_SIZE_BYTES = 5 * 1024 * MIB
export const MULTIPART_PART_SIZE_BYTES = 16 * MIB
export const MULTIPART_THRESHOLD_BYTES = 32 * MIB
export const MULTIPART_URL_EXPIRES_SECONDS = 3600

export function multipartPartCount(sizeBytes: number, partSizeBytes: number): number {
  return Math.ceil(sizeBytes / partSizeBytes)
}

/** Byte length of a 1-based part; the last part carries the remainder. */
export function multipartPartLength(sizeBytes: number, partSizeBytes: number, partNumber: number): number {
  const start = (partNumber - 1) * partSizeBytes
  return Math.min(partSizeBytes, sizeBytes - start)
}

export function maxReservableSizeBytes(params: { e2e: boolean }): number {
  return params.e2e ? ATTACHMENT_SINGLE_REQUEST_MAX_BYTES : LARGE_UPLOAD_MAX_SIZE_BYTES
}

export function shouldOfferMultipart(params: { sizeBytes: number; e2e: boolean }): boolean {
  return !params.e2e && params.sizeBytes > MULTIPART_THRESHOLD_BYTES
}
