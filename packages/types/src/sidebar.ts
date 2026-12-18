export const SIDEBAR_SECTION_KEYS = ["important", "recent", "other"] as const
export type SidebarSectionKey = (typeof SIDEBAR_SECTION_KEYS)[number]

export const SIDEBAR_TYPE_SECTIONS = ["scratchpad", "channel", "dm", "doc"] as const
export type SidebarTypeSection = (typeof SIDEBAR_TYPE_SECTIONS)[number]

export const MAX_CUSTOM_SECTION_NAME_LENGTH = 80

export const MAX_CUSTOM_SECTION_STREAM_IDS = 500

export type SidebarSectionSpec =
  | { kind: "smart"; bucket: SidebarSectionKey }
  | { kind: "type"; streamType: SidebarTypeSection }
  | { kind: "label"; labelId: string }
  | { kind: "custom"; sectionId: string; name: string; streamIds: string[] }
  | { kind: "unread" }
  | { kind: "quicklinks" }

export const SIDEBAR_SECTION_FILTERS = ["all", "unread"] as const
export type SidebarSectionFilter = (typeof SIDEBAR_SECTION_FILTERS)[number]

export const SIDEBAR_SECTION_ORDERS = ["name", "activity", "joined", "arrival"] as const
export type SidebarSectionOrder = (typeof SIDEBAR_SECTION_ORDERS)[number]

export interface SidebarSection {
  id: string
  spec: SidebarSectionSpec
  filter?: SidebarSectionFilter
  order?: SidebarSectionOrder
  reverse?: boolean
}

export function sectionOrderOptions(spec: SidebarSectionSpec): readonly (SidebarSectionOrder | null)[] {
  switch (spec.kind) {
    case "unread":
      return ["arrival", "activity", "name"]
    case "quicklinks":
      return []
    case "smart":
      return spec.bucket === "recent" ? ["activity"] : [null, "name", "activity", "joined"]
    case "type":
      return spec.streamType === "scratchpad" ? ["activity", "name", "joined"] : ["name", "activity", "joined"]
    case "label":
    case "custom":
      return [null, "name", "activity", "joined"]
  }
}

export function defaultSectionOrder(spec: SidebarSectionSpec): SidebarSectionOrder | null {
  return sectionOrderOptions(spec)[0] ?? null
}

export const SIDEBAR_BASE_PRESETS = ["smart", "all"] as const
export type SidebarBasePreset = (typeof SIDEBAR_BASE_PRESETS)[number]

export const SIDEBAR_QUICK_LINKS = [
  "board",
  "drafts",
  "saved",
  "streams",
  "files",
  "docs",
  "scheduled",
  "agenda",
  "memory",
  "labels",
  "activity",
] as const
export type SidebarQuickLinkKey = (typeof SIDEBAR_QUICK_LINKS)[number]

export function isKnownQuickLinkKey(key: string): key is SidebarQuickLinkKey {
  return (SIDEBAR_QUICK_LINKS as readonly string[]).includes(key)
}

export const QUICK_LINKS_SECTION_ID = "quick-links"

export const SIDEBAR_QUICK_LINKS_WITH_ACTIVE_STATE = ["board", "drafts", "saved", "scheduled", "activity"] as const
export type SidebarActiveQuickLinkKey = (typeof SIDEBAR_QUICK_LINKS_WITH_ACTIVE_STATE)[number]

export function quickLinkHasActiveState(key: SidebarQuickLinkKey): key is SidebarActiveQuickLinkKey {
  return (SIDEBAR_QUICK_LINKS_WITH_ACTIVE_STATE as readonly string[]).includes(key)
}

export const SIDEBAR_QUICK_LINK_VISIBILITIES = ["show", "active", "hidden"] as const
export type SidebarQuickLinkVisibility = (typeof SIDEBAR_QUICK_LINK_VISIBILITIES)[number]

export interface SidebarQuickLink {
  key: SidebarQuickLinkKey
  visibility: SidebarQuickLinkVisibility
}

export const DEFAULT_QUICK_LINKS: SidebarQuickLink[] = SIDEBAR_QUICK_LINKS.map((key) => ({
  key,
  visibility: "show",
}))

export const SIDEBAR_CONFIG_VERSION = 2

export interface SidebarConfig {
  version: number
  basePreset: SidebarBasePreset
  sections: SidebarSection[]
  quickLinks: SidebarQuickLink[]
}

export type StoredQuickLink = {
  key: string
  visibility?: SidebarQuickLinkVisibility
  enabled?: boolean
}

export type RawSidebarConfig = {
  version?: number
  basePreset: SidebarBasePreset
  sections?: SidebarSection[]
  quickLinks?: StoredQuickLink[]
}

function isRenderableSectionSpec(spec: SidebarSectionSpec | undefined | null): spec is SidebarSectionSpec {
  if (!spec) return false
  switch (spec.kind) {
    case "smart":
      return (SIDEBAR_SECTION_KEYS as readonly string[]).includes(spec.bucket)
    case "type":
      return (SIDEBAR_TYPE_SECTIONS as readonly string[]).includes(spec.streamType)
    case "label":
      return typeof spec.labelId === "string" && spec.labelId.length > 0
    case "custom":
      return (
        typeof spec.sectionId === "string" &&
        spec.sectionId.length > 0 &&
        typeof spec.name === "string" &&
        spec.name.trim().length > 0
      )
    case "unread":
    case "quicklinks":
      return true
    default:
      return false
  }
}

function sanitizeCustomStreamIds(streamIds: unknown, claimed: Set<string>): string[] {
  if (!Array.isArray(streamIds)) return []
  const kept: string[] = []
  for (const id of streamIds) {
    if (kept.length >= MAX_CUSTOM_SECTION_STREAM_IDS) break
    if (typeof id !== "string" || id.length === 0 || claimed.has(id)) continue
    claimed.add(id)
    kept.push(id)
  }
  return kept
}

function normalizeSectionFilter(spec: SidebarSectionSpec, rawFilter: unknown): SidebarSectionFilter | undefined {
  if (spec.kind === "unread" || spec.kind === "quicklinks") return undefined
  return rawFilter === "unread" ? "unread" : undefined
}

function normalizeSectionOrder(spec: SidebarSectionSpec, rawOrder: unknown): SidebarSectionOrder | undefined {
  const options = sectionOrderOptions(spec)
  const order = options.find((option) => option !== null && option === rawOrder)
  return order && order !== defaultSectionOrder(spec) ? order : undefined
}

function normalizeQuickLinkVisibility(link: StoredQuickLink, key: SidebarQuickLinkKey): SidebarQuickLinkVisibility {
  const stored = link.visibility
  if (stored === "show" || stored === "active" || stored === "hidden") {
    return stored === "active" && !quickLinkHasActiveState(key) ? "show" : stored
  }
  if (typeof link.enabled === "boolean") return link.enabled ? "show" : "hidden"
  return "show"
}

export function normalizeSidebarConfig(config: RawSidebarConfig): SidebarConfig {
  const storedLinks = config.quickLinks ?? []
  const seen = new Set<SidebarQuickLinkKey>()
  const quickLinks: SidebarQuickLink[] = []
  for (const link of storedLinks) {
    const key = link.key
    if (isKnownQuickLinkKey(key) && !seen.has(key)) {
      seen.add(key)
      quickLinks.push({ key, visibility: normalizeQuickLinkVisibility(link, key) })
    }
  }
  let insertAt = 0
  for (const key of SIDEBAR_QUICK_LINKS) {
    if (seen.has(key)) {
      insertAt = quickLinks.findIndex((link) => link.key === key) + 1
      continue
    }
    quickLinks.splice(insertAt, 0, { key, visibility: "show" })
    insertAt += 1
  }

  const seenSectionIds = new Set<string>()
  const seenCustomSectionIds = new Set<string>()
  let sections = (config.sections ?? []).filter((section) => {
    if (!section || !isRenderableSectionSpec(section.spec)) return false
    if (seenSectionIds.has(section.id)) return false
    if (section.spec.kind === "custom") {
      if (seenCustomSectionIds.has(section.spec.sectionId)) return false
      seenCustomSectionIds.add(section.spec.sectionId)
    }
    seenSectionIds.add(section.id)
    return true
  })

  const claimedCustomStreamIds = new Set<string>()
  sections = sections.map((section) =>
    section.spec.kind === "custom"
      ? {
          ...section,
          spec: { ...section.spec, streamIds: sanitizeCustomStreamIds(section.spec.streamIds, claimedCustomStreamIds) },
        }
      : section
  )

  sections = sections.map((section) => {
    const filter = normalizeSectionFilter(section.spec, section.filter)
    const order = normalizeSectionOrder(section.spec, section.order)
    const reverse = section.reverse === true && section.spec.kind !== "quicklinks" ? true : undefined
    if (filter === section.filter && order === section.order && reverse === section.reverse) return section
    return {
      id: section.id,
      spec: section.spec,
      ...(filter && { filter }),
      ...(order && { order }),
      ...(reverse && { reverse }),
    }
  })

  const isPreV2 = (config.version ?? 1) < SIDEBAR_CONFIG_VERSION
  const hasQuickLinksSection = sections.some((s) => s.spec.kind === "quicklinks")
  if (isPreV2 && !hasQuickLinksSection) {
    sections = [{ id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } }, ...sections]
  }

  return { ...config, version: SIDEBAR_CONFIG_VERSION, sections, quickLinks }
}

export const SMART_SIDEBAR_CONFIG: SidebarConfig = {
  version: SIDEBAR_CONFIG_VERSION,
  basePreset: "smart",
  sections: [
    { id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } },
    { id: "important", spec: { kind: "smart", bucket: "important" } },
    { id: "recent", spec: { kind: "smart", bucket: "recent" } },
    { id: "other", spec: { kind: "smart", bucket: "other" } },
  ],
  quickLinks: DEFAULT_QUICK_LINKS,
}

export const ALL_SIDEBAR_CONFIG: SidebarConfig = {
  version: SIDEBAR_CONFIG_VERSION,
  basePreset: "all",
  sections: [
    { id: QUICK_LINKS_SECTION_ID, spec: { kind: "quicklinks" } },
    { id: "scratchpads", spec: { kind: "type", streamType: "scratchpad" } },
    { id: "channels", spec: { kind: "type", streamType: "channel" } },
    { id: "docs", spec: { kind: "type", streamType: "doc" } },
    { id: "dms", spec: { kind: "type", streamType: "dm" } },
  ],
  quickLinks: DEFAULT_QUICK_LINKS,
}

export function sidebarConfigForPreset(preset: SidebarBasePreset): SidebarConfig {
  return preset === "all" ? ALL_SIDEBAR_CONFIG : SMART_SIDEBAR_CONFIG
}

export const DEFAULT_SIDEBAR_CONFIG: SidebarConfig = sidebarConfigForPreset("smart")
