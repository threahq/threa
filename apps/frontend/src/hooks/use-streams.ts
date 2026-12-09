import { useCallback } from "react"
import { useQuery, useQueryClient, type QueryStatus } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useSocket, useStreamService } from "@/contexts"
import { debugBootstrap } from "@/lib/bootstrap-debug"
import { getQueryLoadState, isTerminalBootstrapError, type QueryLoadState } from "@/lib/query-load-state"
import { STREAM_BOOTSTRAP_QUERY_OPTIONS } from "@/lib/stream-bootstrap-query"
import { db } from "@/db"
import { joinRoomBestEffort } from "@/lib/socket-room"
import { applyStreamBootstrap, toCachedStreamBootstrap, type CachedStreamBootstrap } from "@/sync/stream-sync"
import { deleteStreamSlots } from "@/stores/slot-store"
import { streamCapabilities } from "@threahq/types"
import type {
  Stream,
  StreamMember,
  StreamType,
  StreamBootstrap,
  WorkspaceBootstrap,
  NotificationLevel,
  CompanionMode,
  ToolPrivacyPolicy,
} from "@threahq/types"
import type { CreateStreamInput, UpdateStreamInput } from "@/api"
import { workspaceKeys } from "./use-workspaces"
import { useOptionalSyncEngine, useSyncEngine } from "@/sync/sync-engine"
import { mergeStreamByRevision, persistStreamByRevision } from "@/lib/title-merge"
import type { CacheReadableStreamBootstrap, StreamBootstrapSelect } from "@/sync/bootstrap-contract"

interface StreamBootstrapObserver<T> {
  data: T | undefined
  error: Error | null
  status: QueryStatus
  isLoading: boolean
  loadState: QueryLoadState
}

export const streamKeys = {
  all: ["streams"] as const,
  lists: () => [...streamKeys.all, "list"] as const,
  list: (workspaceId: string, filters?: { type?: StreamType }) =>
    [...streamKeys.lists(), workspaceId, filters] as const,
  details: () => [...streamKeys.all, "detail"] as const,
  detail: (workspaceId: string, streamId: string) => [...streamKeys.details(), workspaceId, streamId] as const,
  bootstrap: (workspaceId: string, streamId: string) =>
    [...streamKeys.all, "bootstrap", workspaceId, streamId] as const,
  events: (workspaceId: string, streamId: string) => [...streamKeys.all, "events", workspaceId, streamId] as const,
  brief: (workspaceId: string, streamId: string) => [...streamKeys.all, "brief", workspaceId, streamId] as const,
  archived: (workspaceId: string) => [...streamKeys.all, workspaceId, "archived"] as const,
}

/** The viewer's archived streams, which the workspace cache does not hold; fetched only while `enabled`. */
export function useArchivedStreams(workspaceId: string, { enabled }: { enabled: boolean }) {
  const streamService = useStreamService()
  return useQuery({
    queryKey: streamKeys.archived(workspaceId),
    queryFn: () => streamService.list(workspaceId, { status: ["archived"] }),
    enabled,
    staleTime: 30_000,
  })
}

export function useStreams(workspaceId: string, filters?: { type?: StreamType }) {
  const streamService = useStreamService()

  return useQuery({
    queryKey: streamKeys.list(workspaceId, filters),
    queryFn: async () => {
      const streams = await streamService.list(workspaceId, filters)

      return Promise.all(streams.map(persistStreamByRevision))
    },
    enabled: !!workspaceId,
  })
}

export function useStream(workspaceId: string, streamId: string) {
  const streamService = useStreamService()

  return useQuery({
    queryKey: streamKeys.detail(workspaceId, streamId),
    queryFn: async () => {
      const stream = await streamService.get(workspaceId, streamId)

      return persistStreamByRevision(stream)
    },
    enabled: !!workspaceId && !!streamId,
  })
}

/**
 * Returns only the fields readers use: the cache entry is rewritten on every
 * message, and handing back the whole query result would subscribe each reader
 * to all of it. `select` narrows `data` further.
 */
export function useStreamBootstrap(
  workspaceId: string,
  streamId: string,
  options?: { enabled?: boolean }
): StreamBootstrapObserver<CacheReadableStreamBootstrap>
export function useStreamBootstrap<T>(
  workspaceId: string,
  streamId: string,
  options: { enabled?: boolean; select: StreamBootstrapSelect<T> }
): StreamBootstrapObserver<T>
export function useStreamBootstrap<T>(
  workspaceId: string,
  streamId: string,
  options?: { enabled?: boolean; select?: StreamBootstrapSelect<T> }
): StreamBootstrapObserver<T> {
  const socket = useSocket()
  const streamService = useStreamService()
  const queryClient = useQueryClient()
  const syncEngine = useOptionalSyncEngine()

  // Check if this query has already errored - don't re-enable if so
  // This prevents continuous refetching when a stream doesn't exist
  const existingQueryState = queryClient.getQueryState(streamKeys.bootstrap(workspaceId, streamId))
  const hasTerminalError = existingQueryState?.status === "error" && isTerminalBootstrapError(existingQueryState.error)

  const query = useQuery<CachedStreamBootstrap, Error, T>({
    queryKey: streamKeys.bootstrap(workspaceId, streamId),
    select: options?.select,
    queryFn: async () => {
      debugBootstrap("Stream bootstrap queryFn start", { workspaceId, streamId, hasSocket: !!socket })
      if (!socket) {
        debugBootstrap("Stream bootstrap missing socket", { workspaceId, streamId })
        throw new Error("Socket not available for stream subscription")
      }
      await joinRoomBestEffort(socket, `ws:${workspaceId}:stream:${streamId}`, "StreamBootstrap")

      // A first connect applies this window with the workspace sweep; fetching
      // here too would paint it a second time on its own.
      const swept = await (syncEngine?.claimStreamBootstrap(streamId) ?? null)
      if (swept) return swept

      const fetchStartedAt = Date.now()
      const bootstrap = await streamService.bootstrap(workspaceId, streamId)
      debugBootstrap("Stream bootstrap fetch success", {
        workspaceId,
        streamId,
        eventCount: bootstrap.events.length,
      })

      // Write events and stream metadata to IndexedDB.
      // The sync module handles optimistic event cleanup. `fetchStartedAt`
      // guards the standalone frontier: a read-state row touched while this
      // request was in flight (socket echo / local mutation) is preserved
      // over the stale snapshot.
      await applyStreamBootstrap(workspaceId, streamId, bootstrap, { fetchStartedAt, queryClient })

      return toCachedStreamBootstrap(
        bootstrap,
        queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId)),
        { incrementWindowVersionOnReplace: bootstrap.syncMode === "replace" }
      )
    },
    // Terminal 403/404 disables the query to prevent loops; recoverable errors
    // self-heal via STREAM_BOOTSTRAP_QUERY_OPTIONS.retry.
    enabled: (options?.enabled ?? true) && !!workspaceId && !!streamId && !!socket && !hasTerminalError,
    ...STREAM_BOOTSTRAP_QUERY_OPTIONS,
  })

  const loadState = getQueryLoadState(query.status, query.fetchStatus)

  debugBootstrap("Stream bootstrap observer state", {
    workspaceId,
    streamId,
    enabled: (options?.enabled ?? true) && !!workspaceId && !!streamId && !!socket && !hasTerminalError,
    hasTerminalError,
    loadState,
    status: query.status,
    fetchStatus: query.fetchStatus,
    isPending: query.isPending,
    isLoading: query.isLoading,
    isError: query.isError,
  })

  return { data: query.data, error: query.error, status: query.status, isLoading: query.isLoading, loadState }
}

export function useCreateStream(workspaceId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()
  const syncEngine = useSyncEngine()

  return useActionMutation({
    mutationFn: (data: CreateStreamInput) => streamService.create(workspaceId, data),
    showResult: async (newStream) => {
      const { ownMembers } = streamCapabilities(newStream)
      const membership: StreamMember = {
        streamId: newStream.id,
        memberId: newStream.createdBy,
        notificationLevel: null,
        joinedAt: newStream.createdAt,
      }

      // Register the new stream with the sync engine immediately so the
      // creator gets stream-level realtime before the workspace socket echo
      // or next bootstrap catches up.
      if (ownMembers) void syncEngine.subscribeStream(newStream.id)

      // Update workspace bootstrap cache so sidebar shows the new stream immediately
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        if (old.streams.some((s) => s.id === newStream.id)) return old

        return {
          ...old,
          streams: [...old.streams, { ...newStream, lastMessagePreview: null }],
          streamMemberships: ownMembers ? [...old.streamMemberships, membership] : old.streamMemberships,
        }
      })

      queryClient.invalidateQueries({ queryKey: streamKeys.lists() })

      const writes: Promise<unknown>[] = [persistStreamByRevision(newStream)]
      if (ownMembers) {
        writes.push(
          db.streamMemberships.put({
            id: `${workspaceId}:${newStream.id}`,
            workspaceId,
            streamId: newStream.id,
            memberId: newStream.createdBy,
            notificationLevel: null,
            joinedAt: newStream.createdAt,
            _cachedAt: Date.now(),
          })
        )
      }
      await Promise.all(writes)
    },
  })
}

export function useUpdateStream(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (data: UpdateStreamInput) => streamService.update(workspaceId, streamId, data),
    showResult: async (updatedStream) => {
      queryClient.setQueryData<Stream>(streamKeys.detail(workspaceId, streamId), (old) =>
        old ? mergeStreamByRevision(old, updatedStream) : updatedStream
      )

      // Update stream-specific bootstrap cache (preserving events, members, etc.)
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { stream?: Stream }
        return {
          ...bootstrap,
          stream: bootstrap.stream ? mergeStreamByRevision(bootstrap.stream, updatedStream) : updatedStream,
        }
      })

      // Update workspace bootstrap cache (sidebar uses this)
      queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { streams?: Stream[] }
        if (!bootstrap.streams) return old
        return {
          ...bootstrap,
          streams: bootstrap.streams.map((s) => (s.id === streamId ? mergeStreamByRevision(s, updatedStream) : s)),
        }
      })

      // Invalidate lists as fallback
      queryClient.invalidateQueries({ queryKey: streamKeys.lists() })

      await persistStreamByRevision(updatedStream)
    },
  })
}

export function useUpdateCompanionMode(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (input: { companionMode: CompanionMode; companionPersonaId?: string | null }) =>
      streamService.updateCompanionMode(workspaceId, streamId, input),
    showResult: async (updatedStream) => {
      queryClient.setQueryData<Stream>(streamKeys.detail(workspaceId, streamId), (old) =>
        old ? mergeStreamByRevision(old, updatedStream) : updatedStream
      )

      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { stream?: Stream }
        return {
          ...bootstrap,
          stream: bootstrap.stream ? mergeStreamByRevision(bootstrap.stream, updatedStream) : updatedStream,
        }
      })

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        return {
          ...old,
          streams: old.streams.map((s) =>
            s.id === streamId
              ? { ...mergeStreamByRevision(s, updatedStream), lastMessagePreview: s.lastMessagePreview }
              : s
          ),
        }
      })

      await persistStreamByRevision(updatedStream)
    },
  })
}

/**
 * Set or clear a scratchpad's tool-privacy policy. The value lives on the
 * stream bootstrap envelope (`allowedToolCategories`), not on the `Stream` row,
 * so the success path patches only that cache — there is nothing to update in
 * the workspace sidebar or IDB stream rows.
 */
export function useUpdateToolPolicy(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (allowedCategories: ToolPrivacyPolicy) =>
      streamService.updateToolPolicy(workspaceId, streamId, allowedCategories),
    showResult: (allowedToolCategories) => {
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        return { ...old, allowedToolCategories }
      })
    },
  })
}

export function useArchiveStream(workspaceId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (streamId: string) => streamService.archive(workspaceId, streamId),
    showResult: (_, streamId) => {
      queryClient.removeQueries({ queryKey: streamKeys.detail(workspaceId, streamId) })
      queryClient.removeQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })

      // Remove from workspace bootstrap cache (sidebar)
      queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { streams?: Stream[] }
        if (!bootstrap.streams) return old
        return {
          ...bootstrap,
          streams: bootstrap.streams.filter((s) => s.id !== streamId),
        }
      })

      // Invalidate lists as fallback
      queryClient.invalidateQueries({ queryKey: streamKeys.lists() })

      db.streams.delete([workspaceId, streamId])
      // Evict the archived stream's slots; a later reopen rehydrates them from
      // the bootstrap (Amendment A4).
      void deleteStreamSlots(db, workspaceId, streamId)
    },
  })
}

// Backwards compatibility alias
export const useDeleteStream = useArchiveStream

export function useUnarchiveStream(workspaceId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ streamId, archivedAt }: { streamId: string; archivedAt: string }) => {
      const bootstrapArchivedAt = queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId))
        ?.stream.archivedAt
      return streamService
        .unarchive(workspaceId, streamId)
        .then(() => ({ bootstrapArchivedAt, cachedArchivedAt: archivedAt }))
    },
    showResult: async (observed, { streamId }) => {
      const key = streamKeys.bootstrap(workspaceId, streamId)
      queryClient.setQueryData<StreamBootstrap>(key, (old) =>
        old && old.stream.archivedAt === observed.bootstrapArchivedAt
          ? { ...old, stream: { ...old.stream, archivedAt: null } }
          : old
      )
      await db.transaction("rw", db.streams, async () => {
        const current = await db.streams.get([workspaceId, streamId])
        // An archive delivered while the request was in flight owns the newer local state.
        if (current && current.archivedAt === observed.cachedArchivedAt) {
          await db.streams.update([workspaceId, streamId], { archivedAt: null })
        }
      })
      queryClient.invalidateQueries({ queryKey: streamKeys.lists() })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
    },
  })
}

export function useSetNotificationLevel(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (notificationLevel: NotificationLevel | null) =>
      streamService.setNotificationLevel(workspaceId, streamId, notificationLevel),
    showResult: (membership) => {
      queryClient.setQueryData<StreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId), (old) => {
        if (!old) return old
        return { ...old, membership }
      })

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        return {
          ...old,
          streamMemberships: old.streamMemberships.map((sm) =>
            sm.streamId === streamId ? { ...sm, notificationLevel: membership.notificationLevel } : sm
          ),
        }
      })
    },
  })
}

export function useAddStreamMember(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (memberId: string) => streamService.addMember(workspaceId, streamId, memberId),
    showResult: (membership) => {
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { members?: StreamMember[] }
        if (!bootstrap.members) return old
        const exists = bootstrap.members.some((m) => m.memberId === membership.memberId)
        if (exists) return old
        return { ...bootstrap, members: [...bootstrap.members, membership] }
      })
    },
  })
}

/** Lands the viewer's new membership; the sidebar and write checks read memberships from IDB, so the row lands there. */
export function useLandJoinedMembership(workspaceId: string) {
  const queryClient = useQueryClient()
  const syncEngine = useOptionalSyncEngine()

  return useCallback(
    async (membership: StreamMember) => {
      void syncEngine?.subscribeStream(membership.streamId)
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old || old.streamMemberships.some((m) => m.streamId === membership.streamId)) return old
        return { ...old, streamMemberships: [...old.streamMemberships, membership] }
      })
      await db.streamMemberships.put({
        ...membership,
        id: `${workspaceId}:${membership.streamId}`,
        workspaceId,
        _cachedAt: Date.now(),
      })
    },
    [queryClient, syncEngine, workspaceId]
  )
}

/** Joins a public stream as the viewer. */
export function useJoinStream(workspaceId: string) {
  const streamService = useStreamService()
  const landJoinedMembership = useLandJoinedMembership(workspaceId)

  return useActionMutation({
    mutationFn: (streamId: string) => streamService.join(workspaceId, streamId),
    showResult: landJoinedMembership,
  })
}

export function useRemoveStreamMember(workspaceId: string, streamId: string) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (memberId: string) => streamService.removeMember(workspaceId, streamId, memberId),
    showResult: (_, memberId) => {
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        const bootstrap = old as { members?: StreamMember[] }
        if (!bootstrap.members) return old
        return { ...bootstrap, members: bootstrap.members.filter((m) => m.memberId !== memberId) }
      })
    },
  })
}
