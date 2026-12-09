import { CONTEXT_CATEGORIES, type ContextCategory } from "@threahq/types"
import type { CachedStreamContextItem } from "@/db"

export interface ContextRowFilters {
  category?: ContextCategory
  categories?: ContextCategory[]
  terms?: string[]
  authorId?: string
  before?: string
  after?: string
}

export function contextRowText(row: CachedStreamContextItem): string {
  const detail = row.detail as unknown as Record<string, unknown>
  const parts = [row.refId]
  for (const field of [
    "url",
    "title",
    "siteName",
    "description",
    "filename",
    "giphyTitle",
    "name",
    "note",
    "statusNote",
  ]) {
    const value = detail?.[field]
    if (typeof value === "string") parts.push(value)
  }
  return parts.join(" ").toLowerCase()
}

export function filterContextRows(
  rows: readonly CachedStreamContextItem[],
  filters: ContextRowFilters
): CachedStreamContextItem[] {
  const terms = (filters.terms ?? []).map((t) => t.toLowerCase()).filter(Boolean)
  return rows.filter((row) => {
    if (filters.category && row.category !== filters.category) return false
    if (filters.categories && !filters.categories.includes(row.category)) return false
    if (filters.authorId && row.authorId !== filters.authorId) return false
    if (filters.before && row.occurredAt >= filters.before) return false
    if (filters.after && row.occurredAt < filters.after) return false
    if (terms.length > 0) {
      const text = contextRowText(row)
      if (!terms.every((term) => text.includes(term))) return false
    }
    return true
  })
}

export function collapseContextRows(rows: readonly CachedStreamContextItem[]): CachedStreamContextItem[] {
  const groups = new Map<string, { row: CachedStreamContextItem; count: number }>()
  for (const row of rows) {
    const group = groups.get(row.groupRef)
    if (!group) {
      groups.set(row.groupRef, { row, count: 1 })
      continue
    }
    group.count += 1
    if (row.occurredAt > group.row.occurredAt) group.row = row
  }
  return [...groups.values()].map(({ row, count }) =>
    count > row.occurrenceCount ? { ...row, occurrenceCount: count } : row
  )
}

export function countByCategory(rows: readonly CachedStreamContextItem[]): Record<ContextCategory, number> {
  const counts = Object.fromEntries(CONTEXT_CATEGORIES.map((c) => [c, 0])) as Record<ContextCategory, number>
  for (const row of rows) counts[row.category] += 1
  return counts
}
