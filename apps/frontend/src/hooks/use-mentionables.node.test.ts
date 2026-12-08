import { describe, it, expect } from "vitest"
import { filterMentionables, filterBroadcastMentions } from "./use-mentionables"
import type { Mentionable } from "@/components/editor/triggers/types"

/**
 * Note: useMentionables hook tests require full ServicesProvider context
 * which is complex to set up. The hook combines data from useWorkspaceBootstrap
 * with broadcast mentions. The core logic is tested via filterMentionables below.
 *
 * Integration testing of useMentionables is covered by E2E tests.
 */

describe("filterMentionables", () => {
  const mentionables: Mentionable[] = [
    { id: "usr_1", slug: "alice", name: "Alice Smith", type: "user" },
    { id: "usr_2", slug: "bob", name: "Bob Jones", type: "user" },
    { id: "persona_1", slug: "ariadne", name: "Ariadne", type: "persona", avatarEmoji: "🧵" },
    { id: "broadcast:channel", slug: "channel", name: "Channel", type: "broadcast", avatarEmoji: "📢" },
    { id: "broadcast:here", slug: "here", name: "Here", type: "broadcast", avatarEmoji: "👋" },
  ]

  it("should filter by slug (case-insensitive)", () => {
    const result = filterMentionables(mentionables, "ali")
    expect(result).toHaveLength(1)
    expect(result[0].slug).toBe("alice")
  })

  it("should filter by name (case-insensitive)", () => {
    const result = filterMentionables(mentionables, "smith")
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe("Alice Smith")
  })

  it("should rank prefix matches above mid-word substring matches", () => {
    const withMidWordMatch: Mentionable[] = [
      // Defined first and matches "ali" only mid-word; the prefix match must win.
      { id: "usr_9", slug: "natalie", name: "Natalie Doe", type: "user" },
      { id: "usr_1", slug: "alice", name: "Alice Smith", type: "user" },
    ]
    const result = filterMentionables(withMidWordMatch, "ali")
    expect(result.map((item) => item.slug)).toEqual(["alice", "natalie"])
  })
})

describe("filterBroadcastMentions", () => {
  const slugs = (items: Mentionable[]) => items.map((m) => m.slug).sort()

  it("returns both in a channel", () => {
    expect(slugs(filterBroadcastMentions({ streamType: "channel" }))).toEqual(["channel", "here"])
  })

  it("returns only @here in a DM", () => {
    expect(slugs(filterBroadcastMentions({ streamType: "dm" }))).toEqual(["here"])
  })

  it("returns empty in a scratchpad", () => {
    expect(filterBroadcastMentions({ streamType: "scratchpad" })).toEqual([])
  })
})
