import { describe, it, expect } from "vitest"
import { composeBlockCollapseKey, hashMarkdownBlock } from "./markdown-block-context"

describe("hashMarkdownBlock", () => {
  it("returns a stable hash for identical content + namespace", () => {
    const a = hashMarkdownBlock("const x = 1", "typescript")
    const b = hashMarkdownBlock("const x = 1", "typescript")
    expect(a).toBe(b)
  })

  it("returns different hashes when content differs", () => {
    const a = hashMarkdownBlock("const x = 1", "typescript")
    const b = hashMarkdownBlock("const x = 2", "typescript")
    expect(a).not.toBe(b)
  })
})

describe("composeBlockCollapseKey", () => {
  it("encodes messageId, kind, and hash into a stable key", () => {
    const key = composeBlockCollapseKey("msg_1", "code", "abc")
    expect(key).toBe("msg_1:code:abc")
  })
})
