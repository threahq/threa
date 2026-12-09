import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useActivityService } from "@/contexts"
import { workspaceKeys } from "./use-workspaces"
import { db } from "@/db"
import { deriveActivityCounts } from "@/sync/unread-counters"
import type { Activity, WorkspaceBootstrap } from "@threahq/types"

export const activityKeys = {
  all: ["activity"] as const,
  list: (workspaceId: string) => ["activity", workspaceId] as const,
  listFiltered: (workspaceId: string, filters: { unreadOnly: boolean; mineOnly: boolean; othersOnly: boolean }) =>
    ["activity", workspaceId, filters] as const,
}

export const ACTIVITY_FEED_PAGE_LIMIT = 50

export function useActivityFeed(
  workspaceId: string,
  opts?: { unreadOnly?: boolean; mineOnly?: boolean; othersOnly?: boolean }
) {
  const activityService = useActivityService()
  const unreadOnly = opts?.unreadOnly ?? false
  const mineOnly = opts?.mineOnly ?? false
  const othersOnly = opts?.othersOnly ?? false

  return useQuery({
    queryKey: activityKeys.listFiltered(workspaceId, { unreadOnly, mineOnly, othersOnly }),
    queryFn: () =>
      activityService.list(workspaceId, { limit: ACTIVITY_FEED_PAGE_LIMIT, unreadOnly, mineOnly, othersOnly }),
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    enabled: !!workspaceId,
  })
}

export function useMarkActivityRead(workspaceId: string) {
  const activityService = useActivityService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (activityId: string) => activityService.markAsRead(workspaceId, activityId),
    onMutate: async (activityId: string) => {
      await queryClient.cancelQueries({ queryKey: activityKeys.list(workspaceId) })

      queryClient.setQueriesData<Activity[]>({ queryKey: activityKeys.list(workspaceId) }, (old) => {
        if (!old) return old
        return old.map((a) => (a.id === activityId ? { ...a, readAt: new Date().toISOString() } : a))
      })

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        const rows = (old.unreadActivities ?? []).filter((a) => a.id !== activityId)
        return { ...old, unreadActivities: rows, ...deriveActivityCounts(rows) }
      })

      const previousUnreadState = await db.unreadState.get(workspaceId)
      if (previousUnreadState) {
        const held = previousUnreadState.unreadActivities ?? []
        const removed = held.find((a) => a.id === activityId)
        const rows = held.filter((a) => a.id !== activityId)
        await db.unreadState.put({
          ...previousUnreadState,
          unreadActivities: rows,
          ...deriveActivityCounts(rows),
          counterTouchedAt: removed?.streamId
            ? { ...previousUnreadState.counterTouchedAt, [removed.streamId]: Date.now() }
            : previousUnreadState.counterTouchedAt,
          _cachedAt: Date.now(),
        })
      }

      return { previousUnreadState }
    },
    onError: (_error, _activityId, context) => {
      queryClient.invalidateQueries({ queryKey: activityKeys.list(workspaceId) })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })

      if (context?.previousUnreadState) {
        void db.unreadState.put(context.previousUnreadState)
      }
    },
  })
}

export function useMarkAllActivityRead(workspaceId: string) {
  const activityService = useActivityService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: () => activityService.markAllAsRead(workspaceId),
    showResult: () => {
      queryClient.invalidateQueries({ queryKey: activityKeys.list(workspaceId) })

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        return { ...old, unreadActivities: [], ...deriveActivityCounts([]) }
      })

      void db.transaction("rw", [db.unreadState], async () => {
        const state = await db.unreadState.get(workspaceId)
        if (!state) return
        const now = Date.now()
        const counterTouchedAt = { ...state.counterTouchedAt }
        for (const a of state.unreadActivities ?? []) {
          if (a.streamId) counterTouchedAt[a.streamId] = now
        }
        await db.unreadState.put({
          ...state,
          unreadActivities: [],
          ...deriveActivityCounts([]),
          counterTouchedAt,
          _cachedAt: now,
        })
      })
    },
  })
}
