import { describe, test, expect } from "bun:test"
import { isBinaryFile, normalizeEncoding, inferFormat } from "./detector"

describe("isBinaryFile", () => {
  test("should detect files with null bytes as binary", () => {
    const binaryContent = Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x00, 0x00, 0x57, 0x6f, 0x72, 0x6c, 0x64])
    expect(isBinaryFile(binaryContent)).toBe(true)
  })

  test("should detect PNG header as binary", () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(isBinaryFile(pngHeader)).toBe(true)
  })
})

describe("normalizeEncoding", () => {
  test("should handle UTF-16 LE with BOM", () => {
    const bom = Buffer.from([0xff, 0xfe])
    // "Hi" in UTF-16 LE
    const content = Buffer.concat([bom, Buffer.from([0x48, 0x00, 0x69, 0x00])])
    const result = normalizeEncoding(content)
    expect(result.text).toBe("Hi")
    expect(result.encoding).toBe("utf-16le")
  })
})

describe("inferFormat", () => {
  test("should detect markdown from extension", () => {
    expect(inferFormat("readme.md", "# Hello")).toBe("markdown")
    expect(inferFormat("docs.markdown", "# Hello")).toBe("markdown")
  })

  test("should fall back to content heuristics for JSON", () => {
    expect(inferFormat("unknown.txt", '{"key": "value"}')).toBe("json")
    expect(inferFormat("data", '[{"id": 1}]')).toBe("json")
  })

  test("should default to plain for unknown format", () => {
    expect(inferFormat("unknown.txt", "Just some random text")).toBe("plain")
    expect(inferFormat("file.xyz", "Random content")).toBe("plain")
  })
})
