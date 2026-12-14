import { useEffect, useRef, useState } from "react"
import { hashKey, useQueryClient, type QueryKey } from "@tanstack/react-query"
import { db } from "@/db"

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: { storeAnswer?: boolean }
  }
}

const answersFromStore = new WeakSet<object>()

function storedAnswerId(queryKey: QueryKey): [workspaceId: string, key: string] | null {
  const workspaceId = queryKey[1]
  if (typeof workspaceId !== "string") return null
  return [workspaceId, hashKey(queryKey)]
}

export function usePersistStoredQueryAnswers() {
  const queryClient = useQueryClient()
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return
        if (!event.query.meta?.storeAnswer) return
        const id = storedAnswerId(event.query.queryKey)
        const data: unknown = event.query.state.data
        if (!id || typeof data !== "object" || data === null || answersFromStore.has(data)) return
        const [workspaceId, key] = id
        db.queryAnswers
          .put({ workspaceId, key, data, _cachedAt: Date.now() })
          .catch((error) => console.error("[storedQueryAnswers] Writing an answer to IndexedDB failed", error))
      }),
    [queryClient]
  )
}

export function useStoredQueryAnswer(queryKey: QueryKey, enabled: boolean): { awaitingStoredAnswer: boolean } {
  const queryClient = useQueryClient()
  const id = storedAnswerId(queryKey)
  const workspaceId = id?.[0]
  const key = id?.[1] ?? hashKey(queryKey)
  const liveKey = useRef(queryKey)
  liveKey.current = queryKey
  const [readFor, setReadFor] = useState<string | null>(null)
  const reading = enabled && workspaceId !== undefined

  useEffect(() => {
    if (!reading || workspaceId === undefined) return
    if (queryClient.getQueryData(liveKey.current) !== undefined) {
      setReadFor(key)
      return
    }
    let cancelled = false
    db.queryAnswers
      .get([workspaceId, key])
      .then((row) => {
        if (cancelled || !row || queryClient.getQueryData(liveKey.current) !== undefined) return
        if (typeof row.data === "object" && row.data !== null) answersFromStore.add(row.data)
        queryClient.setQueryData(liveKey.current, row.data, { updatedAt: row._cachedAt })
      })
      .catch((error) => console.error("[storedQueryAnswers] Reading a stored answer failed", error))
      .finally(() => {
        if (!cancelled) setReadFor(key)
      })
    return () => {
      cancelled = true
    }
  }, [reading, workspaceId, key, queryClient])

  return { awaitingStoredAnswer: reading && readFor !== key }
}
