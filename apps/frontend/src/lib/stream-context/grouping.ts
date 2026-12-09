import { formatShortMonthDay, formatWeekdayName } from "@/lib/dates"
import type { ContextItem } from "./types"

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function dayBucketLabel(date: Date, now: Date): string {
  const diffDays = Math.round((startOfDay(now).getTime() - startOfDay(date).getTime()) / 86_400_000)
  if (diffDays <= 0) return "Today"
  if (diffDays === 1) return "Yesterday"
  if (diffDays < 7) return formatWeekdayName(date)
  return formatShortMonthDay(date, date.getFullYear() !== now.getFullYear())
}

export interface TimelineGroup {
  label: string
  items: ContextItem[]
}

export function groupItemsByDay(items: ContextItem[], now: Date): TimelineGroup[] {
  const groups: TimelineGroup[] = []
  let current: TimelineGroup | null = null
  for (const item of items) {
    const label = dayBucketLabel(new Date(item.createdAt), now)
    if (!current || current.label !== label) {
      current = { label, items: [] }
      groups.push(current)
    }
    current.items.push(item)
  }
  return groups
}

export function markerIndexForDate(items: ContextItem[], endOfDayMs: number, now: Date): number {
  let flatIndex = 0
  for (const group of groupItemsByDay(items, now)) {
    if (Date.parse(group.items[0].createdAt) < endOfDayMs) return flatIndex
    flatIndex += 1 + group.items.length
  }
  return -1
}

export function oldestItemIndex(items: ContextItem[], now: Date): number {
  if (items.length === 0) return -1
  return items.length + groupItemsByDay(items, now).length - 1
}
