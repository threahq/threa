import { describe, it, expect } from "vitest"
import { cn, escapeHtml } from "./utils"

describe("escapeHtml", () => {
  it("should handle multiple escapes in one string", () => {
    expect(escapeHtml("<div>Tom & Jerry</div>")).toBe("&lt;div&gt;Tom &amp; Jerry&lt;/div&gt;")
  })
})

describe("cn", () => {
  it("lets a className radius override a component's named radius", () => {
    expect(cn("rounded-button", "rounded-md")).toBe("rounded-md")
    expect(cn("rounded-md", "rounded-item")).toBe("rounded-item")
  })
})
