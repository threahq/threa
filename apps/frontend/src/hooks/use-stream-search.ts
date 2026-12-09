import { useState, useCallback, useRef, useMemo } from "react"
import { searchMessages, type SearchFilters, type SearchResultItem } from "@/api"
import { db, type CachedEvent } from "@/db"
import { requestDecryption } from "@/lib/crypto/decrypt-cache"
import { pickDecryptStreamFields, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useStreamFromStore } from "@/stores/stream-store"

interface UseStreamSearchOptions {
  workspaceId: string
  streamId: string
  e2eEnabled?: boolean
  userId?: string | null
}

export type SearchContentResolver = (event: CachedEvent) => Promise<string | null>

function readSealedEventPayload(
  event: CachedEvent
): { ciphertext: string; envelope: unknown; contentMarkdown?: string } | null {
  if (event.eventType !== "message_created") return null
  const payload = event.payload as Record<string, unknown> | undefined
  if (!payload || typeof payload.ciphertext !== "string" || !payload.envelope) return null
  return {
    ciphertext: payload.ciphertext,
    envelope: payload.envelope,
    contentMarkdown: typeof payload.contentMarkdown === "string" ? payload.contentMarkdown : undefined,
  }
}

export async function collectLocalMatches(
  events: CachedEvent[],
  query: string,
  resolve: SearchContentResolver
): Promise<SearchResultItem[]> {
  const lowerQuery = query.toLowerCase()
  const sorted = [...events].sort((a, b) => a._sequenceNum - b._sequenceNum)
  const resolved = await Promise.all(sorted.map(async (e) => ({ e, content: await resolve(e) })))
  const out: SearchResultItem[] = []
  for (const { e, content } of resolved) {
    if (!content || !content.toLowerCase().includes(lowerQuery)) continue
    const payload = e.payload as { messageId?: string }
    out.push({
      id: payload.messageId ?? e.id,
      streamId: e.streamId,
      content,
      authorId: e.actorId ?? "",
      authorType: e.actorType ?? "user",
      createdAt: e.createdAt,
      rank: 0,
    })
  }
  return out
}

export interface FlatMatch {
  messageId: string
  occurrence: number
}

interface UseStreamSearchReturn {
  query: string
  setQuery: (query: string) => void
  results: SearchResultItem[]
  isSearching: boolean
  hasSearched: boolean
  error: Error | null
  flatMatches: FlatMatch[]
  activeMatchIndex: number
  matchCount: number
  search: () => Promise<void>
  nextResult: () => void
  prevResult: () => void
  clear: () => void
  activeMessageId: string | null
  activeOccurrence: number
  focus: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
}

function countOccurrences(text: string, query: string): number {
  if (!query) return 0
  const lower = text.toLowerCase()
  const q = query.toLowerCase()
  let count = 0
  let pos = 0
  while ((pos = lower.indexOf(q, pos)) !== -1) {
    count++
    pos += q.length
  }
  return count
}

function buildFlatMatches(results: SearchResultItem[], query: string): FlatMatch[] {
  const matches: FlatMatch[] = []
  for (const result of results) {
    const count = countOccurrences(result.content, query)
    for (let i = 0; i < Math.max(count, 1); i++) {
      matches.push({ messageId: result.id, occurrence: i })
    }
  }
  return matches
}

async function searchLocalEvents(
  workspaceId: string,
  streamId: string,
  query: string,
  resolve: SearchContentResolver
): Promise<SearchResultItem[]> {
  const events = await db.events
    .where("[workspaceId+streamId]")
    .equals([workspaceId, streamId])
    .filter((e) => e.eventType === "message_created" || e.eventType === "companion_response")
    .toArray()
  return collectLocalMatches(events, query, resolve)
}

function mergeAndSort(local: SearchResultItem[], server: SearchResultItem[]): SearchResultItem[] {
  const seen = new Map<string, SearchResultItem>()
  for (const r of local) seen.set(r.id, r)
  for (const r of server) seen.set(r.id, r)
  return Array.from(seen.values()).sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
}

export function useStreamSearch({
  workspaceId,
  streamId,
  e2eEnabled = false,
  userId = null,
}: UseStreamSearchOptions): UseStreamSearchReturn {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<SearchResultItem[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [hasSearched, setHasSearched] = useState(false)
  const searchIdRef = useRef(0)
  const queryRef = useRef(query)
  queryRef.current = query
  const inputRef = useRef<HTMLInputElement>(null)
  const activeMatchIndexRef = useRef(activeMatchIndex)
  activeMatchIndexRef.current = activeMatchIndex

  const session = useE2eSession(workspaceId, userId ?? "")
  const sessionRef = useRef(session)
  sessionRef.current = session
  const streamRow = useStreamFromStore(workspaceId, streamId, pickDecryptStreamFields)
  const streamRowRef = useRef(streamRow)
  streamRowRef.current = streamRow

  const resolveContent = useCallback<SearchContentResolver>(
    async (event) => {
      const sealed = readSealedEventPayload(event)
      if (!sealed) {
        const payload = event.payload as { contentMarkdown?: string }
        return typeof payload.contentMarkdown === "string" ? payload.contentMarkdown : null
      }
      const ctx = resolveDecryptContext(workspaceId, event.streamId, sessionRef.current, streamRowRef.current)
      if (!ctx.ready) return null
      const entry = await requestDecryption(
        event.id,
        { contentMarkdown: sealed.contentMarkdown ?? "", envelope: sealed.envelope, ciphertext: sealed.ciphertext },
        ctx.opts
      )
      return entry.status === "decrypted" && entry.value ? entry.value.contentMarkdown : null
    },
    [workspaceId]
  )

  const flatMatches = useMemo(() => buildFlatMatches(results, query), [results, query])

  const search = useCallback(async () => {
    const trimmed = queryRef.current.trim()
    if (!trimmed) {
      setResults([])
      setActiveMatchIndex(0)
      return
    }

    const searchId = ++searchIdRef.current
    setIsSearching(true)
    setError(null)
    let localResults: SearchResultItem[] = []

    try {
      localResults = await searchLocalEvents(workspaceId, streamId, trimmed, resolveContent)
      if (searchId !== searchIdRef.current) return

      if (localResults.length > 0) {
        setResults(localResults)
        const localFlat = buildFlatMatches(localResults, trimmed)
        setActiveMatchIndex(localFlat.length > 0 ? localFlat.length - 1 : 0)
        setHasSearched(true)
      }

      if (e2eEnabled) {
        const localFlat = buildFlatMatches(localResults, trimmed)
        setResults(localResults)
        setActiveMatchIndex(localFlat.length > 0 ? localFlat.length - 1 : -1)
        setHasSearched(true)
        return
      }

      const filters: SearchFilters = { in: [streamId] }
      const response = await searchMessages(workspaceId, { query: trimmed, filters, exact: true, limit: 50 })
      if (searchId !== searchIdRef.current) return

      const merged = mergeAndSort(localResults, response.results)
      setResults(merged)
      const mergedFlat = buildFlatMatches(merged, trimmed)
      const prevActiveId =
        localResults.length > 0 ? buildFlatMatches(localResults, trimmed)[activeMatchIndexRef.current]?.messageId : null
      if (prevActiveId) {
        let restoredIdx = -1
        for (let i = mergedFlat.length - 1; i >= 0; i--) {
          if (mergedFlat[i].messageId === prevActiveId) {
            restoredIdx = i
            break
          }
        }
        setActiveMatchIndex(restoredIdx >= 0 ? restoredIdx : mergedFlat.length - 1)
      } else {
        setActiveMatchIndex(mergedFlat.length > 0 ? mergedFlat.length - 1 : -1)
      }
      setHasSearched(true)
    } catch (e) {
      if (searchId !== searchIdRef.current) return
      setError(e instanceof Error ? e : new Error("Search failed"))
      if (localResults.length === 0) {
        setResults([])
        setActiveMatchIndex(-1)
      }
    } finally {
      if (searchId === searchIdRef.current) {
        setIsSearching(false)
      }
    }
  }, [workspaceId, streamId, e2eEnabled, resolveContent])

  const prevResult = useCallback(() => {
    if (flatMatches.length === 0) return
    setActiveMatchIndex((prev) => (prev > 0 ? prev - 1 : flatMatches.length - 1))
  }, [flatMatches.length])

  const nextResult = useCallback(() => {
    if (flatMatches.length === 0) return
    setActiveMatchIndex((prev) => (prev < flatMatches.length - 1 ? prev + 1 : 0))
  }, [flatMatches.length])

  const clear = useCallback(() => {
    setQuery("")
    setResults([])
    setActiveMatchIndex(0)
    setError(null)
    setIsSearching(false)
    setHasSearched(false)
    searchIdRef.current++
  }, [])

  const focus = useCallback(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const activeMatch = flatMatches.length > 0 && activeMatchIndex >= 0 ? flatMatches[activeMatchIndex] : null

  return {
    query,
    setQuery,
    results,
    isSearching,
    error,
    flatMatches,
    activeMatchIndex,
    hasSearched,
    matchCount: flatMatches.length,
    search,
    nextResult,
    prevResult,
    clear,
    activeMessageId: activeMatch?.messageId ?? null,
    activeOccurrence: activeMatch?.occurrence ?? 0,
    focus,
    inputRef,
  }
}
