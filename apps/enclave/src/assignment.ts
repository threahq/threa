import { z } from "zod"
import {
  AUTHOR_TYPES,
  DATE_FORMAT_OPTIONS,
  ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS,
  ENCLAVE_ASSIGNMENT_MAX_HISTORY_MESSAGES,
  ENCLAVE_ASSIGNMENT_MAX_INLINE_ATTACHMENTS,
  EnclaveNamingInstructionSchema,
  TIME_FORMAT_OPTIONS,
  TOOL_PRIVACY_CATEGORIES,
} from "@threahq/types"

const MAX_HISTORY_MESSAGES = ENCLAVE_ASSIGNMENT_MAX_HISTORY_MESSAGES
const MAX_WRAP_RECIPIENTS = 64
const MAX_SYSTEM_PROMPT_CHARS = 100_000
const MAX_MODEL_ID_CHARS = 200
const MAX_FALLBACK_MODELS = 8
const MAX_COMPLETION_TOKENS = ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS
const MAX_INLINE_ATTACHMENTS = ENCLAVE_ASSIGNMENT_MAX_INLINE_ATTACHMENTS
const MAX_RECENT_DIGESTS = 16
const MAX_WINDOW_CHARS = 1_000_000

const streamEnvelopeSchema = z.object({
  v: z.number(),
  keyGeneration: z.number().int().min(0),
  iv: z.string().min(1),
  aad: z.string().min(1),
})

const sealedMessageSchema = z.object({
  ciphertext: z.string().min(1),
  envelope: streamEnvelopeSchema,
})

const sealedStreamMessageSchema = sealedMessageSchema.extend({
  messageId: z.string().min(1),
  clientMessageId: z.string().min(1).optional(),
  authorId: z.string().min(1),
  authorType: z.enum(AUTHOR_TYPES),
  authorName: z.string(),
  createdAt: z.iso.datetime(),
})

export const sessionAssignmentSchema = z
  .object({
    sessionId: z.string().min(1),
    callbackToken: z.string().min(1),
    workspaceId: z.string().min(1),
    streamId: z.string().min(1),
    triggerStreamId: z.string().min(1).optional(),
    wraps: z
      .array(
        z.object({
          keyGeneration: z.number().int().min(0),
          wrapEnc: z.string().min(1),
          wrapCt: z.string().min(1),
        })
      )
      .min(1)
      .max(MAX_WRAP_RECIPIENTS),
    history: z
      .array(sealedStreamMessageSchema.extend({ sequence: z.string().regex(/^\d+$/) }))
      .max(MAX_HISTORY_MESSAGES),
    threadOpening: sealedStreamMessageSchema.optional(),
    prompt: sealedStreamMessageSchema,
    temporal: z
      .object({
        timezone: z.string().min(1),
        dateFormat: z.enum(DATE_FORMAT_OPTIONS),
        timeFormat: z.enum(TIME_FORMAT_OPTIONS),
      })
      .optional(),
    system: z.string().min(1).max(MAX_SYSTEM_PROMPT_CHARS),
    systemVolatile: z.string().max(MAX_SYSTEM_PROMPT_CHARS).optional(),
    model: z.string().min(1).max(MAX_MODEL_ID_CHARS),
    fallbackModels: z.array(z.string().min(1).max(MAX_MODEL_ID_CHARS)).max(MAX_FALLBACK_MODELS).default([]),
    temperature: z.number().min(0).max(2).optional(),
    maxTokens: z.number().int().min(1).max(MAX_COMPLETION_TOKENS).optional(),
    reply: z.object({
      keyGeneration: z.number().int().min(0),
      senderId: z.string().min(1),
    }),
    allowedToolCategories: z.array(z.enum(TOOL_PRIVACY_CATEGORIES)).optional(),
    trigger: z
      .object({
        messageId: z.string().min(1),
        authorName: z.string(),
        authorType: z.enum(AUTHOR_TYPES),
        createdAt: z.string().min(1),
      })
      .optional(),
    attachmentCiphertexts: z
      .array(z.object({ attachmentId: z.string().min(1), ciphertext: z.string().min(1) }))
      .max(MAX_INLINE_ATTACHMENTS)
      .optional(),
    naming: EnclaveNamingInstructionSchema.optional(),
    recentDigests: z
      .array(sealedMessageSchema.extend({ completedAt: z.string().min(1), stepId: z.string().min(1).optional() }))
      .max(MAX_RECENT_DIGESTS)
      .optional(),
    maxChars: z.number().int().min(1).max(MAX_WINDOW_CHARS).optional(),
    priorSummary: sealedMessageSchema.optional(),
    summaryCursor: z.string().regex(/^\d+$/).optional(),
  })
  .refine((a) => a.system.length + (a.systemVolatile?.length ?? 0) <= MAX_SYSTEM_PROMPT_CHARS, {
    message: `system + systemVolatile must not exceed ${MAX_SYSTEM_PROMPT_CHARS} characters`,
    path: ["systemVolatile"],
  })
