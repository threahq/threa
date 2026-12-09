import { z } from "zod"

export const MAX_E2E_CIPHERTEXT_BASE64_BYTES = 1_000_000
export const MAX_E2E_RECIPIENTS = 100
export const MAX_E2E_RECIPIENT_FIELD_BYTES = 4096

const e2eRecipientSchema = z.object({
  recipientKeyId: z.string().min(1).max(256),
  enc: z.string().min(1).max(MAX_E2E_RECIPIENT_FIELD_BYTES),
  ct: z.string().min(1).max(MAX_E2E_RECIPIENT_FIELD_BYTES),
})

export const e2eEnvelopeV1Schema = z.object({
  v: z.number().int().positive(),
  ciphertext: z.string().min(1).max(MAX_E2E_CIPHERTEXT_BASE64_BYTES),
  iv: z.string().min(1).max(64),
  aad: z.string().max(4096),
  recipients: z.array(e2eRecipientSchema).min(1).max(MAX_E2E_RECIPIENTS),
})

export const e2eEnvelopeV2Schema = z.object({
  v: z.number().int().positive(),
  keyGeneration: z.number().int().nonnegative(),
  iv: z.string().min(1).max(64),
  aad: z.string().min(1).max(4096),
})

export const e2eEnvelopeSchema = z.union([e2eEnvelopeV2Schema, e2eEnvelopeV1Schema])

export const sealedBodySchema = z.object({
  ciphertext: z.string().min(1, "ciphertext is required").max(MAX_E2E_CIPHERTEXT_BASE64_BYTES),
  envelope: e2eEnvelopeV2Schema,
})
