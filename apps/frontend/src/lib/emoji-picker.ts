import type { EmojiEntry } from "@threahq/types"
import { rankMatches } from "@/lib/match-score"

const BUILT_IN_EMOJI_GROUPS = [
  "smileys",
  "people",
  "animals",
  "food",
  "travel",
  "activities",
  "objects",
  "symbols",
  "flags",
] as const

export const EMOJI_GROUP_ORDER = ["custom", ...BUILT_IN_EMOJI_GROUPS] as const

export const DESKTOP_GRID_COLUMNS = 8
export const MAX_RECENTLY_USED_ROWS = 2

export const EMOJI_ROW_HEIGHT = 34
export const EMOJI_SECTION_HEADER_HEIGHT = 24
export const EMOJI_LIST_MAX_HEIGHT = 256
export const EMOJI_LIST_MIN_HEIGHT = EMOJI_ROW_HEIGHT * 2

export function fitEmojiListHeight(availableHeight: number | null, chromeHeight: number): number {
  if (availableHeight === null) return EMOJI_LIST_MAX_HEIGHT
  return Math.max(EMOJI_LIST_MIN_HEIGHT, Math.min(EMOJI_LIST_MAX_HEIGHT, availableHeight - chromeHeight))
}

export const EMOJI_POPOVER_MIN_HEIGHT = 180

export function recentSectionFits(availableHeight: number | null, recentHeight: number, footerHeight: number): boolean {
  if (availableHeight === null) return true
  return availableHeight - recentHeight - footerHeight >= EMOJI_LIST_MIN_HEIGHT
}

function groupIndex(group: string): number {
  const idx = (EMOJI_GROUP_ORDER as readonly string[]).indexOf(group)
  return idx === -1 ? EMOJI_GROUP_ORDER.length : idx
}

export function compareByDefaultOrder(a: EmojiEntry, b: EmojiEntry): number {
  const ga = groupIndex(a.group)
  const gb = groupIndex(b.group)
  if (ga !== gb) return ga - gb
  if (a.order !== b.order) return a.order - b.order
  if (a.shortcode === b.shortcode) return 0
  return a.shortcode < b.shortcode ? -1 : 1
}

export function sortByDefaultOrder(emojis: EmojiEntry[]): EmojiEntry[] {
  return [...emojis].sort(compareByDefaultOrder)
}

export function pickRecentlyUsed(emojis: EmojiEntry[], weights: Record<string, number>, limit: number): EmojiEntry[] {
  if (limit <= 0) return []
  const recent = emojis.filter((e) => (weights[e.shortcode] ?? 0) > 0)
  recent.sort((a, b) => {
    const wa = weights[a.shortcode] ?? 0
    const wb = weights[b.shortcode] ?? 0
    if (wa !== wb) return wb - wa
    return compareByDefaultOrder(a, b)
  })
  return recent.slice(0, limit)
}

export const QUICK_REACTION_COUNT = 6
export const DEFAULT_QUICK_REACTION_SHORTCODES = ["+1", "heart", "joy", "open_mouth", "cry", "fire"]

export function buildQuickEmojis(
  emojis: EmojiEntry[],
  weights: Record<string, number>,
  count: number = QUICK_REACTION_COUNT,
  defaults: string[] = DEFAULT_QUICK_REACTION_SHORTCODES,
  excludeShortcodes?: Set<string>
): EmojiEntry[] {
  if (!emojis.length) return []
  const result: EmojiEntry[] = []
  const seen = new Set<string>(excludeShortcodes)

  const byWeight = emojis
    .filter((e) => (weights[e.shortcode] ?? 0) > 0 && !seen.has(e.shortcode))
    .sort((a, b) => (weights[b.shortcode] ?? 0) - (weights[a.shortcode] ?? 0))
  for (const e of byWeight) {
    if (result.length >= count) break
    result.push(e)
    seen.add(e.shortcode)
  }

  const emojiMap = new Map(emojis.map((e) => [e.shortcode, e]))
  for (const shortcode of defaults) {
    if (result.length >= count) break
    const entry = emojiMap.get(shortcode)
    if (entry && !seen.has(shortcode)) {
      result.push(entry)
      seen.add(shortcode)
    }
  }

  if (result.length < count) {
    for (const e of sortByDefaultOrder(emojis)) {
      if (result.length >= count) break
      if (!seen.has(e.shortcode)) {
        result.push(e)
        seen.add(e.shortcode)
      }
    }
  }

  return result
}

export function filterBySearch(emojis: EmojiEntry[], query: string): EmojiEntry[] {
  return rankMatches(emojis, query, (e) => ({
    labels: [e.shortcode],
    keywords: [...e.aliases.filter((alias) => alias !== e.shortcode), ...(e.keywords ?? [])],
  }))
}

export function filterForColonTrigger(emojis: EmojiEntry[], query: string, all: EmojiEntry[] = emojis): EmojiEntry[] {
  const matches = filterBySearch(emojis, query)
  const emoticon = `:${query}`
  const lead = query ? all.find((entry) => entry.emoticons?.includes(emoticon)) : undefined
  if (!lead || matches.length === 0) return matches
  return [lead, ...matches.filter((entry) => entry !== lead)]
}

export function buildShortcodeIndex(emojis: EmojiEntry[]): Map<string, EmojiEntry> {
  const index = new Map<string, EmojiEntry>()
  for (const entry of emojis) {
    for (const alias of entry.aliases) index.set(alias, entry)
  }
  for (const entry of emojis) index.set(entry.shortcode, entry)
  return index
}

export function stripShortcodeColons(shortcode: string): string {
  return shortcode.startsWith(":") && shortcode.endsWith(":") ? shortcode.slice(1, -1) : shortcode
}

const PICKER_SECTION_ORDER = ["recent", ...BUILT_IN_EMOJI_GROUPS, "custom"] as const

export type PickerSectionKey = (typeof PICKER_SECTION_ORDER)[number]

export const PICKER_SECTION_LABELS: Record<PickerSectionKey, string> = {
  recent: "Recently used",
  smileys: "Smileys & emotion",
  people: "People & body",
  animals: "Animals & nature",
  food: "Food & drink",
  travel: "Travel & places",
  activities: "Activities",
  objects: "Objects",
  symbols: "Symbols",
  flags: "Flags",
  custom: "Custom",
}

export interface PickerSection {
  key: PickerSectionKey
  entries: EmojiEntry[]
}

export function searchRecentFirst(recent: EmojiEntry[], emojis: EmojiEntry[], query: string): EmojiEntry[] {
  const recentMatches = filterBySearch(recent, query)
  const shown = new Set(recentMatches)
  return [...recentMatches, ...filterBySearch(emojis, query).filter((entry) => !shown.has(entry))]
}

export function buildPickerSections(emojis: EmojiEntry[], recent: EmojiEntry[]): PickerSection[] {
  const byGroup = new Map<string, EmojiEntry[]>([["recent", recent]])
  for (const entry of sortByDefaultOrder(emojis)) {
    const group = byGroup.get(entry.group)
    if (group) group.push(entry)
    else byGroup.set(entry.group, [entry])
  }
  return PICKER_SECTION_ORDER.flatMap((key) => {
    const entries = byGroup.get(key) ?? []
    return entries.length > 0 ? [{ key, entries }] : []
  })
}

interface GridRow {
  start: number
  length: number
}

export interface GridLayout {
  rows: GridRow[]
  sectionStarts: number[]
  sectionRowCounts: number[]
  total: number
}

export function buildGridLayout(sectionCounts: readonly number[], columns: number): GridLayout {
  const rows: GridRow[] = []
  const sectionStarts: number[] = []
  const sectionRowCounts: number[] = []
  let start = 0
  for (const count of sectionCounts) {
    sectionStarts.push(start)
    const rowCount = Math.ceil(count / columns)
    for (let row = 0; row < rowCount; row++) {
      rows.push({ start: start + row * columns, length: Math.min(columns, count - row * columns) })
    }
    sectionRowCounts.push(rowCount)
    start += count
  }
  return { rows, sectionStarts, sectionRowCounts, total: start }
}

export function rowOf(index: number, layout: GridLayout): number {
  let low = 0
  let high = layout.rows.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (layout.rows[mid].start <= index) low = mid
    else high = mid - 1
  }
  return low
}

export function sectionAtOffset(
  offset: number,
  sectionRowCounts: readonly number[],
  rowHeight: number,
  headerHeight: number
): number {
  let top = 0
  let section = 0
  for (let i = 0; i < sectionRowCounts.length; i++) {
    if (top > offset) break
    section = i
    top += headerHeight + sectionRowCounts[i] * rowHeight
  }
  return section
}

type GridKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End" | "PageUp" | "PageDown"

export function moveSelection(index: number, key: GridKey, layout: GridLayout, pageRows: number): number {
  const { rows, total } = layout
  if (total === 0) return 0
  const row = rowOf(index, layout)
  const col = index - rows[row].start
  const toRow = (target: number) => {
    const { start, length } = rows[Math.max(0, Math.min(rows.length - 1, target))]
    return start + Math.min(col, length - 1)
  }

  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1)
    case "ArrowRight":
      return Math.min(total - 1, index + 1)
    case "ArrowUp":
      return toRow(row - 1)
    case "ArrowDown":
      return toRow(row + 1)
    case "PageUp":
      return toRow(row - pageRows)
    case "PageDown":
      return toRow(row + pageRows)
    case "Home":
      return 0
    case "End":
      return total - 1
  }
}
