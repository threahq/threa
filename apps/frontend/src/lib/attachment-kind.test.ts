import { describe, expect, it } from "vitest"
import {
  HTML_RENDER_MAX_BYTES,
  MARKDOWN_RENDER_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  documentViewer,
  isTextPreviewableAttachment,
} from "./attachment-kind"

describe("documentViewer", () => {
  it.each([
    ["text/markdown", "notes.md", MARKDOWN_RENDER_MAX_BYTES, "markdown"],
    ["text/markdown", "notes.md", MARKDOWN_RENDER_MAX_BYTES + 1, "text"],
    ["text/markdown", "notes.md", TEXT_PREVIEW_MAX_BYTES + 1, null],
    ["text/html", "page.html", HTML_RENDER_MAX_BYTES, "html"],
    ["text/html", "page.html", HTML_RENDER_MAX_BYTES + 1, "text"],
    ["text/html", "page.html", TEXT_PREVIEW_MAX_BYTES + 1, null],
    ["text/plain", "server.log", TEXT_PREVIEW_MAX_BYTES, "text"],
    ["text/plain", "server.log", TEXT_PREVIEW_MAX_BYTES + 1, null],
    ["text/markdown", "notes.md", null, "markdown"],
    ["application/zip", "bundle.zip", 1024, null],
  ] as const)("should open %s %s of %s bytes in the %s viewer", (mimeType, filename, sizeBytes, viewer) => {
    expect(documentViewer({ mimeType, filename, sizeBytes })).toBe(viewer)
  })
})

describe("isTextPreviewableAttachment", () => {
  it("matches text/* and known text-based application mimes", () => {
    expect(isTextPreviewableAttachment({ mimeType: "text/plain", filename: "notes.txt" })).toBe(true)
    expect(isTextPreviewableAttachment({ mimeType: "text/csv", filename: "rows.csv" })).toBe(true)
    expect(isTextPreviewableAttachment({ mimeType: "application/json", filename: "data.json" })).toBe(true)
    expect(isTextPreviewableAttachment({ mimeType: "application/x-yaml", filename: "config.yaml" })).toBe(true)
    // Charset parameters are ignored.
    expect(isTextPreviewableAttachment({ mimeType: "text/plain; charset=utf-8", filename: "log" })).toBe(true)
  })

  it("falls back to the filename extension for octet-stream uploads", () => {
    expect(isTextPreviewableAttachment({ mimeType: "application/octet-stream", filename: "main.rs" })).toBe(true)
    expect(isTextPreviewableAttachment({ mimeType: "application/octet-stream", filename: "query.sql" })).toBe(true)
  })

  it("excludes the dedicated markdown/html/pdf viewers", () => {
    expect(isTextPreviewableAttachment({ mimeType: "text/markdown", filename: "readme.md" })).toBe(false)
    expect(isTextPreviewableAttachment({ mimeType: "text/html", filename: "page.html" })).toBe(false)
    expect(isTextPreviewableAttachment({ mimeType: "application/pdf", filename: "report.pdf" })).toBe(false)
  })

  it("excludes binary and unknown formats", () => {
    expect(isTextPreviewableAttachment({ mimeType: "application/zip", filename: "bundle.zip" })).toBe(false)
    expect(isTextPreviewableAttachment({ mimeType: "image/png", filename: "photo.png" })).toBe(false)
    expect(
      isTextPreviewableAttachment({
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename: "memo.docx",
      })
    ).toBe(false)
    expect(isTextPreviewableAttachment({ mimeType: "application/octet-stream", filename: "data.bin" })).toBe(false)
  })
})
