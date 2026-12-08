import { describe, expect, test } from "bun:test"
import {
  messageMetadataSchema,
  messageMetadataFilterSchema,
  MESSAGE_METADATA_MAX_VALUE_LENGTH,
  MESSAGE_METADATA_RESERVED_PREFIX,
  MESSAGE_METADATA_AGENT_BLOCK_AUTHORS_KEY,
  withDerivedMessageMetadata,
} from "./metadata-schema"

describe("messageMetadataSchema (create)", () => {
  test("rejects keys under the reserved threa.* prefix", () => {
    const result = messageMetadataSchema.safeParse({ [`${MESSAGE_METADATA_RESERVED_PREFIX}source`]: "github" })
    expect(result.success).toBe(false)
  })
})

describe("messageMetadataFilterSchema (query)", () => {
  test("rejects empty filter (would match every message with metadata)", () => {
    const result = messageMetadataFilterSchema.safeParse({})
    expect(result.success).toBe(false)
  })
})

describe("withDerivedMessageMetadata", () => {
  test("marks the agents a message carries, alongside caller metadata", () => {
    expect(withDerivedMessageMetadata({ source: "github" }, ["persona_1", "bot_2"])).toEqual({
      source: "github",
      [MESSAGE_METADATA_AGENT_BLOCK_AUTHORS_KEY]: "persona_1,bot_2",
    })
  })

  test("drops whole ids rather than truncating one into a different actor", () => {
    const long = Array.from({ length: 12 }, (_, i) => `persona_${String(i).padStart(30, "0")}`)
    const value = withDerivedMessageMetadata(undefined, long)?.[MESSAGE_METADATA_AGENT_BLOCK_AUTHORS_KEY] ?? ""
    expect(value.length).toBeLessThanOrEqual(MESSAGE_METADATA_MAX_VALUE_LENGTH)
    expect(value.split(",").every((id) => long.includes(id))).toBe(true)
  })
})
