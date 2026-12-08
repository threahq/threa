import { describe, test, expect } from "bun:test"
import { normalizeSidebarConfig, SIDEBAR_CONFIG_VERSION, type RawSidebarConfig, type SidebarSection } from "./sidebar"

describe("normalizeSidebarConfig section sanitization", () => {
  test("drops sections whose spec is an unknown smart bucket", () => {
    const config: RawSidebarConfig = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [
        { id: "important", spec: { kind: "smart", bucket: "important" } },
        // Stale row from an older client — bucket no longer exists. Rendering it
        // would crash the whole sidebar via the presentation lookup.
        { id: "legacy", spec: { kind: "smart", bucket: "urgent" } } as unknown as SidebarSection,
        { id: "recent", spec: { kind: "smart", bucket: "recent" } },
      ],
      quickLinks: [],
    }

    const result = normalizeSidebarConfig(config)

    expect(result.sections.map((s) => s.id)).toEqual(["important", "recent"])
  })

  test("drops sections with an unknown stream type or a label missing its id", () => {
    const config: RawSidebarConfig = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "all",
      sections: [
        { id: "channels", spec: { kind: "type", streamType: "channel" } },
        { id: "ghosts", spec: { kind: "type", streamType: "ghost" } } as unknown as SidebarSection,
        { id: "label:", spec: { kind: "label", labelId: "" } } as unknown as SidebarSection,
        { id: "label:keep", spec: { kind: "label", labelId: "label_123" } },
      ],
      quickLinks: [],
    }

    const result = normalizeSidebarConfig(config)

    expect(result.sections.map((s) => s.id)).toEqual(["channels", "label:keep"])
  })

  test("sanitizes custom-section streamIds and enforces single membership across sections", () => {
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [
        // Non-string ids and an in-section duplicate are stripped.
        { id: "custom:a", spec: { kind: "custom", sectionId: "a", name: "A", streamIds: ["s1", "s1", 7, "s2"] } },
        // s2 already lives in A, so the first listing wins and B keeps only s3.
        { id: "custom:b", spec: { kind: "custom", sectionId: "b", name: "B", streamIds: ["s2", "s3"] } },
      ],
      quickLinks: [],
    } as unknown as RawSidebarConfig

    const result = normalizeSidebarConfig(config)
    const byId = (id: string) => result.sections.find((s) => s.id === id)?.spec

    expect(byId("custom:a")).toMatchObject({ streamIds: ["s1", "s2"] })
    expect(byId("custom:b")).toMatchObject({ streamIds: ["s3"] })
  })

  test("dedupes custom sections sharing a sectionId even when their stored ids differ", () => {
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [
        { id: "custom:work", spec: { kind: "custom", sectionId: "work", name: "Work", streamIds: ["s1"] } },
        // A drifted id that still points at the same sectionId — must not survive.
        { id: "foo", spec: { kind: "custom", sectionId: "work", name: "Work dup", streamIds: ["s2"] } },
      ],
      quickLinks: [],
    } as unknown as RawSidebarConfig

    const result = normalizeSidebarConfig(config)
    const customs = result.sections.filter((s) => s.spec.kind === "custom")

    // First listing wins; the drifted-id duplicate is dropped entirely.
    expect(customs).toEqual([
      { id: "custom:work", spec: { kind: "custom", sectionId: "work", name: "Work", streamIds: ["s1"] } },
    ])
  })
})

describe("normalizeSidebarConfig section filter", () => {
  test("keeps a valid unread filter on a smart section", () => {
    const config: RawSidebarConfig = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [{ id: "recent", spec: { kind: "smart", bucket: "recent" }, filter: "unread" }],
      quickLinks: [],
    }

    const result = normalizeSidebarConfig(config)

    expect(result.sections[0]).toEqual({ id: "recent", spec: { kind: "smart", bucket: "recent" }, filter: "unread" })
  })

  test("drops the default 'all' filter so the canonical form is absent", () => {
    const config = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [{ id: "recent", spec: { kind: "smart", bucket: "recent" }, filter: "all" }],
      quickLinks: [],
    } as unknown as RawSidebarConfig

    const result = normalizeSidebarConfig(config)

    expect(result.sections[0]).not.toHaveProperty("filter")
  })
})

describe("normalizeSidebarConfig section order", () => {
  const normalizeSections = (sections: unknown[]) =>
    normalizeSidebarConfig({
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "all",
      sections,
      quickLinks: [],
    } as unknown as RawSidebarConfig).sections

  test("should keep a supported non-default order and reverse", () => {
    expect(
      normalizeSections([
        { id: "channels", spec: { kind: "type", streamType: "channel" }, order: "activity", reverse: true },
        { id: "unread", spec: { kind: "unread" }, order: "name" },
      ])
    ).toEqual([
      { id: "channels", spec: { kind: "type", streamType: "channel" }, order: "activity", reverse: true },
      { id: "unread", spec: { kind: "unread" }, order: "name" },
    ])
  })
})
