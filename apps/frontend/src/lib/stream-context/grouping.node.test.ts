import { describe, expect, it } from "vitest"
import { dayBucketLabel, groupItemsByDay } from "./grouping"
import type { ContextItem } from "./types"

const NOW = new Date(2026, 5, 24, 10, 0, 0)

function linkItem(date: Date): ContextItem {
  return {
    key: `link:${date.getTime()}`,
    category: "link",
    createdAt: date.toISOString(),
    sourceMessageId: "msg_1",
    snippet: "",
    url: "https://example.com",
    title: null,
    siteName: null,
    faviconUrl: null,
    imageUrl: null,
    previewKind: "generic",
    badge: null,
    refCount: 1,
  }
}

describe("dayBucketLabel", () => {
  it("uses a weekday within the last week and a date beyond it", () => {
    const weekday = dayBucketLabel(new Date(2026, 5, 21, 10, 0, 0), NOW)
    expect(weekday).not.toBe("Today")
    expect(weekday).not.toBe("Yesterday")

    const older = new Date(2026, 5, 14, 10, 0, 0)
    expect(dayBucketLabel(older, NOW)).toBe(older.toLocaleDateString(undefined, { month: "short", day: "numeric" }))
  })
})

describe("groupItemsByDay", () => {
  it("buckets consecutive items into day groups in order", () => {
    const items = [
      linkItem(new Date(2026, 5, 24, 9, 0, 0)),
      linkItem(new Date(2026, 5, 24, 8, 0, 0)),
      linkItem(new Date(2026, 5, 23, 20, 0, 0)),
    ]
    const groups = groupItemsByDay(items, NOW)
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday"])
    expect(groups[0].items).toHaveLength(2)
    expect(groups[1].items).toHaveLength(1)
  })
})
