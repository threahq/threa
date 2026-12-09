import { describe, expect, it } from "bun:test"
import type { JSONContent } from "@threahq/types"
import { extractGiphyRefs, extractMemoRefs } from "./extractors"
import { parseMarkdown, serializeToMarkdown } from "./markdown"
import { parseGiphyHref } from "./pointer-urls"

const LEGACY_GIPHY_REF_PATTERN = /\[((?:\\.|[^\\\]])+)\]\(giphy:([^)\s]+)\)/g
const LEGACY_MEMO_REF_PATTERN = /\[((?:\\.|[^\\\]])+)\]\(memo:([\w-]+)\)/g

function legacyExtractGiphyRefs(markdown: string) {
  const refs: Array<{ giphyUrl: string; title: string; width?: number; height?: number }> = []
  const seen = new Set<string>()
  for (const match of markdown.matchAll(LEGACY_GIPHY_REF_PATTERN)) {
    const parsed = parseGiphyHref(`giphy:${match[2]}`)
    if (!parsed || seen.has(parsed.giphyUrl)) continue
    seen.add(parsed.giphyUrl)
    const title = match[1].replace(/\\([\]\\])/g, "$1")
    refs.push({ giphyUrl: parsed.giphyUrl, title, width: parsed.width, height: parsed.height })
  }
  return refs
}

function legacyExtractMemoRefs(markdown: string) {
  const refs: Array<{ memoId: string; title: string }> = []
  const seen = new Set<string>()
  for (const match of markdown.matchAll(LEGACY_MEMO_REF_PATTERN)) {
    const memoId = match[2]
    if (seen.has(memoId)) continue
    seen.add(memoId)
    refs.push({ memoId, title: match[1].replace(/\\([\]\\])/g, "$1") })
  }
  return refs
}

const GIF_URL = "https://media3.giphy.com/media/abc123/200w.gif?cid=xyz&rid=200w.gif"

const doc = (...inline: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: inline }],
})
const gif = (attrs: Record<string, unknown>): JSONContent => ({ type: "giphyEmbed", attrs })
const memo = (attrs: Record<string, unknown>): JSONContent => ({ type: "memoEmbed", attrs })
const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({ type: "text", text: value, marks })

const DOCUMENTS: Record<string, JSONContent> = {
  "a titled gif": doc(gif({ giphyUrl: GIF_URL, title: "happy cat" })),
  "a gif with dimensions": doc(gif({ giphyUrl: GIF_URL, title: "dims", width: 480, height: 270 })),
  "a gif with one dimension": doc(gif({ giphyUrl: GIF_URL, title: "half", width: 480 })),
  "a gif with fractional dimensions": doc(gif({ giphyUrl: GIF_URL, width: 10.5, height: 4 })),
  "an untitled gif": doc(gif({ giphyUrl: GIF_URL })),
  "a gif titled with brackets, backslashes and a newline": doc(gif({ giphyUrl: GIF_URL, title: " a [b] \\c\nd " })),
  "a gif titled only with brackets": doc(gif({ giphyUrl: GIF_URL, title: "[]" })),
  "a gif url with parens and spaces": doc(gif({ giphyUrl: "https://media.giphy.com/media/a (b)/giphy.gif" })),
  "the same gif twice, first title wins": doc(
    gif({ giphyUrl: GIF_URL, title: "first" }),
    text(" and "),
    gif({ giphyUrl: GIF_URL, title: "second" })
  ),
  "two gifs in document order": {
    type: "doc",
    content: [
      { type: "paragraph", content: [gif({ giphyUrl: "https://media.giphy.com/a.gif", title: "first" })] },
      {
        type: "blockquote",
        content: [{ type: "paragraph", content: [gif({ giphyUrl: "https://giphy.com/b.gif", title: "second" })] }],
      },
    ],
  },
  "a gif off giphy's CDN": doc(gif({ giphyUrl: "https://evil.example.com/x.gif", title: "evil" })),
  "a gif over http": doc(gif({ giphyUrl: "http://media.giphy.com/x.gif", title: "plain" })),
  "a gif with an unparseable url": doc(gif({ giphyUrl: "not a url" })),
  "a titled memo": doc(memo({ memoId: "memo_01ABC", title: "Auth rewrite" }), text(" See above.")),
  "a memo titled with brackets and backslashes": doc(memo({ memoId: "memo_01ABC", title: "Auth [v2]\\rewrite" })),
  "an untitled memo": doc(memo({ memoId: "memo_01ABC" })),
  "an empty-titled memo": doc(memo({ memoId: "memo_01ABC", title: "" })),
  "the same memo twice, first title wins": doc(
    memo({ memoId: "memo_01ABC", title: "Auth rewrite" }),
    text(" ... again "),
    memo({ memoId: "memo_01ABC", title: "Other" })
  ),
  "memos in nested blocks and under marks": {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [{ type: "paragraph", content: [memo({ memoId: "memo_1", title: "one" })] }] },
        ],
      },
      { type: "paragraph", content: [text("bold ", [{ type: "bold" }]), memo({ memoId: "memo_2", title: "two" })] },
    ],
  },
  "memos and gifs together": doc(
    memo({ memoId: "memo_1", title: "one" }),
    text(" "),
    gif({ giphyUrl: GIF_URL, title: "cat" }),
    text(" "),
    memo({ memoId: "memo_2", title: "two" })
  ),
  "plain prose": doc(text("no references here, just [brackets](https://example.com)")),
}

const MARKDOWN: Record<string, string> = {
  "a memo reference in prose": "See [Auth rewrite](memo:memo_01ABC) for details",
  "a memo title with escaped brackets and backslashes": "[Auth [v2\\]\\\\rewrite](memo:memo_01ABC)",
  "a repeated memo reference": "[Auth rewrite](memo:memo_01ABC) ... again [Auth rewrite](memo:memo_01ABC)",
  "the memo round-trip fixture": "[Auth rewrite](memo:memo_01ABC)\n\nSee above.",
  "a gif pointer off giphy's CDN": "[evil](giphy:https%3A%2F%2Fevil.example.com%2Fx.gif)",
  "a gif pointer with dimensions": `[cat](giphy:${encodeURIComponent(GIF_URL)}?w=480&h=270)`,
  "a gif pointer under bold": `**[cat](giphy:${encodeURIComponent(GIF_URL)})**`,
  "a memo in a list": "- [one](memo:memo_1)\n- [two](memo:memo_2)",
  "a memo in a quote": "> [one](memo:memo_1)",
}

describe("JSON ref extractors agree with the markdown extractors they replace", () => {
  it.each(Object.entries(DOCUMENTS))("contentJson: %s", (_, content) => {
    const markdown = serializeToMarkdown(content)

    expect({ giphy: extractGiphyRefs(content), memo: extractMemoRefs(content) }).toEqual({
      giphy: legacyExtractGiphyRefs(markdown),
      memo: legacyExtractMemoRefs(markdown),
    })
  })

  it.each(Object.entries(MARKDOWN))("markdown-authored: %s", (_, markdown) => {
    const content = parseMarkdown(markdown)

    expect({ giphy: extractGiphyRefs(content), memo: extractMemoRefs(content) }).toEqual({
      giphy: legacyExtractGiphyRefs(markdown),
      memo: legacyExtractMemoRefs(markdown),
    })
  })

  it("a reference written inside code is code, not a card", () => {
    const content: JSONContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [text("[x](memo:memo_1)", [{ type: "code" }])] },
        { type: "codeBlock", content: [text(`[y](giphy:${encodeURIComponent(GIF_URL)})`)] },
      ],
    }

    const markdown = serializeToMarkdown(content)

    expect({
      legacy: { giphy: legacyExtractGiphyRefs(markdown).length, memo: legacyExtractMemoRefs(markdown).length },
      json: { giphy: extractGiphyRefs(content), memo: extractMemoRefs(content) },
    }).toEqual({ legacy: { giphy: 1, memo: 1 }, json: { giphy: [], memo: [] } })
  })
})
