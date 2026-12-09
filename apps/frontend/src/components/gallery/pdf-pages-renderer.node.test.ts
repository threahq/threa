import { describe, expect, it } from "vitest"
import pdfjsDistPackage from "pdfjs-dist/package.json" with { type: "json" }
import reactPdfPackage from "react-pdf/package.json" with { type: "json" }

describe("PdfPagesRenderer worker", () => {
  it("should match react-pdf's pdfjs-dist dependency when the worker is bundled from pdfjs-dist", () => {
    expect(pdfjsDistPackage.version).toBe(reactPdfPackage.dependencies["pdfjs-dist"])
  })
})
