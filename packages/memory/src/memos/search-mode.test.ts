import { describe, expect, it } from "bun:test"

import { MEMO_KNOWLEDGE_TYPE_BOOST, MEMO_SEARCH_MODES } from "./config"

describe("resolveMemoSearchMode", () => {
  it("keeps candidate pool >= final limit so trim never starves results", () => {
    for (const mode of Object.values(MEMO_SEARCH_MODES)) {
      expect(mode.candidatePoolSize).toBeGreaterThanOrEqual(mode.limit)
    }
  })
})

describe("structural boost maps", () => {
  it("should never rank an action item above a decision", () => {
    expect(MEMO_KNOWLEDGE_TYPE_BOOST.action_item).toBeLessThan(MEMO_KNOWLEDGE_TYPE_BOOST.decision)
  })
})
