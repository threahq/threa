import { describe, expect, test } from "bun:test"
import type { PersonaAttachmentContentItem } from "../../persona-attachment-repository"
import { buildPersonaKnowledgeSection } from "./persona-knowledge"

function item(overrides: Partial<PersonaAttachmentContentItem>): PersonaAttachmentContentItem {
  return {
    attachmentId: "att_x",
    filename: "file.txt",
    position: 0,
    fullText: null,
    summary: null,
    processingStatus: "processing",
    hasExtraction: false,
    ...overrides,
  }
}

describe("buildPersonaKnowledgeSection", () => {
  test("no attachments → empty string (byte-identical no-op for the composed prompt)", () => {
    expect(buildPersonaKnowledgeSection([])).toBe("")
  })

  test("renders each file as a ### subsection in array (position) order", () => {
    const block = buildPersonaKnowledgeSection([
      item({ attachmentId: "att_1", filename: "alpha.md", fullText: "ALPHA BODY" }),
      item({ attachmentId: "att_2", filename: "beta.txt", fullText: "BETA BODY" }),
    ])

    expect(block).toContain("## Knowledge")
    expect(block).toContain("### alpha.md\n\nALPHA BODY")
    expect(block).toContain("### beta.txt\n\nBETA BODY")
    expect(block.indexOf("### alpha.md")).toBeLessThan(block.indexOf("### beta.txt"))
  })
})
