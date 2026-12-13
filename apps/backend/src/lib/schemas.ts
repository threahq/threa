import { z } from "zod"
import {
  STREAM_TYPES,
  STREAM_PURPOSES,
  VISIBILITY_OPTIONS,
  COMPANION_MODES,
  MEMORY_MODES,
  NOTIFICATION_LEVELS,
  parseHHMM,
  isStatusContentful,
  STATUS_TEXT_MAX_LENGTH,
  MAX_STATUS_PRESETS,
  BOT_INPUT_UPDATE_MODES,
  AGENT_MODEL_MAX_LENGTH,
} from "@threahq/types"

const SINGLE_PRINTABLE_TOKEN = /^[^\s\p{C}]+$/u

export const agentModelSchema = z
  .string()
  .max(AGENT_MODEL_MAX_LENGTH)
  .regex(SINGLE_PRINTABLE_TOKEN, "A model is one printable token without spaces")

export const streamTypeSchema = z.enum(STREAM_TYPES)
export const streamPurposeSchema = z.enum(STREAM_PURPOSES)
export const visibilitySchema = z.enum(VISIBILITY_OPTIONS)
export const companionModeSchema = z.enum(COMPANION_MODES)
export const memoryModeSchema = z.enum(MEMORY_MODES)

export const notificationLevelSchema = z.enum(NOTIFICATION_LEVELS)

const hhmmSchema = z.string().refine((v) => parseHHMM(v) !== null, "Must be HH:MM (24h)")
const shiftIntervalSchema = z
  .object({ start: hhmmSchema, end: hhmmSchema })
  .refine((s) => parseHHMM(s.end)! > parseHHMM(s.start)!, { message: "Shift end must be after start" })

const dayShiftsSchema = z.array(shiftIntervalSchema).max(6)
export const workScheduleSchema = z.object({
  days: z.object({
    0: dayShiftsSchema,
    1: dayShiftsSchema,
    2: dayShiftsSchema,
    3: dayShiftsSchema,
    4: dayShiftsSchema,
    5: dayShiftsSchema,
    6: dayShiftsSchema,
  }),
})

const E2E_PUBLIC_KEY_BASE64_LEN = 44
const e2ePublicKeySchema = z
  .string()
  .length(E2E_PUBLIC_KEY_BASE64_LEN)
  .regex(/^[A-Za-z0-9+/]{43}=$/, "publicKey must be a 32-byte X25519 key (base64)")

export const botIdentityKeyFields = {
  publicKey: e2ePublicKeySchema.optional(),
  publicKeyId: z.string().min(1).max(128).optional(),
} as const

export const MAX_RUNTIME_E2E_KEYS = 32
export const botE2eKeyringFields = {
  e2eKeys: z
    .array(
      z.object({
        keyId: z.string().min(1).max(128),
        publicKey: e2ePublicKeySchema,
        streamId: z.string().min(1).max(64).optional(),
      })
    )
    .max(MAX_RUNTIME_E2E_KEYS)
    .refine((keys) => new Set(keys.map((key) => key.keyId)).size === keys.length, "e2eKeys must have distinct keyIds")
    .optional(),
} as const

export function bothOrNeitherBotIdentityKey(v: { publicKey?: string; publicKeyId?: string }): boolean {
  return (v.publicKey === undefined) === (v.publicKeyId === undefined)
}

export const statusDurationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("duration"),
    minutes: z
      .number()
      .int()
      .positive()
      .max(7 * 24 * 60),
  }),
  z.object({
    kind: z.literal("calendar"),
    calendar: z.enum(["tomorrow-start", "next-week-start", "next-working-day-start"]),
  }),
])

const statusEmojiSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => !value.includes(":"), { message: "Emoji shortcode must not include colons" })
  .nullable()
const statusTextSchema = z.string().max(STATUS_TEXT_MAX_LENGTH).nullable()

export const statusPresetSchema = z
  .object({
    id: z.string().min(1).max(64),
    emoji: statusEmojiSchema,
    text: statusTextSchema,
    defaultDuration: statusDurationSchema.nullable(),
    pausesNotifications: z.boolean().optional().default(false),
  })
  .refine((p) => isStatusContentful(p), { message: "A status needs an emoji or text" })

export const statusPresetsSchema = z.array(statusPresetSchema).max(MAX_STATUS_PRESETS)

const MAX_STATUS_EXPIRY_MS = 366 * 24 * 60 * 60 * 1000

export const setStatusSchema = z
  .object({
    emoji: statusEmojiSchema,
    text: z
      .string()
      .max(STATUS_TEXT_MAX_LENGTH)
      .transform((v) => (v.trim().length === 0 ? null : v.trim()))
      .nullable(),
    expiresAt: z.string().datetime().nullable(),
    pausesNotifications: z.boolean().optional().default(false),
  })
  .refine((s) => isStatusContentful(s), { message: "A status needs an emoji or text" })
  .refine((s) => !s.expiresAt || new Date(s.expiresAt).getTime() <= Date.now() + MAX_STATUS_EXPIRY_MS, {
    message: "Status expiry is too far in the future",
    path: ["expiresAt"],
  })

export const setNotificationPauseSchema = z
  .object({
    until: z.string().datetime().nullable(),
  })
  .refine((s) => !s.until || new Date(s.until).getTime() <= Date.now() + MAX_STATUS_EXPIRY_MS, {
    message: "Pause window is too far in the future",
    path: ["until"],
  })

export const botRuntimeManifestSchema = z.object({
  output: z.object({
    reply: z.boolean().optional().default(true),
    trace: z.boolean().optional().default(true),
    sources: z.boolean().optional().default(false),
  }),
  input: z.object({ updates: z.enum(BOT_INPUT_UPDATE_MODES) }).optional(),
})
