import { useCallback, useEffect, useMemo, useRef } from "react"
import { useSearch } from "@/hooks"
import { localStartOfDayISO } from "@/lib/dates"
import {
  useWorkspaceBots,
  useWorkspacePersonas,
  useWorkspaceStreams,
  useWorkspaceUsers,
} from "@/stores/workspace-store"
import { parseSearchQuery, type ParsedFilter } from "@/lib/search-query-parser"
import {
  recordSearchClick,
  type MemoExplorerResult,
  type SearchClickTarget,
  type SearchCluster,
  type SearchFilters,
} from "@/api"
import type { ArchiveStatus } from "@/api"
import { MAX_SEARCH_PHRASES, STREAM_TYPES, type SearchRefinement, type StreamType } from "@threahq/types"

export const SEARCH_DEBOUNCE_MS = 300
const SEARCH_RESULT_LIMIT = 50

export interface MessageSearchState {
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
  isLoading: boolean
  error: Error | null
  validationError: string | null
  parsedFilters: ParsedFilter[]
  searchText: string
  hasQuery: boolean
  refineNote: string | null
  refineFailed: boolean
  retryRefine: () => void
  exploreHref: string
  recordResultClick: (target: SearchClickTarget) => void
}

interface SlugOwner {
  id: string
  slug: string | null
}

export function createSlugResolvers(
  users: readonly SlugOwner[],
  personas: readonly SlugOwner[],
  bots: readonly SlugOwner[]
) {
  const resolveUserSlug = (slug: string) => users.find((u) => u.slug === slug)?.id ?? null
  const resolveActorSlug = (slug: string) =>
    resolveUserSlug(slug) ?? personas.find((p) => p.slug === slug)?.id ?? bots.find((b) => b.slug === slug)?.id ?? null
  return { resolveUserSlug, resolveActorSlug }
}

export function useMessageSearch(
  workspaceId: string,
  query: string,
  refines: SearchRefinement[] = []
): MessageSearchState {
  const users = useWorkspaceUsers(workspaceId)
  const personas = useWorkspacePersonas(workspaceId)
  const bots = useWorkspaceBots(workspaceId)
  const streams = useWorkspaceStreams(workspaceId)
  const { clusters, memos, queryLogId, refine, isLoading, error, search, clear } = useSearch({
    workspaceId,
    limit: SEARCH_RESULT_LIMIT,
  })

  const {
    filters: parsedFilters,
    text: searchText,
    semanticText,
    phrases,
  } = useMemo(() => parseSearchQuery(query), [query])
  const validationError = validationErrorFor(phrases.length)

  const apiFilters = useMemo((): SearchFilters => {
    const filters: SearchFilters = {}

    const { resolveUserSlug, resolveActorSlug } = createSlugResolvers(users, personas, bots)
    const resolveStreamSlug = (slug: string) => streams.find((s) => s.slug === slug)?.id ?? null

    for (const filter of parsedFilters) {
      switch (filter.type) {
        case "from": {
          const actorId = resolveActorSlug(filter.value)
          if (actorId) filters.from = actorId
          break
        }
        case "with": {
          const actorId = resolveActorSlug(filter.value)
          if (actorId) filters.with = [...(filters.with ?? []), actorId]
          break
        }
        case "type":
          if ((STREAM_TYPES as readonly string[]).includes(filter.value)) {
            filters.type = [...(filters.type ?? []), filter.value as StreamType]
          }
          break
        case "status":
          if (filter.value === "active" || filter.value === "archived") {
            filters.status = [...(filters.status ?? []), filter.value as ArchiveStatus]
          }
          break
        case "in": {
          const id = filter.raw.startsWith("in:#") ? resolveStreamSlug(filter.value) : resolveUserSlug(filter.value)
          if (id) filters.in = [...(filters.in ?? []), id]
          break
        }
        case "after": {
          const iso = localStartOfDayISO(filter.value)
          if (iso) filters.after = iso
          break
        }
        case "before": {
          const iso = localStartOfDayISO(filter.value)
          if (iso) filters.before = iso
          break
        }
      }
    }

    if (!parsedFilters.some((filter) => filter.type === "status")) {
      filters.status = ["active", "archived"]
    }

    return filters
  }, [parsedFilters, users, personas, bots, streams])

  const hasQuery = searchText.trim().length > 0 || phrases.length > 0 || parsedFilters.length > 0

  const filtersKey = JSON.stringify(apiFilters)
  const filtersRef = useRef(apiFilters)
  filtersRef.current = apiFilters
  const phrasesKey = JSON.stringify(phrases)
  const phrasesRef = useRef(phrases)
  phrasesRef.current = phrases
  const refinesKey = JSON.stringify(refines)
  const refinesRef = useRef(refines)
  refinesRef.current = refines

  const runSearch = useCallback(() => {
    if (refinesRef.current.length > 0) {
      void search(semanticText, filtersRef.current, phrasesRef.current, refinesRef.current)
    } else if (phrasesRef.current.length > 0) {
      void search(semanticText, filtersRef.current, phrasesRef.current)
    } else {
      void search(semanticText, filtersRef.current)
    }
  }, [search, semanticText])

  useEffect(() => {
    if (!hasQuery || validationError) {
      clear()
      return
    }

    const timer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS)

    return () => clearTimeout(timer)
  }, [hasQuery, validationError, filtersKey, phrasesKey, refinesKey, runSearch, clear])

  const recordResultClick = useCallback(
    (target: SearchClickTarget) => {
      if (!queryLogId) return
      recordSearchClick(workspaceId, queryLogId, target).catch((err: unknown) => {
        console.warn("Failed to record search click", err)
      })
    },
    [workspaceId, queryLogId]
  )

  return {
    clusters,
    memos,
    isLoading,
    error,
    validationError,
    parsedFilters,
    searchText,
    hasQuery,
    refineNote: refine?.applied ? refine.note : null,
    refineFailed: refine?.applied === false,
    retryRefine: runSearch,
    exploreHref: `/w/${workspaceId}/memory?q=${encodeURIComponent(searchText)}`,
    recordResultClick,
  }
}

function validationErrorFor(phraseCount: number): string | null {
  if (phraseCount > MAX_SEARCH_PHRASES) return `Search supports at most ${MAX_SEARCH_PHRASES} quoted phrases.`
  return null
}
