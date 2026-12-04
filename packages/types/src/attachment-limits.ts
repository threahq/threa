/** Largest attachment accepted in one request (no multipart, and every end-to-end encrypted upload). */
export const ATTACHMENT_SINGLE_REQUEST_MAX_BYTES = 100 * 1024 * 1024

/** Largest attachment whose bytes are read into memory for extraction, thumbnails or model input. */
export const ATTACHMENT_PROCESSING_MAX_BYTES = 100 * 1024 * 1024
