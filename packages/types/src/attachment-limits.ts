import { z } from "zod"

export const signUploadPartsSchema = z.object({
  partNumbers: z
    .array(z.number().int())
    .max(40)
    .refine((numbers) => new Set(numbers).size === numbers.length, "Part numbers must be unique"),
})

export const ATTACHMENT_SINGLE_REQUEST_MAX_BYTES = 100 * 1024 * 1024

export const ATTACHMENT_PROCESSING_MAX_BYTES = 100 * 1024 * 1024
