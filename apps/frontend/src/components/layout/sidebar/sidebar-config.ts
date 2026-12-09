import type {
  SidebarConfig,
  SidebarSection,
  SidebarSectionSpec,
  SidebarSectionFilter,
  SidebarSectionOrder,
  SidebarBasePreset,
  SidebarTypeSection,
  SidebarQuickLink,
  SidebarQuickLinkKey,
  SidebarQuickLinkVisibility,
} from "@threahq/types"
import {
  SMART_SIDEBAR_CONFIG,
  ALL_SIDEBAR_CONFIG,
  DEFAULT_QUICK_LINKS,
  QUICK_LINKS_SECTION_ID,
  quickLinkHasActiveState,
  defaultSectionOrder,
} from "@threahq/types"
import type { CollapseState } from "@/contexts"
import { SMART_SECTIONS } from "./config"

export type { SidebarConfig, SidebarSection, SidebarSectionSpec, SidebarSectionFilter, SidebarBasePreset }

export const UNREAD_SECTION_ID = "unread"

export function labelSectionId(labelId: string): string {
  return `label:${labelId}`
}

export function customSectionId(sectionId: string): string {
  return `custom:${sectionId}`
}

export function newCustomSectionId(): string {
  return crypto.randomUUID()
}

export function hasLabelSection(config: SidebarConfig, labelId: string): boolean {
  return config.sections.some((s) => s.spec.kind === "label" && s.spec.labelId === labelId)
}

const TYPE_SECTION_IDS: Record<SidebarTypeSection, string> = {
  scratchpad: "scratchpads",
  channel: "channels",
  dm: "dms",
  doc: "docs",
}

export function sectionIdForSpec(spec: SidebarSectionSpec): string {
  switch (spec.kind) {
    case "smart":
      return spec.bucket
    case "type":
      return TYPE_SECTION_IDS[spec.streamType]
    case "label":
      return labelSectionId(spec.labelId)
    case "custom":
      return customSectionId(spec.sectionId)
    case "unread":
      return UNREAD_SECTION_ID
    case "quicklinks":
      return QUICK_LINKS_SECTION_ID
  }
}

export function hasSection(config: SidebarConfig, spec: SidebarSectionSpec): boolean {
  const id = sectionIdForSpec(spec)
  return config.sections.some((s) => sectionIdForSpec(s.spec) === id)
}

export function addSection(config: SidebarConfig, spec: SidebarSectionSpec): SidebarConfig {
  if (hasSection(config, spec)) return config
  return { ...config, sections: [...config.sections, { id: sectionIdForSpec(spec), spec }] }
}

export function addSectionAt(config: SidebarConfig, spec: SidebarSectionSpec, index: number): SidebarConfig {
  if (hasSection(config, spec)) return config
  const at = Math.max(0, Math.min(index, config.sections.length))
  const next = [...config.sections]
  next.splice(at, 0, { id: sectionIdForSpec(spec), spec })
  return { ...config, sections: next }
}

export function removeSection(config: SidebarConfig, sectionId: string): SidebarConfig {
  return { ...config, sections: config.sections.filter((s) => s.id !== sectionId) }
}

export function moveSection(config: SidebarConfig, activeId: string, overId: string): SidebarConfig {
  if (activeId === overId) return config
  const from = config.sections.findIndex((s) => s.id === activeId)
  const to = config.sections.findIndex((s) => s.id === overId)
  if (from === -1 || to === -1) return config
  const next = [...config.sections]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return { ...config, sections: next }
}

function sameSectionOrder(a: SidebarSection[], b: SidebarSection[]): boolean {
  return a.length === b.length && a.every((s, i) => sectionIdForSpec(s.spec) === sectionIdForSpec(b[i].spec))
}

function quickLinksAreDefault(links: SidebarQuickLink[]): boolean {
  return (
    links.length === DEFAULT_QUICK_LINKS.length &&
    links.every((link, i) => link.key === DEFAULT_QUICK_LINKS[i].key && link.visibility === "show")
  )
}

export function isPristinePreset(config: SidebarConfig): SidebarBasePreset | null {
  if (!quickLinksAreDefault(config.quickLinks)) return null
  if (sameSectionOrder(config.sections, SMART_SIDEBAR_CONFIG.sections)) return "smart"
  if (sameSectionOrder(config.sections, ALL_SIDEBAR_CONFIG.sections)) return "all"
  return null
}

export function setQuickLinkVisibility(
  config: SidebarConfig,
  key: SidebarQuickLinkKey,
  visibility: SidebarQuickLinkVisibility
): SidebarConfig {
  const next = visibility === "active" && !quickLinkHasActiveState(key) ? "show" : visibility
  return {
    ...config,
    quickLinks: config.quickLinks.map((link) => (link.key === key ? { ...link, visibility: next } : link)),
  }
}

export function moveQuickLink(config: SidebarConfig, activeKey: string, overKey: string): SidebarConfig {
  if (activeKey === overKey) return config
  const from = config.quickLinks.findIndex((link) => link.key === activeKey)
  const to = config.quickLinks.findIndex((link) => link.key === overKey)
  if (from === -1 || to === -1) return config
  const next = [...config.quickLinks]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return { ...config, quickLinks: next }
}

export function toggleLabelSection(config: SidebarConfig, labelId: string): SidebarConfig {
  const spec: SidebarSectionSpec = { kind: "label", labelId }
  return hasSection(config, spec) ? removeSection(config, labelSectionId(labelId)) : addSection(config, spec)
}

export type CustomSectionSpec = Extract<SidebarSectionSpec, { kind: "custom" }>

export function customSections(config: SidebarConfig): CustomSectionSpec[] {
  return config.sections.flatMap((s) => (s.spec.kind === "custom" ? [s.spec] : []))
}

export function createCustomSection(config: SidebarConfig, sectionId: string, name: string): SidebarConfig {
  const trimmed = name.trim()
  if (!trimmed) return config
  const spec: CustomSectionSpec = { kind: "custom", sectionId, name: trimmed, streamIds: [] }
  return { ...config, sections: [...config.sections, { id: customSectionId(sectionId), spec }] }
}

export function renameCustomSection(config: SidebarConfig, sectionId: string, name: string): SidebarConfig {
  const trimmed = name.trim()
  if (!trimmed) return config
  let changed = false
  const sections = config.sections.map((section) => {
    if (section.spec.kind !== "custom" || section.spec.sectionId !== sectionId) return section
    if (section.spec.name === trimmed) return section
    changed = true
    return { ...section, spec: { ...section.spec, name: trimmed } }
  })
  return changed ? { ...config, sections } : config
}

export function setSectionFilter(
  config: SidebarConfig,
  sectionId: string,
  filter: SidebarSectionFilter
): SidebarConfig {
  const current = config.sections.find((section) => section.id === sectionId)
  if (!current) return config
  if ((current.filter ?? "all") === filter) return config

  const sections = config.sections.map((section) => {
    if (section.id !== sectionId) return section
    if (filter === "all") {
      const { filter: _drop, ...rest } = section
      return rest
    }
    return { ...section, filter }
  })
  return { ...config, sections }
}

export function setSectionOrder(
  config: SidebarConfig,
  sectionId: string,
  order: SidebarSectionOrder | null
): SidebarConfig {
  const current = config.sections.find((section) => section.id === sectionId)
  if (!current) return config
  const defaultOrder = defaultSectionOrder(current.spec)
  if ((current.order ?? defaultOrder) === order) return config

  const sections = config.sections.map((section) => {
    if (section.id !== sectionId) return section
    const { order: _drop, ...rest } = section
    return order === null || order === defaultOrder ? rest : { ...rest, order }
  })
  return { ...config, sections }
}

export function setSectionReverse(config: SidebarConfig, sectionId: string, reverse: boolean): SidebarConfig {
  const current = config.sections.find((section) => section.id === sectionId)
  if (!current) return config
  if ((current.reverse ?? false) === reverse) return config

  const sections = config.sections.map((section) => {
    if (section.id !== sectionId) return section
    const { reverse: _drop, ...rest } = section
    return reverse ? { ...rest, reverse } : rest
  })
  return { ...config, sections }
}

export function getStreamCustomSectionId(config: SidebarConfig, streamId: string): string | null {
  for (const s of config.sections) {
    if (s.spec.kind === "custom" && s.spec.streamIds.includes(streamId)) return s.spec.sectionId
  }
  return null
}

export function setStreamCustomSection(
  config: SidebarConfig,
  streamId: string,
  sectionId: string | null
): SidebarConfig {
  const targetExists =
    sectionId === null ||
    config.sections.some((section) => section.spec.kind === "custom" && section.spec.sectionId === sectionId)
  if (!targetExists) return config

  let changed = false
  const sections = config.sections.map((section) => {
    const spec = section.spec
    if (spec.kind !== "custom") return section
    const without = spec.streamIds.filter((id) => id !== streamId)
    const next = spec.sectionId === sectionId ? [...without, streamId] : without
    if (next.length === spec.streamIds.length && next.every((id, i) => id === spec.streamIds[i])) return section
    changed = true
    return { ...section, spec: { ...spec, streamIds: next } }
  })
  return changed ? { ...config, sections } : config
}

export interface SectionPresentation {
  label: string
  icon?: string
  tiered: boolean
  compact: boolean
  showPreviewOnHover: boolean
  hideWhenEmpty: boolean
  defaultCollapse: CollapseState
}

const TYPE_PRESENTATION: Record<SidebarTypeSection, SectionPresentation> = {
  scratchpad: {
    label: "Scratchpads",
    tiered: true,
    compact: true,
    showPreviewOnHover: true,
    hideWhenEmpty: false,
    defaultCollapse: "open",
  },
  channel: {
    label: "Channels",
    tiered: true,
    compact: true,
    showPreviewOnHover: true,
    hideWhenEmpty: false,
    defaultCollapse: "open",
  },
  dm: {
    label: "Direct Messages",
    tiered: true,
    compact: true,
    showPreviewOnHover: true,
    hideWhenEmpty: true,
    defaultCollapse: "open",
  },
  doc: {
    label: "Docs",
    tiered: true,
    compact: true,
    showPreviewOnHover: true,
    hideWhenEmpty: false,
    defaultCollapse: "open",
  },
}

const LABEL_PRESENTATION: SectionPresentation = {
  label: "",
  tiered: true,
  compact: true,
  showPreviewOnHover: true,
  hideWhenEmpty: false,
  defaultCollapse: "open",
}

const QUICK_LINKS_PRESENTATION: SectionPresentation = {
  label: "Quick Links",
  tiered: false,
  compact: false,
  showPreviewOnHover: false,
  hideWhenEmpty: false,
  defaultCollapse: "open",
}

function customSectionPresentation(name: string): SectionPresentation {
  return {
    label: name,
    tiered: true,
    compact: true,
    showPreviewOnHover: true,
    hideWhenEmpty: false,
    defaultCollapse: "open",
  }
}

const UNREAD_PRESENTATION: SectionPresentation = {
  label: "Inbox",
  tiered: false,
  compact: true,
  showPreviewOnHover: true,
  hideWhenEmpty: false,
  defaultCollapse: "open",
}

export function sectionPresentation(spec: SidebarSectionSpec): SectionPresentation {
  if (spec.kind === "type") return TYPE_PRESENTATION[spec.streamType]
  if (spec.kind === "label") return LABEL_PRESENTATION
  if (spec.kind === "custom") return customSectionPresentation(spec.name)
  if (spec.kind === "unread") return UNREAD_PRESENTATION
  if (spec.kind === "quicklinks") return QUICK_LINKS_PRESENTATION

  const config = SMART_SECTIONS[spec.bucket]
  return {
    label: config.label,
    icon: config.icon,
    tiered: spec.bucket === "other",
    compact: config.compact,
    showPreviewOnHover: config.showPreviewOnHover,
    hideWhenEmpty: true,
    defaultCollapse: spec.bucket === "other" ? "collapsed" : "open",
  }
}
