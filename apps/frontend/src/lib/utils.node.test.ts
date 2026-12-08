import { describe, it, expect } from "vitest"
import { escapeHtml } from "./utils"

describe("escapeHtml", () => {
  it("should handle multiple escapes in one string", () => {
    expect(escapeHtml("<div>Tom & Jerry</div>")).toBe("&lt;div&gt;Tom &amp; Jerry&lt;/div&gt;")
  })
})
