import { describe, test, expect } from "bun:test"
import { trimToCharBudget } from "./context-builder"

const msg = (contentMarkdown: string) => ({ contentMarkdown })

describe("trimToCharBudget", () => {
  test("keeps the newest suffix within budget, dropping older messages", () => {
    const messages = [msg("11111"), msg("22222"), msg("33333")]
    expect(trimToCharBudget(messages, 10)).toEqual([msg("22222"), msg("33333")])
  })

  test("always keeps at least the newest message even when it alone overflows", () => {
    const messages = [msg("old"), msg("x".repeat(50))]
    expect(trimToCharBudget(messages, 10)).toEqual([msg("x".repeat(50))])
  })
})
