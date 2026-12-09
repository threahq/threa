import { useMemo } from "react"
import { toast } from "sonner"
import { useLiveQuery } from "dexie-react-hooks"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { useScheduledService } from "@/contexts"
import { useSyncEngine, useOptionalSyncEngine } from "@/sync/sync-engine"
import { useUser } from "@/auth"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import { useBatchedValue } from "@/stores/apply-window"
import { db, getActiveDb, type ThreaDatabase, type CachedScheduledMessage, type AccountWriteContext } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { enqueueOperation } from "@/sync/operation-queue"
import { isPermanentApiError } from "@/api"
import type {
  ScheduledMessageView,
  ScheduledMessageStatus,
  ScheduleMessageInput,
  UpdateScheduledMessageInput,
  JSONContent,
} from "@threahq/types"

export const scheduledKeys = {
  all: ["scheduled"] as const,
  list: (workspaceId: string, status: ScheduledMessageStatus, streamId?: string) =>
    streamId
      ? (["scheduled", workspaceId, status, "stream", streamId] as const)
      : (["scheduled", workspaceId, status] as const),
}

const LOCAL_ID_PREFIX = "sched_local_"

function generateLocalScheduledId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `${LOCAL_ID_PREFIX}${timestamp}${random}`
}

function generateClientMessageId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `cli_sched_${timestamp}${random}`
}

export function isLocalScheduledId(id: string): boolean {
  return id.startsWith(LOCAL_ID_PREFIX)
}

function toCached(view: ScheduledMessageView, opts?: { localOnly?: boolean }): CachedScheduledMessage {
  return {
    id: view.id,
    workspaceId: view.workspaceId,
    userId: view.userId,
    streamId: view.streamId,
    parentMessageId: view.parentMessageId,
    contentJson: view.contentJson,
    contentMarkdown: view.contentMarkdown,
    attachmentIds: view.attachmentIds,
    metadata: view.metadata,
    scheduledFor: view.scheduledFor,
    status: view.status,
    sentMessageId: view.sentMessageId,
    lastError: view.lastError,
    editActiveUntil: view.editActiveUntil,
    clientMessageId: view.clientMessageId,
    version: view.version,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    statusChangedAt: view.statusChangedAt,
    _localOnly: opts?.localOnly ? true : undefined,
    _scheduledForMs: Date.parse(view.scheduledFor),
    _statusChangedAtMs: Date.parse(view.statusChangedAt),
    _cachedAt: Date.now(),
  }
}

function fromCached(row: CachedScheduledMessage): ScheduledMessageView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    streamId: row.streamId,
    parentMessageId: row.parentMessageId,
    contentJson: row.contentJson as JSONContent,
    contentMarkdown: row.contentMarkdown,
    attachmentIds: row.attachmentIds,
    metadata: row.metadata,
    scheduledFor: row.scheduledFor,
    status: row.status as ScheduledMessageStatus,
    sentMessageId: row.sentMessageId,
    lastError: row.lastError,
    editActiveUntil: row.editActiveUntil,
    clientMessageId: row.clientMessageId,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    statusChangedAt: row.statusChangedAt,
  }
}

export async function persistScheduledRows(
  rows: ScheduledMessageView[],
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  if (rows.length === 0) return
  await database.scheduledMessages.bulkPut(rows.map((row) => toCached(row)))
}

export async function removeScheduledRow(id: string, database: ThreaDatabase = getActiveDb()): Promise<void> {
  await database.scheduledMessages.delete(id)
}

export async function replaceLocalScheduledRow(
  placeholderId: string,
  authoritative: ScheduledMessageView,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await database.transaction("rw", database.scheduledMessages, async () => {
    await database.scheduledMessages.delete(placeholderId)
    await database.scheduledMessages.put(toCached(authoritative))
  })
}

export async function replaceScheduledPage(
  workspaceId: string,
  status: ScheduledMessageStatus,
  rows: ScheduledMessageView[],
  fetchStartedAt: number,
  hasMore: boolean,
  streamId?: string,
  account: AccountWriteContext = { generation: getAccountGeneration(), database: getActiveDb() }
): Promise<void> {
  if (getAccountGeneration() !== account.generation) return
  const { database } = account
  const pendingIndexKey = streamId
    ? "[workspaceId+streamId+status+_scheduledForMs]"
    : "[workspaceId+status+_scheduledForMs]"
  const indexKey = status === "pending" ? pendingIndexKey : "[workspaceId+status+_statusChangedAtMs]"

  const toDelete: string[] = hasMore
    ? []
    : await (async () => {
        const collection = streamId
          ? database.scheduledMessages
              .where(indexKey)
              .between(
                [workspaceId, streamId, status, -Infinity],
                [workspaceId, streamId, status, Infinity],
                true,
                true
              )
          : database.scheduledMessages
              .where(indexKey)
              .between([workspaceId, status, -Infinity], [workspaceId, status, Infinity], true, true)
        const existing = await collection.toArray()
        const serverIds = new Set(rows.map((row) => row.id))
        return existing
          .filter((row) => !serverIds.has(row.id) && row._cachedAt < fetchStartedAt && !row._localOnly)
          .map((row) => row.id)
      })()

  if (getAccountGeneration() !== account.generation) return
  await database.transaction("rw", database.scheduledMessages, async () => {
    if (getAccountGeneration() !== account.generation) return
    if (toDelete.length > 0) await database.scheduledMessages.bulkDelete(toDelete)
    if (rows.length > 0) await database.scheduledMessages.bulkPut(rows.map((row) => toCached(row)))
  })
}

export function useScheduledList(workspaceId: string, status: ScheduledMessageStatus, streamId?: string) {
  const scheduledService = useScheduledService()
  const syncEngine = useOptionalSyncEngine()

  const serverQuery = useQuery({
    queryKey: scheduledKeys.list(workspaceId, status, streamId),
    queryFn: async () => {
      const fetchStartedAt = Date.now()
      const account = { generation: getAccountGeneration(), database: getActiveDb() }
      const res = await scheduledService.list(workspaceId, { status, streamId, limit: 50 })
      await replaceScheduledPage(
        workspaceId,
        status,
        res.scheduled,
        fetchStartedAt,
        res.nextCursor !== null,
        streamId,
        account
      )
      return res
    },
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: !syncEngine,
    enabled: !!workspaceId,
  })

  const rows = useLiveQuery(async () => {
    if (!workspaceId) return [] as CachedScheduledMessage[]
    if (status === "pending") {
      if (streamId) {
        return db.scheduledMessages
          .where("[workspaceId+streamId+status+_scheduledForMs]")
          .between([workspaceId, streamId, status, -Infinity], [workspaceId, streamId, status, Infinity], true, true)
          .toArray()
      }
      return db.scheduledMessages
        .where("[workspaceId+status+_scheduledForMs]")
        .between([workspaceId, status, -Infinity], [workspaceId, status, Infinity], true, true)
        .toArray()
    }
    return db.scheduledMessages
      .where("[workspaceId+status+_statusChangedAtMs]")
      .between([workspaceId, status, -Infinity], [workspaceId, status, Infinity], true, true)
      .reverse()
      .toArray()
  }, [workspaceId, status, streamId])

  const items = useMemo(() => (rows ?? []).map(fromCached), [rows])

  return {
    items,
    isLoading: serverQuery.isLoading && (rows?.length ?? 0) === 0,
    isFetching: serverQuery.isFetching,
    error: serverQuery.error,
    nextCursor: serverQuery.data?.nextCursor ?? null,
    refetch: serverQuery.refetch,
  }
}

export function useLiveScheduledCount(workspaceId: string): number {
  const count = useLiveQuery(async () => {
    if (!workspaceId) return 0
    return db.scheduledMessages
      .where("[workspaceId+status+_scheduledForMs]")
      .between([workspaceId, "pending", -Infinity], [workspaceId, "pending", Infinity], true, true)
      .count()
  }, [workspaceId])
  return useBatchedValue(count ?? 0, workspaceId)
}

export function useScheduleMessage(workspaceId: string) {
  const queryClient = useQueryClient()
  const user = useUser()
  const workspaceUsers = useWorkspaceUsers(workspaceId)
  const syncEngine = useSyncEngine()

  return useActionMutation({
    mutationFn: async (input: ScheduleMessageInput) => {
      const currentUserId = workspaceUsers.find((u) => u.workosUserId === user?.id)?.id
      if (!currentUserId) {
        throw new Error("Cannot schedule message: user identity not resolved yet")
      }
      const placeholderId = generateLocalScheduledId()
      const clientMessageId = input.clientMessageId ?? generateClientMessageId()
      const nowIso = new Date().toISOString()

      const optimistic: ScheduledMessageView = {
        id: placeholderId,
        workspaceId,
        userId: currentUserId,
        streamId: input.streamId,
        parentMessageId: input.parentMessageId ?? null,
        contentJson: input.contentJson,
        contentMarkdown: serializeToMarkdown(input.contentJson),
        attachmentIds: input.attachmentIds ?? [],
        metadata: input.metadata ?? null,
        scheduledFor: input.scheduledFor,
        status: "pending",
        sentMessageId: null,
        lastError: null,
        editActiveUntil: null,
        clientMessageId,
        version: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        statusChangedAt: nowIso,
      }

      await db.scheduledMessages.put(toCached(optimistic, { localOnly: true }))
      await enqueueOperation(workspaceId, "schedule_message", {
        placeholderId,
        clientMessageId,
        input: { ...input, clientMessageId },
      })
      syncEngine.kickOperationQueue()

      queryClient.invalidateQueries({ queryKey: scheduledKeys.all })

      return optimistic
    },
    resultShownBy: "mutationFn writes the optimistic row to IndexedDB before queueing the send",
  })
}

export function useUpdateScheduled(workspaceId: string) {
  const scheduledService = useScheduledService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateScheduledMessageInput }) =>
      scheduledService.update(workspaceId, id, input),
    showResult: (scheduled) => {
      void persistScheduledRows([scheduled])
      queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
    },
  })
}

export function useCancelScheduled(workspaceId: string) {
  const scheduledService = useScheduledService()
  const queryClient = useQueryClient()
  const syncEngine = useSyncEngine()

  return useActionMutation({
    mutationFn: async (id: string) => {
      try {
        await scheduledService.delete(workspaceId, id)
      } catch (err) {
        if (!isLocalScheduledId(id) && !isPermanentApiError(err)) {
          await enqueueOperation(workspaceId, "cancel_scheduled_message", { id })
          syncEngine.kickOperationQueue()
        }
      }
    },
    onMutate: async (id) => {
      const cached = await db.scheduledMessages.get(id)
      await removeScheduledRow(id)
      return { cached }
    },
    onError: (_err, _id, context) => {
      if (context?.cached) {
        void db.scheduledMessages.put(context.cached)
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
    },
  })
}

export function useLockScheduledForEdit(workspaceId: string) {
  const scheduledService = useScheduledService()
  return useActionMutation({
    mutationFn: (id: string) => scheduledService.lockForEdit(workspaceId, id),
    showResult: (res) => {
      void persistScheduledRows([res.scheduled])
    },
  })
}

export function useReleaseScheduledEditLock(workspaceId: string) {
  const scheduledService = useScheduledService()
  return useActionMutation({
    mutationFn: (id: string) => scheduledService.releaseEditLock(workspaceId, id),
    resultShownBy: "nothing to show: releasing the edit lock changes no visible state",
  })
}

export function useSendScheduledNow(workspaceId: string) {
  const scheduledService = useScheduledService()
  const queryClient = useQueryClient()
  const syncEngine = useSyncEngine()

  return useActionMutation({
    mutationFn: async (id: string) => {
      try {
        return await scheduledService.sendNow(workspaceId, id)
      } catch (err) {
        if (!isLocalScheduledId(id)) {
          if (isPermanentApiError(err)) {
            await removeScheduledRow(id)
          } else {
            await enqueueOperation(workspaceId, "send_scheduled_now", { id })
            syncEngine.kickOperationQueue()
          }
        }
        throw err
      }
    },
    showResult: (scheduled) => {
      if (scheduled) {
        void persistScheduledRows([scheduled])
        queryClient.invalidateQueries({ queryKey: scheduledKeys.all })
      }
    },
    onError: (err: Error) => toast.error(err.message || "Could not send"),
  })
}
