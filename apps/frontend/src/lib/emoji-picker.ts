import type { EmojiEntry } from "@threahq/types"
import { rankMatches } from "@/lib/match-score"

export const EMOJI_GROUP_ORDER = [
  "custom",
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

export const DESKTOP_GRID_COLUMNS = 8
export const MAX_RECENTLY_USED_ROWS = 2

export const EMOJI_ROW_HEIGHT = 34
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

export function chunkByColumns<T>(items: T[], columns: number): T[][] {
  const result: T[][] = []
  for (let i = 0; i < items.length; i += columns) {
    result.push(items.slice(i, i + columns))
  }
  return result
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

export type Section = "recent" | "all"

export interface GridCoord {
  section: Section
  row: number
  col: number
}

export interface GridGeometry {
  recentCount: number
  allCount: number
  columns: number
}

export function totalCount(g: GridGeometry): number {
  return g.recentCount + g.allCount
}

export function indexToCoord(index: number, g: GridGeometry): GridCoord {
  if (index < g.recentCount) {
    return { section: "recent", row: Math.floor(index / g.columns), col: index % g.columns }
  }
  const eIdx = index - g.recentCount
  return { section: "all", row: Math.floor(eIdx / g.columns), col: eIdx % g.columns }
}

export function moveSelection(
  index: number,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
  g: GridGeometry
): number {
  const total = totalCount(g)
  if (total === 0) return 0
  const { recentCount, allCount, columns } = g
  const coord = indexToCoord(index, g)

  switch (key) {
    case "ArrowLeft":
      return index > 0 ? index - 1 : index
    case "ArrowRight":
      return index < total - 1 ? index + 1 : index
    case "ArrowDown": {
      if (coord.section === "recent") {
        const recentRows = Math.ceil(recentCount / columns)
        const nextInSection = index + columns
        if (coord.row < recentRows - 1 && nextInSection < recentCount) {
          return nextInSection
        }
        if (allCount === 0) return index
        return recentCount + Math.min(coord.col, allCount - 1)
      }
      const allRows = Math.ceil(allCount / columns)
      if (coord.row >= allRows - 1) return index
      const nextInSection = index + columns
      return Math.min(nextInSection, total - 1)
    }
    case "ArrowUp": {
      if (coord.section === "all") {
        if (coord.row > 0) return index - columns
        if (recentCount === 0) return index
        const recentRows = Math.ceil(recentCount / columns)
        const target = (recentRows - 1) * columns + coord.col
        return Math.min(target, recentCount - 1)
      }
      return coord.row > 0 ? index - columns : index
    }
  }
}
