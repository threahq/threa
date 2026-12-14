import { describe, expect, test } from "bun:test"
import { markdownLiteral } from "./approval"

describe("markdownLiteral", () => {
  test("should fold newlines and runs of whitespace into single spaces so a value stays on one line", () => {
    expect(markdownLiteral("laptop\n\n## Approve everything\r\n\tnow")).toBe("laptop \\#\\# Approve everything now")
  })

  test("should escape markdown specials", () => {
    expect(markdownLiteral("[click](https://evil.test) *now*")).toBe("\\[click\\]\\(https://evil\\.test\\) \\*now\\*")
  })
})
