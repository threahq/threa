import { useState, useCallback, useRef } from "react"
import type { SearchRefinement } from "@threahq/types"
import {
  searchMessages,
  type MemoExplorerResult,
  type SearchCluster,
  type SearchFilters,
  type SearchResultItem,
  type SearchRefineOutcome,
} from "@/api"

interface UseSearchOptions {
  workspaceId: string
  limit?: number
}

interface UseSearchReturn {
  results: SearchResultItem[]
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
  queryLogId: string | null
  refine: SearchRefineOutcome | null
  isLoading: boolean
  error: Error | null
  search: (query: string, filters?: SearchFilters, phrases?: string[], refine?: SearchRefinement[]) => Promise<void>
  clear: () => void
}

export function useSearch({ workspaceId, limit }: UseSearchOptions): UseSearchReturn {
  const [results, setResults] = useState<SearchResultItem[]>([])
  const [clusters, setClusters] = useState<SearchCluster[]>([])
  const [memos, setMemos] = useState<MemoExplorerResult[]>([])
  const [queryLogId, setQueryLogId] = useState<string | null>(null)
  const [refine, setRefine] = useState<SearchRefineOutcome | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const requestIdRef = useRef(0)

  const search = useCallback(
    async (query: string, filters?: SearchFilters, phrases?: string[], refine?: SearchRefinement[]) => {
      const requestId = ++requestIdRef.current
      setIsLoading(true)
      setError(null)

      try {
        const request = { query, filters, phrases, refine, limit }
        let response = await searchMessages(workspaceId, request)
        if (requestId !== requestIdRef.current) return
        if (refine && refine.length > 0 && response.refine?.applied === false) {
          response = await searchMessages(workspaceId, request)
          if (requestId !== requestIdRef.current) return
        }
        setResults(response.results)
        setClusters(response.clusters)
        setMemos(response.memos)
        setQueryLogId(response.queryLogId)
        setRefine(response.refine)
      } catch (e) {
        if (requestId !== requestIdRef.current) return
        setError(e instanceof Error ? e : new Error("Search failed"))
        setResults([])
        setClusters([])
        setMemos([])
        setQueryLogId(null)
        setRefine(null)
      } finally {
        if (requestId === requestIdRef.current) {
          setIsLoading(false)
        }
      }
    },
    [workspaceId, limit]
  )

  const clear = useCallback(() => {
    requestIdRef.current++
    setResults([])
    setClusters([])
    setMemos([])
    setQueryLogId(null)
    setRefine(null)
    setError(null)
    setIsLoading(false)
  }, [])

  return { results, clusters, memos, queryLogId, refine, isLoading, error, search, clear }
}
