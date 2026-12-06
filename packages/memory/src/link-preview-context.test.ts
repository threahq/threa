import { describe, expect, it } from "bun:test"
import { renderLinkPreviewContext, type LinkPreviewContext } from "./link-preview-context"

function preview(overrides: Partial<LinkPreviewContext> = {}): LinkPreviewContext {
  return {
    url: "https://x.com/example/status/123",
    title: "Example",
    description: "The actual subject of the linked post.",
    siteName: "X",
    ...overrides,
  }
}

describe("renderLinkPreviewContext", () => {
  it("renders the same textual metadata used by a link-preview card", () => {
    expect(renderLinkPreviewContext([preview()])).toBe(
      '<link-preview url="https://x.com/example/status/123" site="X" title="Example">\nThe actual subject of the linked post.\n</link-preview>'
    )
  })

  it("escapes metadata and omits empty cards", () => {
    expect(
      renderLinkPreviewContext([
        preview({
          url: "https://example.com/?a=1&b=2",
          title: 'A <title> "quoted"',
          description: "x & y",
          siteName: null,
        }),
        preview({ title: null, description: null, siteName: null }),
      ])
    ).toBe(
      '<link-preview url="https://example.com/?a=1&amp;b=2" title="A &lt;title&gt; &quot;quoted&quot;">\nx &amp; y\n</link-preview>'
    )
  })
})
