import { describe, it, expect } from "vitest"
import { stripMarkdown, stripMarkdownToInline } from "./strip"

describe("stripMarkdown", () => {
  it("removes bold and italic markers", () => {
    expect(stripMarkdown("**Deploy succeeded** on _main_")).toBe("Deploy succeeded on main")
  })

  it("preserves underscores that are part of identifiers", () => {
    expect(stripMarkdown(":white_check_mark: Deploy Cloudflare succeeded")).toBe(
      ":white_check_mark: Deploy Cloudflare succeeded"
    )
  })
})

describe("stripMarkdownToInline", () => {
  it("should drop the backslash of a hard break", () => {
    expect(stripMarkdownToInline("line one\\\nline two")).toBe("line one line two")
  })

  it("resolves emoji shortcodes when a resolver is provided", () => {
    const toEmoji = (shortcode: string) => (shortcode === "white_check_mark" ? "✅" : null)
    expect(stripMarkdownToInline(":white_check_mark: **Deploy succeeded**", toEmoji)).toBe("✅ Deploy succeeded")
  })
})
