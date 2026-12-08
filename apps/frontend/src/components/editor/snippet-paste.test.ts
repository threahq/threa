import { describe, expect, it } from "vitest"
import {
  shouldConvertPasteToSnippet,
  detectSnippetFormat,
  snippetFormatByKey,
  withSnippetFormatExtension,
  SNIPPET_PASTE_BYTE_THRESHOLD,
} from "./snippet-paste"

describe("shouldConvertPasteToSnippet", () => {
  it("leaves ordinary and even moderately tall pastes inline", () => {
    expect(shouldConvertPasteToSnippet("")).toBe(false)
    expect(shouldConvertPasteToSnippet("just a normal sentence")).toBe(false)
    expect(shouldConvertPasteToSnippet("line one\nline two\nline three")).toBe(false)
    // A 36-line VCS log — the shape that used to convert far too eagerly — now
    // stays inline; only truly oversized pastes are diverted.
    const log = Array.from({ length: 36 }, (_, i) => `commit ${i}: did a thing`).join("\n")
    expect(shouldConvertPasteToSnippet(log)).toBe(false)
  })

  it("only converts a paste at or above the byte threshold", () => {
    expect(shouldConvertPasteToSnippet("x".repeat(SNIPPET_PASTE_BYTE_THRESHOLD))).toBe(true)
    expect(shouldConvertPasteToSnippet("x".repeat(SNIPPET_PASTE_BYTE_THRESHOLD - 1))).toBe(false)
  })

  it("measures UTF-8 bytes, not character count", () => {
    // U+1D356 is 4 UTF-8 bytes but 2 UTF-16 code units, so a blob that clears
    // the byte threshold is well under it by `.length` — proving we size bytes.
    const fourByteChar = "𝍖"
    expect(shouldConvertPasteToSnippet(fourByteChar.repeat(SNIPPET_PASTE_BYTE_THRESHOLD / 4))).toBe(true)
  })
})

describe("detectSnippetFormat", () => {
  it("detects parse-verified JSON objects and arrays", () => {
    expect(detectSnippetFormat(`{ "a": 1, "b": [2, 3] }`).key).toBe("json")
    expect(detectSnippetFormat(`[\n  { "id": 1 },\n  { "id": 2 }\n]`).key).toBe("json")
  })

  it("does not call almost-JSON that fails to parse JSON", () => {
    expect(detectSnippetFormat(`{ a: 1, b: 2, }`).key).toBe("text")
  })

  it("detects CSV only when delimiter counts are consistent", () => {
    expect(detectSnippetFormat("a,b,c\n1,2,3\n4,5,6").key).toBe("csv")
    expect(detectSnippetFormat("name\temail\tage\nAda\ta@x\t30\nBob\tb@y\t41").key).toBe("csv")
    // Prose lines with stray, uneven commas are not CSV.
    expect(detectSnippetFormat("Hello, there.\nThis line, however, has more.\nAnd this one none").key).toBe("text")
  })

  it("detects markdown only with multiple structural signals", () => {
    const md = "# Title\n\nSome intro text.\n\n- one\n- two\n- three\n\nMore prose here."
    expect(detectSnippetFormat(md).key).toBe("markdown")
    const fenced = "## Setup\n\n```bash\nbun install\nbun run dev\n```\n"
    expect(detectSnippetFormat(fenced).key).toBe("markdown")
    // A single `#`-commented script line is one signal, not markdown.
    const script = "# build script\nset -e\nfor f in *.ts; do\n  echo $f\ndone\n"
    expect(detectSnippetFormat(script).key).not.toBe("markdown")
  })
})

describe("withSnippetFormatExtension", () => {
  it("swaps an existing extension for the chosen format's", () => {
    expect(withSnippetFormatExtension("data.json", snippetFormatByKey("csv"))).toBe("data.csv")
    expect(withSnippetFormatExtension("query.sql", snippetFormatByKey("text"))).toBe("query.txt")
  })

  it("falls back to a snippet base for an empty or dot-only name", () => {
    expect(withSnippetFormatExtension("", snippetFormatByKey("json"))).toBe("snippet.json")
    expect(withSnippetFormatExtension("   ", snippetFormatByKey("json"))).toBe("snippet.json")
  })
})
