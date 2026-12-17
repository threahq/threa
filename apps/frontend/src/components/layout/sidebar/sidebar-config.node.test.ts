import { describe, it, expect } from "vitest"
import { SMART_SIDEBAR_CONFIG, ALL_SIDEBAR_CONFIG, QUICK_LINKS_SECTION_ID } from "@threahq/types"
import {
  hasLabelSection,
  labelSectionId,
  toggleLabelSection,
  customSectionId,
  addSectionAt,
  removeSection,
  moveSection,
  isPristinePreset,
  setQuickLinkVisibility,
  moveQuickLink,
  createCustomSection,
  customSections,
  getStreamCustomSectionId,
  setStreamCustomSection,
  setSectionFilter,
  setSectionOrder,
} from "./sidebar-config"

describe("toggleLabelSection", () => {
  it("appends a label section when absent and reports it as pinned", () => {
    expect(hasLabelSection(SMART_SIDEBAR_CONFIG, "lbl_1")).toBe(false)

    const next = toggleLabelSection(SMART_SIDEBAR_CONFIG, "lbl_1")

    expect(hasLabelSection(next, "lbl_1")).toBe(true)
    expect(next.sections.slice(0, -1)).toEqual(SMART_SIDEBAR_CONFIG.sections)
    expect(next.sections.at(-1)).toEqual({
      id: labelSectionId("lbl_1"),
      spec: { kind: "label", labelId: "lbl_1" },
    })
  })

  it("removes the label section when already present (idempotent toggle)", () => {
    const pinned = toggleLabelSection(SMART_SIDEBAR_CONFIG, "lbl_1")
    const unpinned = toggleLabelSection(pinned, "lbl_1")

    expect(hasLabelSection(unpinned, "lbl_1")).toBe(false)
    expect(unpinned.sections).toEqual(SMART_SIDEBAR_CONFIG.sections)
  })
})

describe("custom sections", () => {
  it("createCustomSection appends a trimmed, empty section and rejects a blank name", () => {
    const next = createCustomSection(SMART_SIDEBAR_CONFIG, "sec_1", "  Work  ")
    expect(next.sections.at(-1)).toEqual({
      id: customSectionId("sec_1"),
      spec: { kind: "custom", sectionId: "sec_1", name: "Work", streamIds: [] },
    })
    expect(next.sections.slice(0, -1)).toEqual(SMART_SIDEBAR_CONFIG.sections)
    expect(createCustomSection(SMART_SIDEBAR_CONFIG, "sec_2", "   ")).toEqual(SMART_SIDEBAR_CONFIG)
  })

  it("setStreamCustomSection files a stream exclusively, moving it between sections", () => {
    let config = createCustomSection(SMART_SIDEBAR_CONFIG, "sec_a", "A")
    config = createCustomSection(config, "sec_b", "B")

    const filed = setStreamCustomSection(config, "stream_1", "sec_a")
    expect(getStreamCustomSectionId(filed, "stream_1")).toBe("sec_a")

    const moved = setStreamCustomSection(filed, "stream_1", "sec_b")
    expect(getStreamCustomSectionId(moved, "stream_1")).toBe("sec_b")
    expect(customSections(moved).find((s) => s.sectionId === "sec_a")?.streamIds).toEqual([])
    expect(customSections(moved).find((s) => s.sectionId === "sec_b")?.streamIds).toEqual(["stream_1"])
  })

  it("setStreamCustomSection with null removes the stream from every custom section", () => {
    const config = setStreamCustomSection(createCustomSection(SMART_SIDEBAR_CONFIG, "sec_a", "A"), "stream_1", "sec_a")
    const cleared = setStreamCustomSection(config, "stream_1", null)
    expect(getStreamCustomSectionId(cleared, "stream_1")).toBeNull()
  })

  it("should leave the stream filed where it was when the target section no longer exists", () => {
    const config = setStreamCustomSection(createCustomSection(SMART_SIDEBAR_CONFIG, "sec_a", "A"), "stream_1", "sec_a")

    expect(setStreamCustomSection(config, "stream_1", "sec_removed")).toBe(config)
  })
})

describe("setSectionFilter", () => {
  it("sets the filter to unread on a section that had none", () => {
    const sectionId = SMART_SIDEBAR_CONFIG.sections[0].id
    const next = setSectionFilter(SMART_SIDEBAR_CONFIG, sectionId, "unread")
    expect(next.sections.find((s) => s.id === sectionId)?.filter).toBe("unread")
  })
})

describe("setSectionOrder", () => {
  it("should store a non-default order", () => {
    const next = setSectionOrder(ALL_SIDEBAR_CONFIG, "channels", "activity")
    expect(next.sections.find((s) => s.id === "channels")).toEqual({
      id: "channels",
      spec: { kind: "type", streamType: "channel" },
      order: "activity",
    })
  })

  it("should write the section's default order as absent", () => {
    const sorted = setSectionOrder(ALL_SIDEBAR_CONFIG, "channels", "activity")
    const reset = setSectionOrder(sorted, "channels", "name")
    expect(reset.sections).toEqual(ALL_SIDEBAR_CONFIG.sections)
  })
})

describe("addSectionAt", () => {
  it("inserts the section at the given index, shifting the rest", () => {
    const added = addSectionAt(ALL_SIDEBAR_CONFIG, { kind: "smart", bucket: "recent" }, 0)
    expect(added.sections[0]).toEqual({ id: "recent", spec: { kind: "smart", bucket: "recent" } })
    expect(added.sections.slice(1)).toEqual(ALL_SIDEBAR_CONFIG.sections)
  })
})

describe("setQuickLinkVisibility", () => {
  it("sets a link's visibility and leaves the rest (and order) untouched", () => {
    const hidden = setQuickLinkVisibility(SMART_SIDEBAR_CONFIG, "labels", "hidden")
    expect(hidden.quickLinks.find((l) => l.key === "labels")?.visibility).toBe("hidden")
    expect(hidden.quickLinks.map((l) => l.key)).toEqual(SMART_SIDEBAR_CONFIG.quickLinks.map((l) => l.key))
    expect(setQuickLinkVisibility(hidden, "labels", "show")).toEqual(SMART_SIDEBAR_CONFIG)
  })

  it("coerces 'active' to 'show' for a link without a live signal", () => {
    const next = setQuickLinkVisibility(SMART_SIDEBAR_CONFIG, "files", "active")
    expect(next.quickLinks.find((l) => l.key === "files")?.visibility).toBe("show")
  })
})

describe("moveQuickLink", () => {
  it("moves a link to another's position, shifting the rest", () => {
    const moved = moveQuickLink(SMART_SIDEBAR_CONFIG, "activity", "drafts")
    expect(moved.quickLinks.map((l) => l.key)).toEqual([
      "board",
      "activity",
      "drafts",
      "saved",
      "streams",
      "files",
      "docs",
      "scheduled",
      "agenda",
      "memory",
      "labels",
    ])
  })
})

describe("moveSection", () => {
  it("moves a section to another's position, shifting the rest", () => {
    const moved = moveSection(SMART_SIDEBAR_CONFIG, "other", "important")
    expect(moved.sections.map((s) => s.id)).toEqual(["quick-links", "other", "important", "recent"])
  })
})

describe("isPristinePreset", () => {
  it("matches the presets and returns null once the layout diverges", () => {
    expect(isPristinePreset(SMART_SIDEBAR_CONFIG)).toBe("smart")
    expect(isPristinePreset(ALL_SIDEBAR_CONFIG)).toBe("all")
    expect(isPristinePreset(moveSection(SMART_SIDEBAR_CONFIG, "other", "important"))).toBeNull()
    expect(isPristinePreset(toggleLabelSection(SMART_SIDEBAR_CONFIG, "lbl_1"))).toBeNull()
    expect(isPristinePreset(setQuickLinkVisibility(SMART_SIDEBAR_CONFIG, "drafts", "hidden"))).toBeNull()
    expect(isPristinePreset(removeSection(SMART_SIDEBAR_CONFIG, QUICK_LINKS_SECTION_ID))).toBeNull()
  })
})
