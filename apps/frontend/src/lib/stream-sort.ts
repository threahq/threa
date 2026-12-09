import { useCallback, useState } from "react"
import { StreamTypes } from "@threahq/types"
import type { Stream } from "@threahq/types"
import type { UrgencyLevel } from "@/components/layout/sidebar/types"
import { getActivityTime } from "@/components/layout/sidebar/utils"
import { matchBand, scoreMatch } from "@/lib/match-score"
import { streamLabel } from "@/lib/streams"

export type StreamSortMode = "recency" | "alphabetical"

export const URGENCY_ORDER: Record<UrgencyLevel, number> = { mentions: 0, ai: 1, activity: 2, bot: 3, quiet: 4 }

export type SortableStream = Pick<Stream, "id" | "type" | "createdAt"> & {
  displayName?: string | null
  slug?: string | null
  lastMessagePreview?: { createdAt: string } | null
}

const STREAM_ID_MATCH_SCORE = 100

export function scoreStreamMatch(
  stream: Pick<Stream, "id" | "type" | "displayName" | "slug">,
  lowerQuery: string
): number {
  if (!lowerQuery) return 0
  const score = scoreMatch(lowerQuery, [streamLabel(stream)])
  if (score !== Infinity) return score
  if (stream.id.toLowerCase().includes(lowerQuery)) return STREAM_ID_MATCH_SCORE
  return Infinity
}

function typeRank(stream: SortableStream): number {
  return stream.type === StreamTypes.THREAD ? 1 : 0
}

function compareNames(a: SortableStream, b: SortableStream): number {
  const aName = streamLabel(a)
  const bName = streamLabel(b)
  return aName.localeCompare(bName)
}

export interface SortableEntry<S extends SortableStream> {
  stream: S
  score: number
  urgency: UrgencyLevel
}

export function compareStreamEntries<S extends SortableStream>(
  a: SortableEntry<S>,
  b: SortableEntry<S>,
  options: { isSearching: boolean; mode: StreamSortMode }
): number {
  if (options.isSearching) {
    const bandA = matchBand(a.score)
    const bandB = matchBand(b.score)
    if (bandA !== bandB) return bandA - bandB
    if (bandA > 0) {
      const typeDiff = typeRank(a.stream) - typeRank(b.stream)
      if (typeDiff !== 0) return typeDiff
    }
    if (a.score !== b.score) return a.score - b.score
    return compareNames(a.stream, b.stream)
  }
  if (options.mode === "alphabetical") {
    return compareNames(a.stream, b.stream)
  }
  const urgencyDiff = URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]
  if (urgencyDiff !== 0) return urgencyDiff
  const timeDiff = getActivityTime(b.stream) - getActivityTime(a.stream)
  if (timeDiff !== 0) return timeDiff
  return compareNames(a.stream, b.stream)
}

const SORT_PREFERENCE_KEY = "threa-stream-picker-sort"

export function readStoredStreamSortMode(): StreamSortMode {
  try {
    const value = localStorage.getItem(SORT_PREFERENCE_KEY)
    return value === "alphabetical" ? "alphabetical" : "recency"
  } catch {
    return "recency"
  }
}

export function writeStoredStreamSortMode(mode: StreamSortMode): void {
  try {
    localStorage.setItem(SORT_PREFERENCE_KEY, mode)
  } catch {}
}

export function useStoredStreamSortMode(): [StreamSortMode, (next: StreamSortMode) => void] {
  const [sortMode, setSortModeState] = useState<StreamSortMode>(() => readStoredStreamSortMode())
  const setSortMode = useCallback((next: StreamSortMode) => {
    setSortModeState(next)
    writeStoredStreamSortMode(next)
  }, [])
  return [sortMode, setSortMode]
}
