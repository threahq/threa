import { describe, test, expect } from "bun:test"
import { isPdfAttachment } from "./config"

describe("PDF Processing Config", () => {
  describe("isPdfAttachment", () => {
    test("returns true for .pdf extension with application/octet-stream mime type", () => {
      expect(isPdfAttachment("application/octet-stream", "document.pdf")).toBe(true)
    })

    test("returns false for .pdf extension with non-octet-stream mime type", () => {
      // Only checks extension if mime type is application/octet-stream
      expect(isPdfAttachment("text/plain", "document.pdf")).toBe(false)
      expect(isPdfAttachment("", "report.pdf")).toBe(false)
    })
  })
})
