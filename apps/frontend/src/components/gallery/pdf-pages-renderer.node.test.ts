import { describe, expect, it } from "vitest"
import pdfjsDistPackage from "pdfjs-dist/package.json" with { type: "json" }
import reactPdfPackage from "react-pdf/package.json" with { type: "json" }

describe("PdfPagesRenderer worker", () => {
  it("should load the worker from the pdfjs-dist version react-pdf runs", () => {
    expect(pdfjsDistPackage.version).toBe(reactPdfPackage.dependencies["pdfjs-dist"])
  })
})
