import { describe, test, expect } from "bun:test"
import {
  normalizeSidebarConfig,
  SIDEBAR_CONFIG_VERSION,
  SIDEBAR_QUICK_LINKS,
  type RawSidebarConfig,
  type SidebarSection,
} from "./sidebar"

describe("normalizeSidebarConfig section sanitization", () => {
  test("drops sections whose spec is an unknown smart bucket", () => {
    const config: RawSidebarConfig = {
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [
        { id: "important", spec: { kind: "smart", bucket: "important" } },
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
        { id: "custom:a", spec: { kind: "custom", sectionId: "a", name: "A", streamIds: ["s1", "s1", 7, "s2"] } },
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
        { id: "foo", spec: { kind: "custom", sectionId: "work", name: "Work dup", streamIds: ["s2"] } },
      ],
      quickLinks: [],
    } as unknown as RawSidebarConfig

    const result = normalizeSidebarConfig(config)
    const customs = result.sections.filter((s) => s.spec.kind === "custom")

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

describe("normalizeSidebarConfig quick links", () => {
  const normalizeLinks = (quickLinks: RawSidebarConfig["quickLinks"]) =>
    normalizeSidebarConfig({ version: SIDEBAR_CONFIG_VERSION, basePreset: "smart", sections: [], quickLinks })
      .quickLinks

  test("should insert a missing known key directly after the nearest preceding default key that is present", () => {
    expect(
      normalizeLinks([
        { key: "activity", visibility: "show" },
        { key: "drafts", visibility: "hidden" },
        { key: "streams", visibility: "show" },
        { key: "files", visibility: "show" },
        { key: "docs", visibility: "show" },
        { key: "scheduled", visibility: "show" },
        { key: "agenda", visibility: "show" },
        { key: "memory", visibility: "show" },
        { key: "labels", visibility: "show" },
      ])
    ).toEqual([
      { key: "board", visibility: "show" },
      { key: "activity", visibility: "show" },
      { key: "drafts", visibility: "hidden" },
      { key: "saved", visibility: "show" },
      { key: "streams", visibility: "show" },
      { key: "files", visibility: "show" },
      { key: "docs", visibility: "show" },
      { key: "scheduled", visibility: "show" },
      { key: "agenda", visibility: "show" },
      { key: "memory", visibility: "show" },
      { key: "labels", visibility: "show" },
    ])
  })

  test("should keep a stored board link where the user put it, with its visibility", () => {
    const keys = SIDEBAR_QUICK_LINKS.filter((key) => key !== "board").map((key) => ({
      key,
      visibility: "show" as const,
    }))
    expect(normalizeLinks([...keys, { key: "board", visibility: "active" }]).slice(-2)).toEqual([
      { key: "activity", visibility: "show" },
      { key: "board", visibility: "active" },
    ])
  })
})

describe("normalizeSidebarConfig quick link merge", () => {
  const normalizeKeys = (keys: string[]) =>
    normalizeSidebarConfig({
      version: SIDEBAR_CONFIG_VERSION,
      basePreset: "smart",
      sections: [],
      quickLinks: keys.map((key) => ({ key, visibility: "show" as const })),
    }).quickLinks.map((link): string => link.key)

  const cases: Array<{ name: string; stored: string[]; expected: string[] }> = [
    { name: "empty stored list", stored: [], expected: [...SIDEBAR_QUICK_LINKS] },
    {
      name: "missing key at the front",
      stored: SIDEBAR_QUICK_LINKS.filter((key) => key !== "board"),
      expected: [...SIDEBAR_QUICK_LINKS],
    },
    {
      name: "several missing keys in a row in the middle",
      stored: ["board", "drafts", "docs", "scheduled", "agenda", "memory", "labels", "activity"],
      expected: [...SIDEBAR_QUICK_LINKS],
    },
    {
      name: "missing key at the end",
      stored: SIDEBAR_QUICK_LINKS.filter((key) => key !== "activity"),
      expected: [...SIDEBAR_QUICK_LINKS],
    },
    {
      name: "user-reordered list keeps its order and places missing keys after their default predecessor",
      stored: ["activity", "labels", "drafts", "memory", "agenda", "scheduled", "docs", "files", "streams"],
      expected: [
        "board",
        "activity",
        "labels",
        "drafts",
        "saved",
        "memory",
        "agenda",
        "scheduled",
        "docs",
        "files",
        "streams",
      ],
    },
    {
      name: "unknown keys dropped and duplicates collapsed to the first occurrence",
      stored: ["legacy", "saved", "drafts", "saved", "chats", "drafts", "streams"],
      expected: ["board", "saved", "drafts", "streams", ...SIDEBAR_QUICK_LINKS.slice(4)],
    },
  ]

  test.each(cases)("$name", ({ stored, expected }) => {
    const once = normalizeKeys(stored)
    expect({ once, twice: normalizeKeys(once) }).toEqual({ once: expected, twice: expected })
  })
})
