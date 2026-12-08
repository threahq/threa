import { describe, test, expect } from "bun:test"
import { getParser } from "./index"
import { PREVIEW_MAX_CHARS } from "./preview"

describe("markdownParser", () => {
  const parser = getParser("markdown")

  test("should extract headings", () => {
    const content = `# Title

Some intro text.

## Section 1

Content for section 1.

## Section 2

Content for section 2.

### Subsection 2.1

More content.`

    const result = parser.parse(content, "readme.md")

    expect(result.format).toBe("markdown")
    expect(result.sections.length).toBe(4)
    expect(result.sections[0].title).toBe("Title")
    expect(result.sections[1].title).toBe("Section 1")
    expect(result.sections[2].title).toBe("Section 2")
    expect(result.sections[3].title).toBe("Subsection 2.1")
  })
})

describe("jsonParser", () => {
  const parser = getParser("json")

  test("should parse object structure", () => {
    const content = JSON.stringify({ name: "test", value: 123, nested: { key: "val" } }, null, 2)
    const result = parser.parse(content, "config.json")

    expect(result.format).toBe("json")
    expect(result.structure).not.toBeNull()
    if (result.structure && "rootType" in result.structure) {
      expect(result.structure.rootType).toBe("object")
      expect(result.structure.topLevelKeys).toContain("name")
      expect(result.structure.topLevelKeys).toContain("value")
      expect(result.structure.topLevelKeys).toContain("nested")
    }
  })

  test("should handle invalid JSON gracefully", () => {
    const content = "{ invalid json"
    const result = parser.parse(content, "broken.json")

    expect(result.format).toBe("json")
    expect(result.structure).toBeNull()
  })
})

describe("csvParser", () => {
  const parser = getParser("csv")

  test("should extract headers and row count", () => {
    const content = `name,age,city
Alice,30,NYC
Bob,25,LA
Charlie,35,Chicago`

    const result = parser.parse(content, "data.csv")

    expect(result.format).toBe("csv")
    expect(result.structure).not.toBeNull()
    if (result.structure && "headers" in result.structure) {
      expect(result.structure.headers).toEqual(["name", "age", "city"])
      expect(result.structure.rowCount).toBe(3)
      expect(result.structure.sampleRows.length).toBe(3)
    }
  })

  test("should handle quoted fields", () => {
    const content = `name,description
"Alice","Hello, World"
"Bob","Quote: ""test"""`

    const result = parser.parse(content, "data.csv")

    expect(result.structure).not.toBeNull()
    if (result.structure && "sampleRows" in result.structure) {
      expect(result.structure.sampleRows[0][1]).toBe("Hello, World")
      expect(result.structure.sampleRows[1][1]).toBe('Quote: "test"')
    }
  })
})

describe("codeParser", () => {
  const parser = getParser("code")

  test("should detect TypeScript language", () => {
    const content = `import { foo } from "./foo"

export function bar() {
  return foo()
}

export const baz = 123`

    const result = parser.parse(content, "module.ts")

    expect(result.format).toBe("code")
    expect(result.structure).not.toBeNull()
    if (result.structure && "language" in result.structure) {
      expect(result.structure.language).toBe("typescript")
      expect(result.structure.imports).toContain('"./foo"')
      expect(result.structure.exports).toContain("bar")
      expect(result.structure.exports).toContain("baz")
    }
  })
})

describe("preview bounds", () => {
  // A line budget alone bounds nothing: minified HTML/JSON and single-line log
  // dumps put a whole file on one line. Production sent 278,480 prompt tokens
  // for one such HTML file before the character cap existed.
  const oneLongLine = "x".repeat(500_000)

  test("caps a single enormous line at the character ceiling", () => {
    const result = getParser("plain").parse(oneLongLine, "minified.html")

    expect(result.previewContent.length).toBeLessThanOrEqual(PREVIEW_MAX_CHARS + 32)
    expect(result.previewContent.endsWith("…[preview truncated]")).toBe(true)
  })

  test("caps every format, not just the one that was reported", () => {
    const cases: Array<[Parameters<typeof getParser>[0], string]> = [
      ["plain", "minified.html"],
      ["json", "logs.json"],
      ["csv", "rows.csv"],
      ["yaml", "config.yaml"],
      ["markdown", "notes.md"],
      ["code", "bundle.js"],
    ]

    for (const [format, filename] of cases) {
      const result = getParser(format).parse(oneLongLine, filename)
      expect({ format, over: result.previewContent.length > PREVIEW_MAX_CHARS + 32 }).toEqual({ format, over: false })
    }
  })
})
