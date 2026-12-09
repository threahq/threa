import { useMemo } from "react"
import { useQuery, useQueryClient, type FetchStatus, type QueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useLiveQuery } from "dexie-react-hooks"
import { useSocket, useWorkspaceService } from "@/contexts"
import { useAccountScope, useOptionalUser, useUser } from "@/auth"
import { debugBootstrap } from "@/lib/bootstrap-debug"
import { deviceTimezone } from "@/lib/dates"
import { getQueryLoadState, isTerminalBootstrapError } from "@/lib/query-load-state"
import { db, getActiveDb } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { joinRoomBestEffort } from "@/lib/socket-room"
import { applyWorkspaceBootstrap, applyWorkspaceIdentity } from "@/sync/workspace-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { syncLogCursorKey } from "@/sync/sync-log-cursor"
import { useWorkspaceUsers, upsertWorkspaceUserInCache } from "@/stores/workspace-store"
import type { WorkspaceBootstrap, User } from "@threahq/types"
import type { WorkspaceListResult } from "@/api/workspaces"
import type { CacheReadableWorkspaceBootstrap, WorkspaceBootstrapSelect } from "@/sync/bootstrap-contract"
import { useCacheOnlyQuery } from "./use-cache-only-query"

interface WorkspaceBootstrapObserver<T> {
  data: T | undefined
  fetchStatus: FetchStatus
}

export const workspaceKeys = {
  all: ["workspaces"] as const,
  lists: () => [...workspaceKeys.all, "list"] as const,
  list: () => [...workspaceKeys.lists()] as const,
  details: () => [...workspaceKeys.all, "detail"] as const,
  detail: (id: string) => [...workspaceKeys.details(), id] as const,
  bootstrap: (id: string) => [...workspaceKeys.all, "bootstrap", id] as const,
}

export function useWorkspaces() {
  const workspaceService = useWorkspaceService()

  const query = useQuery({
    queryKey: workspaceKeys.list(),
    queryFn: async () => {
      const result = await workspaceService.list()

      const now = Date.now()
      await db.workspaces.bulkPut(result.workspaces.map((w) => ({ ...w, _cachedAt: now })))

      return result
    },
  })

  const cachedWorkspaces = useLiveQuery(() => db.workspaces.toArray(), [])

  return {
    ...query,
    workspaces: query.data?.workspaces,
    cachedWorkspaces,
    pendingInvitations: query.data?.pendingInvitations ?? [],
    canCreateWorkspace: query.data?.canCreateWorkspace ?? false,
  }
}

export function useAcceptInvitation() {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (invitationId: string) => workspaceService.acceptInvitation(invitationId),
    resultShownBy: "the caller navigates into the workspace; onSuccess invalidates the workspace list",
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: workspaceKeys.list() })
    },
  })
}

export function useWorkspaceBootstrap(workspaceId: string): WorkspaceBootstrapObserver<CacheReadableWorkspaceBootstrap>
export function useWorkspaceBootstrap<T>(
  workspaceId: string,
  select: WorkspaceBootstrapSelect<T>
): WorkspaceBootstrapObserver<T>
export function useWorkspaceBootstrap<T>(
  workspaceId: string,
  select?: WorkspaceBootstrapSelect<T>
): WorkspaceBootstrapObserver<T> {
  const socket = useSocket()
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()
  const { activeWorkosUserId } = useAccountScope()
  const syncEngine = useOptionalSyncEngine()

  const existingQueryState = queryClient.getQueryState(workspaceKeys.bootstrap(workspaceId))
  const hasTerminalError = existingQueryState?.status === "error" && isTerminalBootstrapError(existingQueryState.error)
  const query = useQuery<WorkspaceBootstrap, Error, T>({
    queryKey: workspaceKeys.bootstrap(workspaceId),
    queryFn: async ({ signal }) => {
      const account = { database: getActiveDb(), generation: getAccountGeneration() }
      debugBootstrap("Workspace bootstrap queryFn start", { workspaceId, hasSocket: !!socket })
      if (!socket) {
        debugBootstrap("Workspace bootstrap missing socket", { workspaceId })
        throw new Error("Socket not available for workspace subscription")
      }
      await joinRoomBestEffort(socket, `ws:${workspaceId}`, "WorkspaceBootstrap")
      signal.throwIfAborted()
      if (getAccountGeneration() !== account.generation) throw new DOMException("Account changed", "AbortError")

      const swept = await (syncEngine?.claimWorkspaceBootstrap() ?? null)
      if (swept) return swept
      signal.throwIfAborted()

      const [cachedWorkspace, cursor] = await Promise.all([
        account.database.workspaces.get(workspaceId),
        account.database.syncCursors.get(syncLogCursorKey(workspaceId)),
      ])
      signal.throwIfAborted()
      if (getAccountGeneration() !== account.generation) throw new DOMException("Account changed", "AbortError")

      const fetchStartedAt = Date.now()
      const bootstrap = await workspaceService.bootstrap(workspaceId, {
        fresh: cachedWorkspace !== undefined || cursor !== undefined,
        accountId: activeWorkosUserId,
      })
      signal.throwIfAborted()
      debugBootstrap("Workspace bootstrap fetch success", {
        workspaceId,
        streamCount: bootstrap.streams.length,
        userCount: bootstrap.users.length,
      })
      return (await applyWorkspaceBootstrap(workspaceId, bootstrap, fetchStartedAt, account)).bootstrap
    },
    enabled: !!workspaceId && !!socket && !hasTerminalError,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    select,
  })

  const loadState = getQueryLoadState(query.status, query.fetchStatus)

  debugBootstrap("Workspace bootstrap observer state", {
    workspaceId,
    enabled: !!workspaceId && !!socket && !hasTerminalError,
    hasTerminalError,
    loadState,
    status: query.status,
    fetchStatus: query.fetchStatus,
    isPending: query.isPending,
    isLoading: query.isLoading,
    isError: query.isError,
  })

  return { data: query.data, fetchStatus: query.fetchStatus }
}

export function useCachedWorkspaceBootstrap(workspaceId: string): CacheReadableWorkspaceBootstrap | null
export function useCachedWorkspaceBootstrap<T>(workspaceId: string, select: WorkspaceBootstrapSelect<T>): T | null
export function useCachedWorkspaceBootstrap<T>(workspaceId: string, select?: WorkspaceBootstrapSelect<T>): T | null {
  const data = useCacheOnlyQuery(
    workspaceKeys.bootstrap(workspaceId),
    (bootstrap: WorkspaceBootstrap | null): T | null => {
      if (!bootstrap) return null
      return select ? select(bootstrap) : (bootstrap as T)
    }
  )
  return data ?? null
}

export function readCachedWorkspaceBootstrap(
  queryClient: QueryClient,
  workspaceId: string
): CacheReadableWorkspaceBootstrap | undefined
export function readCachedWorkspaceBootstrap<T>(
  queryClient: QueryClient,
  workspaceId: string,
  select: WorkspaceBootstrapSelect<T>
): T | undefined
export function readCachedWorkspaceBootstrap<T>(
  queryClient: QueryClient,
  workspaceId: string,
  select?: WorkspaceBootstrapSelect<T>
): T | undefined {
  const bootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))
  if (!bootstrap || !select) return bootstrap as T | undefined
  return select(bootstrap)
}

const selectViewerPermissions = (bootstrap: CacheReadableWorkspaceBootstrap) => bootstrap.viewerPermissions

export function useViewerPermissions(workspaceId: string) {
  return useCachedWorkspaceBootstrap(workspaceId, selectViewerPermissions) ?? undefined
}

export function useRegions() {
  const workspaceService = useWorkspaceService()

  return useQuery({
    queryKey: ["regions"] as const,
    queryFn: () => workspaceService.listRegions(),
    staleTime: 5 * 60 * 1000,
  })
}

export function useCreateWorkspace() {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (data: { name: string; slug: string; region?: string }) =>
      workspaceService.create({ ...data, timezone: deviceTimezone() }),
    showResult: (newWorkspace) => {
      queryClient.setQueryData<WorkspaceListResult>(workspaceKeys.list(), (old) => ({
        workspaces: old ? [...old.workspaces, newWorkspace] : [newWorkspace],
        pendingInvitations: old?.pendingInvitations ?? [],
        canCreateWorkspace: old?.canCreateWorkspace ?? true,
      }))

      db.workspaces.put({ ...newWorkspace, _cachedAt: Date.now() })
    },
  })
}

export function useRenameWorkspace(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (name: string) => workspaceService.rename(workspaceId, name),
    showResult: (workspace) => applyWorkspaceIdentity(queryClient, workspaceId, { name: workspace.name }),
  })
}

export function useUploadWorkspaceIcon(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (file: File) => workspaceService.uploadIcon(workspaceId, file),
    showResult: (workspace) => applyWorkspaceIdentity(queryClient, workspaceId, { iconKey: workspace.iconKey }),
  })
}

export function useRemoveWorkspaceIcon(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: () => workspaceService.removeIcon(workspaceId),
    showResult: (workspace) => applyWorkspaceIdentity(queryClient, workspaceId, { iconKey: workspace.iconKey }),
  })
}

function updateUserInBootstrap(queryClient: ReturnType<typeof useQueryClient>, workspaceId: string, updatedUser: User) {
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old) return old
    const users = old.users
    return {
      ...old,
      users: users.map((u) => (u.id === updatedUser.id ? updatedUser : u)),
    }
  })

  const cachedUser = { ...updatedUser, _cachedAt: Date.now() }
  db.workspaceUsers.put(cachedUser)
  upsertWorkspaceUserInCache(workspaceId, cachedUser)
}

export function useUpdateProfile(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (data: {
      name?: string
      description?: string | null
      pronouns?: string | null
      phone?: string | null
      githubUsername?: string | null
    }) => workspaceService.updateProfile(workspaceId, data),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function useSetStatus(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (data: {
      emoji: string | null
      text: string | null
      expiresAt: string | null
      pausesNotifications: boolean
    }) => workspaceService.setStatus(workspaceId, data),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function useClearStatus(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: () => workspaceService.clearStatus(workspaceId),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function usePauseNotifications(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (until: string | null) => workspaceService.pauseNotifications(workspaceId, until),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function useResumeNotifications(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: () => workspaceService.resumeNotifications(workspaceId),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function useUploadAvatar(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (file: File) => workspaceService.uploadAvatar(workspaceId, file),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}

export function useWorkspaceUserId(workspaceId: string): string | null {
  const user = useUser()
  const users = useWorkspaceUsers(workspaceId)
  return useMemo(() => users.find((u) => u.workosUserId === user?.id)?.id ?? null, [users, user?.id])
}

export function useCurrentWorkspaceUser(workspaceId: string): User | null {
  const user = useOptionalUser()
  const users = useWorkspaceUsers(workspaceId)
  return useMemo(() => (users.find((u) => u.workosUserId === user?.id) as User | undefined) ?? null, [users, user?.id])
}

export function useRemoveAvatar(workspaceId: string) {
  const workspaceService = useWorkspaceService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: () => workspaceService.removeAvatar(workspaceId),
    showResult: (user) => updateUserInBootstrap(queryClient, workspaceId, user),
  })
}
