import { describe, expect, it } from "vitest"
import { StreamTypes } from "@threahq/types"
import type { Stream } from "@threahq/types"
import type { UrgencyLevel } from "@/components/layout/sidebar/types"
import {
  compareStreamEntries,
  scoreStreamMatch,
  type SortableEntry,
  type SortableStream,
  type StreamSortMode,
} from "./stream-sort"

function makeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: overrides.id ?? "stream_x",
    workspaceId: "ws_1",
    type: overrides.type ?? StreamTypes.CHANNEL,
    displayName: overrides.displayName ?? null,
    slug: overrides.slug ?? null,
    description: null,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "usr_a",
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
  }
}

function makeSortable(overrides: Partial<Stream> & { lastMessageAt?: string } = {}): SortableStream {
  const stream = makeStream(overrides)
  return {
    ...stream,
    lastMessagePreview: overrides.lastMessageAt ? { createdAt: overrides.lastMessageAt } : null,
  }
}

function makeEntry<S extends SortableStream>(
  stream: S,
  overrides: { score?: number; urgency?: UrgencyLevel } = {}
): SortableEntry<S> {
  return { stream, score: overrides.score ?? 0, urgency: overrides.urgency ?? "quiet" }
}

function sort<S extends SortableStream>(
  entries: SortableEntry<S>[],
  options: { isSearching: boolean; mode: StreamSortMode }
): string[] {
  return [...entries].sort((a, b) => compareStreamEntries(a, b, options)).map((e) => e.stream.id)
}

describe("scoreStreamMatch", () => {
  it("ranks exact match best, then prefix, then substring, then fuzzy, then id-fallback", () => {
    const general = makeStream({ id: "stream_a", slug: "general" })
    const generic = makeStream({ id: "stream_b", slug: "generic" })
    const ageneral = makeStream({ id: "stream_c", slug: "ageneral" })
    const fuzzy = makeStream({ id: "stream_d", slug: "growth-plan" })
    const idMatch = makeStream({ id: "stream_general_id", slug: "elsewhere" })

    const scores = [
      scoreStreamMatch(general, "#general"),
      scoreStreamMatch(generic, "#gen"),
      scoreStreamMatch(ageneral, "general"),
      scoreStreamMatch(fuzzy, "grpl"),
      scoreStreamMatch(idMatch, "general"),
    ]
    expect(scores[0]).toBe(0)
    expect(scores.every((s) => s !== Infinity)).toBe(true)
    expect([...scores]).toEqual([...scores].sort((a, b) => a - b))
  })
})

describe("compareStreamEntries — searching", () => {
  it("sinks a thread below top-level streams it ties or beats within the partial band", () => {
    const entries = [
      // "auth" mid-word in "reauthorize" (partial band) vs the same band on a thread
      // whose better score would otherwise put it first.
      makeEntry(makeSortable({ id: "s_thread", type: StreamTypes.THREAD, displayName: "Reauth notes" }), { score: 8 }),
      makeEntry(makeSortable({ id: "s_channel", slug: "reauthorize" }), { score: 11 }),
    ]
    expect(sort(entries, { isSearching: true, mode: "recency" })).toEqual(["s_channel", "s_thread"])
  })
})

describe("compareStreamEntries — browsing in recency mode", () => {
  it("prioritizes urgency before recency", () => {
    const old = makeSortable({
      id: "s_old_mention",
      slug: "old",
      lastMessageAt: "2025-01-01T00:00:00.000Z",
    })
    const recent = makeSortable({
      id: "s_recent_quiet",
      slug: "recent",
      lastMessageAt: "2026-04-29T00:00:00.000Z",
    })

    const result = sort([makeEntry(recent, { urgency: "quiet" }), makeEntry(old, { urgency: "mentions" })], {
      isSearching: false,
      mode: "recency",
    })
    expect(result).toEqual(["s_old_mention", "s_recent_quiet"])
  })

  it("falls through to activity time when urgency ties", () => {
    const olderQuiet = makeSortable({
      id: "s_older",
      slug: "older",
      lastMessageAt: "2026-01-01T00:00:00.000Z",
    })
    const newerQuiet = makeSortable({
      id: "s_newer",
      slug: "newer",
      lastMessageAt: "2026-04-29T00:00:00.000Z",
    })

    const result = sort([makeEntry(olderQuiet, { urgency: "quiet" }), makeEntry(newerQuiet, { urgency: "quiet" })], {
      isSearching: false,
      mode: "recency",
    })
    expect(result).toEqual(["s_newer", "s_older"])
  })
})
