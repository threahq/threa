import type { EmojiEntry } from "@threahq/types"
import { rankMatches } from "@/lib/match-score"

// Custom leads: the grids have no group tabs, so a group after the built-ins is out of scroll reach.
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

/** Desktop grid row: w-8 (32px) + 2px vertical gap. */
export const EMOJI_ROW_HEIGHT = 34
export const EMOJI_LIST_MAX_HEIGHT = 256
export const EMOJI_LIST_MIN_HEIGHT = EMOJI_ROW_HEIGHT * 2

/**
 * Height for the virtualized emoji list so the popup fits the space it has.
 * `chromeHeight` is everything else in the popup (recently-used rows, search,
 * the preview footer); `availableHeight` is null until the popup is positioned.
 *
 * Below `EMOJI_LIST_MIN_HEIGHT` the grid stops being a grid, so the popup keeps
 * two rows and clips its own chrome instead.
 */
export function fitEmojiListHeight(availableHeight: number | null, chromeHeight: number): number {
  if (availableHeight === null) return EMOJI_LIST_MAX_HEIGHT
  return Math.max(EMOJI_LIST_MIN_HEIGHT, Math.min(EMOJI_LIST_MAX_HEIGHT, availableHeight - chromeHeight))
}

/**
 * Floor for a popover clamped to its collision-available height. A popover that
 * shrinks to whatever space it has always "fits", so the host stops flipping it
 * to the roomier side — a trigger near the viewport top would collapse the
 * picker to a sliver instead of opening downwards.
 */
export const EMOJI_POPOVER_MIN_HEIGHT = 180

/**
 * Whether the recently-used block still leaves the grid its two rows. When it
 * doesn't, dropping the block beats clipping emoji rows — a clipped row can hide
 * the keyboard selection with nothing on screen to reveal it.
 */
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

/** All emojis sorted by group then in-group order, no weight influence. */
export function sortByDefaultOrder(emojis: EmojiEntry[]): EmojiEntry[] {
  return [...emojis].sort(compareByDefaultOrder)
}

/**
 * Pick the top N recently-used emojis by weight.
 * Only emojis with weight > 0 qualify. Ties fall back to default order.
 */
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

/**
 * Build the quick-react emoji list (the lower "fresh picks" row).
 *
 * Emojis in excludeShortcodes are omitted so the bar never duplicates
 * reactions the user has already placed on the message — those are shown
 * in a separate active-reactions row above the separator.
 *
 * Slot priority: most-used by weight → static defaults → full picker in
 * default order (top-left), ensuring the bar always fills to count.
 */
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

  // Fill any remaining slots from the full list in default order (picker top-left).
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

/**
 * Filter and rank emojis for a search query. The canonical shortcode is the
 * primary match target; other aliases and the search keywords score a tier
 * below, so `:smile:` ranks above an emoji that merely lists "smile" as a
 * hidden synonym. Ties keep input order (default order for the grid, weight
 * order for recents).
 *
 * `aliases` includes the primary shortcode (see EmojiEntry), so it is
 * excluded from the keyword band to keep the tier intent explicit.
 */
export function filterBySearch(emojis: EmojiEntry[], query: string): EmojiEntry[] {
  return rankMatches(emojis, query, (e) => ({
    labels: [e.shortcode],
    keywords: [...e.aliases.filter((alias) => alias !== e.shortcode), ...(e.keywords ?? [])],
  }))
}

/**
 * `filterBySearch` for the composer's `:` trigger, where the query may be the
 * tail of an emoticon: `:p` means 😛 before it is a search for "p", which
 * 🅿️ would otherwise win on its "p" keyword.
 */
export function filterForColonTrigger(emojis: EmojiEntry[], query: string, all: EmojiEntry[] = emojis): EmojiEntry[] {
  const matches = filterBySearch(emojis, query)
  const emoticon = `:${query}`
  const lead = query ? all.find((entry) => entry.emoticons?.includes(emoticon)) : undefined
  // No hits, no list to lead: for the whole picker that is no popup (`:-)`
  // converts without one), for empty recents the main grid is first anyway.
  if (!lead || matches.length === 0) return matches
  return [lead, ...matches.filter((entry) => entry !== lead)]
}

/**
 * Index every emoji by its primary shortcode *and* its aliases, because the
 * backend accepts any alias in `:shortcode:` markdown — a primary-only index
 * leaves `:smiley_cat:` rendering as literal text.
 *
 * Aliases are globally unique (guarded by emoji.test.ts), but primaries are
 * written last so a stale cached list can never shadow one.
 */
export function buildShortcodeIndex(emojis: EmojiEntry[]): Map<string, EmojiEntry> {
  const index = new Map<string, EmojiEntry>()
  for (const entry of emojis) {
    for (const alias of entry.aliases) index.set(alias, entry)
  }
  for (const entry of emojis) index.set(entry.shortcode, entry)
  return index
}

/** Strip the wrapping colons from `:name:`, leaving a bare name unchanged. */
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

/**
 * Compute the next selected index when pressing an arrow key.
 * Returns the same index when the movement is blocked at an edge.
 *
 * Column-preserving across the section boundary: moving down from the last
 * (possibly partial) row of Recently used jumps to the same column in the
 * first row of Emojis, clamped to the last Emojis item.
 */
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
        // Cross into "all" at same col, clamped to last "all" item.
        if (allCount === 0) return index
        return recentCount + Math.min(coord.col, allCount - 1)
      }
      // section === "all"
      const allRows = Math.ceil(allCount / columns)
      if (coord.row >= allRows - 1) return index
      const nextInSection = index + columns
      return Math.min(nextInSection, total - 1)
    }
    case "ArrowUp": {
      if (coord.section === "all") {
        if (coord.row > 0) return index - columns
        if (recentCount === 0) return index
        // Cross back into "recent" at same col, clamped to last "recent" item.
        const recentRows = Math.ceil(recentCount / columns)
        const target = (recentRows - 1) * columns + coord.col
        return Math.min(target, recentCount - 1)
      }
      // section === "recent"
      return coord.row > 0 ? index - columns : index
    }
  }
}
