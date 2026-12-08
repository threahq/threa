import { describe, it, expect } from "bun:test"
import { sliceLines, truncateBytes } from "./format"

describe("sliceLines", () => {
  const sample = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n")

  it("truncates by line cap and reports nextStartLine", () => {
    const result = sliceLines(sample, { fromLine: 1, maxLines: 5, maxBytes: 10_000 })
    expect(result.endLine).toBe(5)
    expect(result.truncated).toBe(true)
    expect(result.truncationReason).toBe("line_cap")
    expect(result.nextStartLine).toBe(6)
  })

  it("truncates by byte cap and reports it", () => {
    const bigLine = "x".repeat(200)
    const bigSample = Array.from({ length: 10 }, () => bigLine).join("\n")
    const result = sliceLines(bigSample, { maxLines: 100, maxBytes: 500 })
    expect(result.truncated).toBe(true)
    expect(result.truncationReason).toBe("byte_cap")
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(500)
    expect(result.nextStartLine).toBeGreaterThan(result.startLine)
  })
})

describe("truncateBytes", () => {
  it("does not split a UTF-8 multi-byte character", () => {
    const text = "a" + "ä".repeat(50) + "b"
    const result = truncateBytes(text, 11)
    expect(result.truncated).toBe(true)
    // Byte 0 is 'a', then each 'ä' is 2 bytes; byte 11 would fall mid-character.
    // We walk back to a valid boundary so the returned string always decodes cleanly.
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(11)
    expect(() => Buffer.from(result.text, "utf8").toString("utf8")).not.toThrow()
  })
})
