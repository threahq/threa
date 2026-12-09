import { useCallback, useRef, useSyncExternalStore } from "react"
import { hashKey, replaceEqualDeep, useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { CachedStreamBootstrap } from "@/sync/stream-sync"
import type { CacheReadableStreamBootstrap, StreamBootstrapSelect } from "@/sync/bootstrap-contract"
import { streamKeys } from "./use-streams"

/**
 * A stream's bootstrap as cached, re-read whenever that cache entry changes,
 * without fetching it. Not a disabled `useQuery`: an observer's options become
 * the query's, so invalidating the bootstrap would refetch through its
 * cache-only `queryFn` instead of the stream view's real one.
 */
export function useCachedStreamBootstrap(
  workspaceId: string,
  streamId: string | null | undefined
): CacheReadableStreamBootstrap | undefined
export function useCachedStreamBootstrap<T>(
  workspaceId: string,
  streamId: string | null | undefined,
  select: StreamBootstrapSelect<T>
): T | undefined
export function useCachedStreamBootstrap<T>(
  workspaceId: string,
  streamId: string | null | undefined,
  select?: StreamBootstrapSelect<T>
): T | undefined {
  const queryClient = useQueryClient()
  const key = streamKeys.bootstrap(workspaceId, streamId ?? "")
  const queryHash = hashKey(key)
  const subscribe = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event?.query.queryHash === queryHash) notify()
      }),
    [queryClient, queryHash]
  )
  const selected = useRef<{ bootstrap: CachedStreamBootstrap; select: StreamBootstrapSelect<T>; value: T }>(null)
  return useSyncExternalStore(subscribe, () => {
    const bootstrap = streamId ? queryClient.getQueryData<CachedStreamBootstrap>(key) : undefined
    if (!bootstrap || !select) return bootstrap as T | undefined
    const held = selected.current
    if (held?.bootstrap === bootstrap && held.select === select) return held.value
    const next = select(bootstrap)
    const value: T = Object.is(next, bootstrap) ? next : replaceEqualDeep(held?.value, next)
    selected.current = { bootstrap, select, value }
    return value
  })
}

export function readCachedStreamBootstrap(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string
): CacheReadableStreamBootstrap | undefined
export function readCachedStreamBootstrap<T>(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string,
  select: StreamBootstrapSelect<T>
): T | undefined
export function readCachedStreamBootstrap<T>(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string,
  select?: StreamBootstrapSelect<T>
): T | undefined {
  const bootstrap = queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId))
  if (!bootstrap || !select) return bootstrap as T | undefined
  return select(bootstrap)
}
