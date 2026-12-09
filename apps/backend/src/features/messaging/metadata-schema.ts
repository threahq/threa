import { z } from "zod"

export const MESSAGE_METADATA_MAX_KEYS = 20
export const MESSAGE_METADATA_MAX_KEY_LENGTH = 64
export const MESSAGE_METADATA_MAX_VALUE_LENGTH = 256
export const MESSAGE_METADATA_MAX_SERIALIZED_BYTES = 4096
export const MESSAGE_METADATA_RESERVED_PREFIX = "threa."

const METADATA_KEY_PATTERN = /^[a-zA-Z0-9_.\-:]+$/

export const messageMetadataSchema = z
  .record(
    z
      .string()
      .min(1, "metadata keys must be non-empty")
      .max(
        MESSAGE_METADATA_MAX_KEY_LENGTH,
        `metadata keys must be at most ${MESSAGE_METADATA_MAX_KEY_LENGTH} characters`
      )
      .regex(METADATA_KEY_PATTERN, "metadata keys may only contain letters, digits, and _.-:"),
    z
      .string()
      .max(
        MESSAGE_METADATA_MAX_VALUE_LENGTH,
        `metadata values must be at most ${MESSAGE_METADATA_MAX_VALUE_LENGTH} characters`
      )
  )
  .refine((m) => !Object.keys(m).some((k) => k.startsWith(MESSAGE_METADATA_RESERVED_PREFIX)), {
    message: `metadata keys starting with "${MESSAGE_METADATA_RESERVED_PREFIX}" are reserved`,
  })
  .refine((m) => Object.keys(m).length <= MESSAGE_METADATA_MAX_KEYS, {
    message: `metadata may contain at most ${MESSAGE_METADATA_MAX_KEYS} keys`,
  })
  .refine((m) => JSON.stringify(m).length <= MESSAGE_METADATA_MAX_SERIALIZED_BYTES, {
    message: `metadata exceeds ${MESSAGE_METADATA_MAX_SERIALIZED_BYTES} serialized bytes`,
  })

export const messageMetadataFilterSchema = z
  .record(
    z
      .string()
      .min(1, "metadata keys must be non-empty")
      .max(MESSAGE_METADATA_MAX_KEY_LENGTH)
      .regex(METADATA_KEY_PATTERN, "metadata keys may only contain letters, digits, and _.-:"),
    z.string().max(MESSAGE_METADATA_MAX_VALUE_LENGTH)
  )
  .refine((m) => Object.keys(m).length > 0, { message: "metadata filter must have at least one key" })
  .refine((m) => Object.keys(m).length <= MESSAGE_METADATA_MAX_KEYS, {
    message: `metadata filter may contain at most ${MESSAGE_METADATA_MAX_KEYS} keys`,
  })

export const MESSAGE_METADATA_AGENT_BLOCK_AUTHORS_KEY = "threa.agent_block_authors"

export function withDerivedMessageMetadata(
  metadata: Record<string, string> | undefined,
  agentBlockAuthorIds: string[]
): Record<string, string> | undefined {
  const kept: string[] = []
  for (const authorId of agentBlockAuthorIds) {
    const next = kept.length === 0 ? authorId : `${kept.join(",")},${authorId}`
    if (next.length > MESSAGE_METADATA_MAX_VALUE_LENGTH) break
    kept.push(authorId)
  }
  const merged = {
    ...(metadata ?? {}),
    ...(kept.length > 0 && { [MESSAGE_METADATA_AGENT_BLOCK_AUTHORS_KEY]: kept.join(",") }),
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

export const MESSAGE_METADATA_COMMAND_KEY = "threa.command"

export const MESSAGE_METADATA_REPLY_IN_THREAD_KEY = "threa.reply_in_thread"
