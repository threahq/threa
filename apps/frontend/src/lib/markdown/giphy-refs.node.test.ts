import { describe, expect, it } from "vitest"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { extractGiphyRefs } from "./giphy-refs"

const GIF_URL = "https://media3.giphy.com/media/abc123/200w.gif?cid=xyz&rid=200w.gif"

// Build markdown through the real serializer so the test tracks the actual
// `giphy:` wire format rather than a hand-written guess.
function giphyMarkdown(giphyUrl: string, title: string): string {
  return serializeToMarkdown({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "giphyEmbed", attrs: { giphyUrl, title } }] }],
  })
}

describe("extractGiphyRefs", () => {
  it("extracts a giphy ref with its title", () => {
    expect(extractGiphyRefs(giphyMarkdown(GIF_URL, "happy cat"))).toEqual([{ giphyUrl: GIF_URL, title: "happy cat" }])
  })

  it("skips non-Giphy hosts", () => {
    expect(extractGiphyRefs("[evil](giphy:https%3A%2F%2Fevil.example.com%2Fx.gif)")).toEqual([])
  })
})
