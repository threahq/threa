import { z } from "zod"

/** Body of a request to sign upload parts, on the internal and the public route. */
export const signUploadPartsSchema = z.object({
  partNumbers: z
    .array(z.number().int())
    .max(40)
    .refine((numbers) => new Set(numbers).size === numbers.length, "Part numbers must be unique"),
})

/** Largest attachment accepted in one request (no multipart, and every end-to-end encrypted upload). */
export const ATTACHMENT_SINGLE_REQUEST_MAX_BYTES = 100 * 1024 * 1024

/** Largest attachment whose bytes are read into memory for extraction, thumbnails or model input. */
export const ATTACHMENT_PROCESSING_MAX_BYTES = 100 * 1024 * 1024
