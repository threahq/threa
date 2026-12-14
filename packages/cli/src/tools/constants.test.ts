import { expect, test } from "bun:test"
import * as types from "@threahq/types"
import * as mirror from "./constants"

const SOURCES = {
  CALLBACK_TOKEN_HEADER: types.THREA_CALLBACK_TOKEN_HEADER,
  VERSION_HEADER: types.THREA_VERSION_HEADER,
  APPROVAL_HEADER: types.THREA_APPROVAL_HEADER,
  IDEMPOTENCY_KEY_HEADER: types.IDEMPOTENCY_KEY_HEADER,
  STREAM_TYPES: types.STREAM_TYPES,
  VISIBILITIES: types.VISIBILITY_OPTIONS,
  CONVERSATION_STATUSES: types.CONVERSATION_STATUSES,
  MEMO_TYPES: types.MEMO_TYPES,
  KNOWLEDGE_TYPES: types.KNOWLEDGE_TYPES,
  MEMO_SCOPES: types.MEMO_SCOPES,
  EXTRACTION_CONTENT_TYPES: types.EXTRACTION_CONTENT_TYPES,
  EMOJI_TYPE_FILTERS: ["all", ...types.EMOJI_TYPES],
}

test("every constant the CLI mirrors equals its @threahq/types source", () => {
  expect<Record<string, unknown>>({ ...mirror }).toEqual(SOURCES)
})
