import { useCallback, useRef } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import { useWorkspaceService, useStreamService } from "@/contexts"
import { readCachedWorkspaceBootstrap, workspaceKeys } from "./use-workspaces"
import { streamKeys } from "./use-streams"
import { getWorkspaceUnreadState, useWorkspaceUnreadState } from "@/stores/workspace-store"
import { db, type CachedUnreadState } from "@/db"
import { applyInboxHeld, applyStreamReadOrdinal, deriveActivityCounts } from "@/sync/unread-counters"
import { commitCounterMutation } from "@/sync/catch-up-batch"
import { workspaceHydrationFallback } from "@/sync/bootstrap-contract"
import {
  applyReadStateSnapshotsIdb,
  mergeReadStateIntoBootstrapCache,
  publishReadAllFrontiersToCache,
  putReadAllFrontiersIdb,
  putReadStateIdb,
  putReadStateIdbIfUntouchedSince,
  readStateTouchedSince,
  resolveReadAllFrontiers,
  type ReadStateSnapshot,
  type ResolvedReadAllFrontier,
} from "@/sync/read-state"
import { postClearNotifications } from "@/lib/sw-messages"
import type { Activity, StreamReadFrontierSnapshot, WorkspaceBootstrap } from "@threahq/types"

export type { ReadStateSnapshot }

const EMPTY_READ_SET: ReadonlySet<string> = new Set()

function withoutOverlay(
  map: Record<string, string[]> | undefined,
  streamId: string
): Record<string, string[]> | undefined {
  if (!map || !(streamId in map)) return map
  const next = { ...map }
  delete next[streamId]
  return next
}

function localCounterPatch(
  state: Pick<WorkspaceBootstrap, "unreadActivities" | "unreadCounts" | "readMessageIds">,
  streamId: string,
  partial: boolean | undefined
) {
  const rows = (state.unreadActivities ?? []).filter((a) => a.streamId !== streamId)
  return {
    unreadActivities: rows,
    ...deriveActivityCounts(rows),
    ...(partial
      ? {}
      : {
          unreadCounts: { ...state.unreadCounts, [streamId]: 0 },
          readMessageIds: withoutOverlay(state.readMessageIds, streamId),
        }),
  }
}

export function useReadMessageIds(workspaceId: string, streamId: string): ReadonlySet<string> {
  const pickIds = useCallback((state: CachedUnreadState) => state.readMessageIds?.[streamId], [streamId])
  const ids = useWorkspaceUnreadState(workspaceId, pickIds)
  const key = ids && ids.length ? ids.join(" ") : ""
  const stable = useRef<{ key: string; set: ReadonlySet<string> }>({ key: "", set: EMPTY_READ_SET })
  if (stable.current.key !== key) {
    stable.current = { key, set: key === "" ? EMPTY_READ_SET : new Set(ids) }
  }
  return stable.current.set
}

export function applyReadStateSnapshots(
  workspaceId: string,
  snapshots: ReadStateSnapshot[],
  startedAt?: number
): Promise<void> {
  return applyReadStateSnapshotsIdb(workspaceId, snapshots, startedAt)
}

function markAllReadActivityFilter(rows: Activity[], _effectiveStreamIds: string[], touched: Set<string>): Activity[] {
  return rows.filter((a) => a.streamId !== null && touched.has(a.streamId))
}

function clearInboxActivityFilter(rows: Activity[], effectiveStreamIds: string[]): Activity[] {
  const scope = new Set(effectiveStreamIds)
  return rows.filter((a) => a.streamId === null || !scope.has(a.streamId))
}

async function applyReadAdvance(
  queryClient: QueryClient,
  workspaceId: string,
  streamIds: string[],
  frontiers: StreamReadFrontierSnapshot[] | undefined,
  startedAt: number,
  filterActivities: (rows: Activity[], effectiveStreamIds: string[], touched: Set<string>) => Activity[]
): Promise<void> {
  const touched = new Set<string>()
  for (const streamId of streamIds) {
    if (await readStateTouchedSince(workspaceId, streamId, startedAt)) touched.add(streamId)
  }
  const effectiveStreamIds = streamIds.filter((streamId) => !touched.has(streamId))

  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old) return old
    const newUnread = { ...old.unreadCounts }
    const newReadMessageIds = { ...old.readMessageIds }
    for (const streamId of effectiveStreamIds) {
      newUnread[streamId] = 0
      delete newReadMessageIds[streamId]
    }
    const rows = filterActivities(old.unreadActivities ?? [], effectiveStreamIds, touched)
    return {
      ...old,
      unreadCounts: newUnread,
      readMessageIds: newReadMessageIds,
      unreadActivities: rows,
      ...deriveActivityCounts(rows),
    }
  })

  const responseFrontiers = frontiers ?? []
  let resolved: ResolvedReadAllFrontier[] = []
  await db.transaction("rw", [db.unreadState, db.streamReadState], async () => {
    const txTouched = new Set<string>()
    for (const streamId of streamIds) {
      if (await readStateTouchedSince(workspaceId, streamId, startedAt)) txTouched.add(streamId)
    }
    const txEffective = streamIds.filter((streamId) => !txTouched.has(streamId))
    const state = await db.unreadState.get(workspaceId)
    if (state) {
      const now = Date.now()
      const newUnread = { ...state.unreadCounts }
      const newReadMessageIds = { ...state.readMessageIds }
      const counterTouchedAt = { ...state.counterTouchedAt }
      for (const streamId of txEffective) {
        newUnread[streamId] = 0
        delete newReadMessageIds[streamId]
        counterTouchedAt[streamId] = now
      }
      const rows = filterActivities(state.unreadActivities ?? [], txEffective, txTouched)
      await db.unreadState.put({
        ...state,
        unreadCounts: newUnread,
        readMessageIds: newReadMessageIds,
        unreadActivities: rows,
        ...deriveActivityCounts(rows),
        counterTouchedAt,
        _cachedAt: now,
      })
    }
    if (responseFrontiers.length > 0) {
      const effectiveFrontiers = responseFrontiers.filter((snapshot) => !txTouched.has(snapshot.streamId))
      resolved = await resolveReadAllFrontiers(queryClient, workspaceId, effectiveFrontiers)
      await putReadAllFrontiersIdb(workspaceId, resolved)
    }
  })

  publishReadAllFrontiersToCache(queryClient, workspaceId, resolved)
}

const pickInboxState = (state: CachedUnreadState) => ({
  unreadCounts: state.unreadCounts,
  mutedStreamIds: state.mutedStreamIds,
  inboxHeldStreamIds: state.inboxHeldStreamIds,
})

const isStreamInInbox = (state: CachedUnreadState, streamId: string): boolean =>
  !state.mutedStreamIds?.includes(streamId) &&
  ((state.unreadCounts[streamId] ?? 0) > 0 || !!state.inboxHeldStreamIds?.includes(streamId))

export function useStreamUnreadState(workspaceId: string, streamId: string) {
  const pick = useCallback(
    (state: CachedUnreadState) => ({
      unreadCount: state.unreadCounts[streamId] ?? 0,
      activityCount: state.activityCounts?.[streamId] ?? 0,
      inInbox: isStreamInInbox(state, streamId),
    }),
    [streamId]
  )
  return useWorkspaceUnreadState(workspaceId, pick) ?? { unreadCount: 0, activityCount: 0, inInbox: false }
}

export function useStreamInInbox(workspaceId: string, streamId: string): boolean {
  const pick = useCallback((state: CachedUnreadState) => isStreamInInbox(state, streamId), [streamId])
  return useWorkspaceUnreadState(workspaceId, pick) ?? false
}

export function useUnreadCounts(workspaceId: string) {
  const actions = useUnreadActions(workspaceId)

  const unreadState = useWorkspaceUnreadState(workspaceId, pickInboxState)
  const unreadCounts = unreadState?.unreadCounts ?? {}
  const unreadCountsRef = useRef(unreadCounts)
  unreadCountsRef.current = unreadCounts

  const getUnreadCount = useCallback((streamId: string): number => unreadCountsRef.current[streamId] ?? 0, [])

  const getTotalUnreadCount = useCallback(
    (): number => Object.values(unreadCountsRef.current).reduce((sum, count) => sum + count, 0),
    []
  )

  const mutedStreamIdsRef = useRef<ReadonlySet<string>>(EMPTY_READ_SET)
  mutedStreamIdsRef.current = unreadState?.mutedStreamIds ? new Set(unreadState.mutedStreamIds) : EMPTY_READ_SET

  const inboxHeldStreamIdsRef = useRef<ReadonlySet<string>>(EMPTY_READ_SET)
  inboxHeldStreamIdsRef.current = unreadState?.inboxHeldStreamIds
    ? new Set(unreadState.inboxHeldStreamIds)
    : EMPTY_READ_SET

  const isInboxHeld = useCallback((streamId: string): boolean => inboxHeldStreamIdsRef.current.has(streamId), [])

  const isInInbox = useCallback(
    (streamId: string): boolean =>
      !mutedStreamIdsRef.current.has(streamId) &&
      ((unreadCountsRef.current[streamId] ?? 0) > 0 || inboxHeldStreamIdsRef.current.has(streamId)),
    []
  )

  return { ...actions, unreadCounts, getUnreadCount, getTotalUnreadCount, isInInbox, isInboxHeld }
}

export function useUnreadActions(workspaceId: string) {
  const queryClient = useQueryClient()
  const streamService = useStreamService()
  const workspaceService = useWorkspaceService()

  const markAsReadMutation = useActionMutation({
    mutationFn: async ({ streamId, lastEventId }: { streamId: string; lastEventId: string; partial?: boolean }) => {
      const startedAt = Date.now()
      const response = await streamService.markAsRead(workspaceId, streamId, lastEventId)
      return { ...response, startedAt }
    },
    showResult: async (
      { membership, readState, lastReadOrdinal, readMessageIds, inboxHeld, startedAt },
      { streamId, lastEventId, partial }
    ) => {
      if (readState === null) return
      if (await readStateTouchedSince(workspaceId, streamId, startedAt)) return
      const current = readCachedWorkspaceBootstrap(
        queryClient,
        workspaceId,
        workspaceHydrationFallback(["activityCounts"])
      )
      const hadActivity = (current?.activityCounts[streamId] ?? 0) > 0
      const hasMembership = membership !== null

      const reconcileFromOrdinal = typeof lastReadOrdinal === "number"
      if (reconcileFromOrdinal) {
        commitCounterMutation(queryClient, workspaceId, (state) =>
          applyStreamReadOrdinal(state, streamId, lastReadOrdinal, readMessageIds ?? undefined, inboxHeld ?? undefined)
        )
      }
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        return {
          ...old,
          ...(reconcileFromOrdinal ? {} : localCounterPatch(old, streamId, partial)),
          streamMemberships: hasMembership
            ? old.streamMemberships.map((existingMembership) =>
                existingMembership.streamId === streamId ? { ...existingMembership, ...membership } : existingMembership
              )
            : old.streamMemberships,
        }
      })

      const cached = readState ? undefined : await db.events.get([workspaceId, lastEventId])
      const readEvent = cached && (cached._status === "pending" || cached._status === "failed") ? undefined : cached
      if (!readState && !readEvent) {
        console.warn("Read frontier not advanced — read pointer has no confirmed event", { streamId, lastEventId })
      }
      const storedSequence = (await db.streamReadState.get(`${workspaceId}:${streamId}`))?.lastReadSequence
      const advanceSequence = readState ? readState.lastReadSequence : (readEvent?.sequence ?? null)
      const movesBackward =
        advanceSequence != null && storedSequence != null && BigInt(advanceSequence) < BigInt(storedSequence)
      const frontier = movesBackward
        ? null
        : readState ||
          (readEvent
            ? {
                lastReadEventId: lastEventId,
                lastReadSequence: readEvent.sequence,
                lastReadAt: new Date().toISOString(),
              }
            : null)
      if (frontier && !(await readStateTouchedSince(workspaceId, streamId, startedAt))) {
        mergeReadStateIntoBootstrapCache(queryClient, workspaceId, streamId, frontier)
        queryClient.setQueryData(
          streamKeys.bootstrap(workspaceId, streamId),
          (old: import("@threahq/types").StreamBootstrap | undefined) => {
            if (!old) return old
            return { ...old, readState: frontier }
          }
        )
      }

      await db.transaction("rw", [db.unreadState, db.streamMemberships, db.streamReadState], async () => {
        if (await readStateTouchedSince(workspaceId, streamId, startedAt)) return
        const now = Date.now()
        const state = reconcileFromOrdinal ? undefined : await db.unreadState.get(workspaceId)
        if (state) {
          await db.unreadState.put({
            ...state,
            ...localCounterPatch(state, streamId, partial),
            counterTouchedAt: { ...state.counterTouchedAt, [streamId]: now },
            _cachedAt: now,
          })
        }

        const membershipId = `${workspaceId}:${streamId}`
        if (hasMembership) {
          const existingMembership = await db.streamMemberships.get(membershipId)
          if (existingMembership) {
            await db.streamMemberships.put({
              ...existingMembership,
              ...membership,
              id: membershipId,
              workspaceId,
              _cachedAt: now,
            })
          } else {
            await db.streamMemberships.put({
              ...membership,
              id: membershipId,
              workspaceId,
              _cachedAt: now,
            })
          }
        }

        if (frontier) {
          await putReadStateIdb(workspaceId, streamId, frontier, now)
        }
      })

      if (hadActivity) {
        queryClient.invalidateQueries({ queryKey: ["activity", workspaceId] })
      }
    },
  })

  const markUnreadMutation = useActionMutation({
    mutationFn: async ({ streamId, messageId }: { streamId: string; messageId: string }) => {
      const startedAt = Date.now()
      const result = await streamService.markUnread(workspaceId, streamId, messageId)
      return { ...result, startedAt }
    },
    showResult: async ({ readState, startedAt }, { streamId }) => {
      if (!readState || !(await putReadStateIdbIfUntouchedSince(workspaceId, streamId, readState, startedAt))) return
      mergeReadStateIntoBootstrapCache(queryClient, workspaceId, streamId, readState)
      queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
        if (!old || typeof old !== "object") return old
        return { ...old, readState }
      })
    },
  })

  const markAllAsReadMutation = useActionMutation({
    mutationFn: async () => {
      const startedAt = Date.now()
      const { updatedStreamIds, frontiers } = await workspaceService.markAllAsRead(workspaceId)
      return { updatedStreamIds, frontiers, startedAt }
    },
    showResult: async ({ updatedStreamIds, frontiers, startedAt }) => {
      await applyReadAdvance(
        queryClient,
        workspaceId,
        updatedStreamIds,
        frontiers,
        startedAt,
        markAllReadActivityFilter
      )
    },
  })

  const clearInboxMutation = useActionMutation({
    mutationFn: async ({ streamIds }: { streamIds: string[] }) => {
      const startedAt = Date.now()
      const response = await workspaceService.clearInbox(workspaceId, streamIds)
      return { ...response, startedAt }
    },
    onMutate: ({ streamIds }: { streamIds: string[] }) => {
      const held = getWorkspaceUnreadState(workspaceId)?.inboxHeldStreamIds ?? []
      const previouslyHeldStreamIds = streamIds.filter((streamId) => held.includes(streamId))
      commitCounterMutation(queryClient, workspaceId, (state) => applyInboxHeld(state, streamIds, false))
      return { previouslyHeldStreamIds }
    },
    showResult: async ({ frontiers, startedAt }) => {
      await applyReadAdvance(
        queryClient,
        workspaceId,
        frontiers.map((f) => f.streamId),
        frontiers,
        startedAt,
        clearInboxActivityFilter
      )
    },
    onError: (_error, _variables, context) => {
      if (context?.previouslyHeldStreamIds.length) {
        commitCounterMutation(queryClient, workspaceId, (state) =>
          applyInboxHeld(state, context.previouslyHeldStreamIds, true)
        )
      }
      toast.error("Couldn't settle")
    },
  })

  const markAsRead = useCallback(
    (streamId: string, lastEventId: string, opts?: { partial?: boolean }) => {
      if (lastEventId.startsWith("temp_")) return Promise.resolve({ applied: false })
      const commit = markAsReadMutation.mutateAsync({ streamId, lastEventId, partial: opts?.partial })
      postClearNotifications(workspaceId, streamId)
      return commit.then((response) => ({ applied: response.readState !== null }))
    },
    [markAsReadMutation, workspaceId]
  )

  const markAllAsRead = useCallback(() => {
    markAllAsReadMutation.mutate()
  }, [markAllAsReadMutation])

  const markUnread = useCallback(
    async (streamId: string, messageId: string) => {
      const { readState } = await markUnreadMutation.mutateAsync({ streamId, messageId })
      const reconciled = await db.streamReadState.get(`${workspaceId}:${streamId}`)
      return reconciled ? reconciled.lastReadEventId : readState?.lastReadEventId
    },
    [markUnreadMutation, workspaceId]
  )

  const { mutate: mutateClearInbox } = clearInboxMutation
  const clearInbox = useCallback(
    (streamIds: string[]) => {
      if (streamIds.length === 0) return
      mutateClearInbox({ streamIds })
    },
    [mutateClearInbox]
  )

  return {
    markAsRead,
    markUnread,
    markAllAsRead,
    clearInbox,
    isMarkingAsRead: markAsReadMutation.isPending,
    isMarkingAllAsRead: markAllAsReadMutation.isPending,
    isClearingInbox: clearInboxMutation.isPending,
  }
}
