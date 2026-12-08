import { describe, expect, it } from "vitest"
import { readExplorerFiltersFromParams, writeExplorerFiltersToParams, EXPLORER_PARAM } from "./use-explorer-url-state"

describe("readExplorerFiltersFromParams", () => {
  it("parses multi-stream filters and explicit filters", () => {
    const params = new URLSearchParams(
      "explorer=&streams=str_design,str_strategy&q=invoice&type=image,pdf&from=usr_1&name=q2&before=2026-04-01T00:00:00.000Z&after=2026-01-01T00:00:00.000Z&view=grid&selected=attach_1"
    )
    expect(readExplorerFiltersFromParams(params)).toEqual({
      streamIds: ["str_design", "str_strategy"],
      queryText: "invoice",
      categories: ["image", "pdf"],
      uploadedBy: "usr_1",
      nameSubstring: "q2",
      before: "2026-04-01T00:00:00.000Z",
      after: "2026-01-01T00:00:00.000Z",
      view: "grid",
      selectedAttachmentId: "attach_1",
    })
  })

  it("ignores unknown category values rather than throwing", () => {
    const filters = readExplorerFiltersFromParams(new URLSearchParams("type=image,bogus,pdf"))
    expect(filters.categories).toEqual(["image", "pdf"])
  })
})

describe("writeExplorerFiltersToParams", () => {
  it("round-trips a full filter object back through the params parser", () => {
    const start = new URLSearchParams()
    const written = writeExplorerFiltersToParams(start, {
      streamIds: ["str_design", "str_strategy"],
      queryText: "invoice",
      categories: ["image", "pdf"],
      uploadedBy: "usr_1",
      nameSubstring: "q2",
      before: "2026-04-01T00:00:00.000Z",
      after: "2026-01-01T00:00:00.000Z",
      view: "grid",
      selectedAttachmentId: "attach_1",
    })
    written.set(EXPLORER_PARAM, "")

    const round = readExplorerFiltersFromParams(written)
    expect(round).toEqual({
      streamIds: ["str_design", "str_strategy"],
      queryText: "invoice",
      categories: ["image", "pdf"],
      uploadedBy: "usr_1",
      nameSubstring: "q2",
      before: "2026-04-01T00:00:00.000Z",
      after: "2026-01-01T00:00:00.000Z",
      view: "grid",
      selectedAttachmentId: "attach_1",
    })
  })
})
