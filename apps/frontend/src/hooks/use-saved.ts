import { useCallback, useMemo, useSyncExternalStore } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useSavedService } from "@/contexts"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { useBatchedValue } from "@/stores/apply-window"
import { getWorkspaceTableSnapshot, subscribeWorkspaceTable } from "@/stores/workspace-table-registry"
import { db, getActiveDb, type CachedSavedMessage, type AccountWriteContext } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import type {
  SavedMessageView,
  SavedMessageListResponse,
  SavedStatus,
  SaveMessageInput,
  UpdateSavedMessageInput,
} from "@threahq/types"

export const savedKeys = {
  all: ["saved"] as const,
  list: (workspaceId: string, status: SavedStatus) => ["saved", workspaceId, status] as const,
  byMessageId: (workspaceId: string, messageId: string) => ["saved", workspaceId, "by-message", messageId] as const,
}

function toCached(view: SavedMessageView): CachedSavedMessage {
  return {
    id: view.id,
    workspaceId: view.workspaceId,
    userId: view.userId,
    messageId: view.messageId,
    streamId: view.streamId,
    conversationId: view.conversationId,
    status: view.status,
    title: view.title,
    note: view.note,
    remindAt: view.remindAt,
    reminderSentAt: view.reminderSentAt,
    savedAt: view.savedAt,
    statusChangedAt: view.statusChangedAt,
    message: view.message,
    unavailableReason: view.unavailableReason,
    _savedAtMs: Date.parse(view.savedAt),
    _statusChangedAtMs: Date.parse(view.statusChangedAt),
    // 0 sentinel for "no reminder fired" so the index has a canonical
    // value instead of null/undefined (Dexie skips undefined in ranges).
    _reminderFiredAtMs: view.reminderSentAt ? Date.parse(view.reminderSentAt) : 0,
    _cachedAt: Date.now(),
  }
}

function fromCached(row: CachedSavedMessage): SavedMessageView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    messageId: row.messageId,
    streamId: row.streamId,
    // Rows cached before the conversation-origin field predate it; treat missing
    // as null. Not indexed, so no Dexie schema-version bump (as title/note).
    conversationId: row.conversationId ?? null,
    status: row.status as SavedStatus,
    // Rows cached before the saved-items upgrade predate these fields; treat
    // missing as null instead of bumping the Dexie schema version.
    title: row.title ?? null,
    note: row.note ?? null,
    remindAt: row.remindAt,
    reminderSentAt: row.reminderSentAt,
    savedAt: row.savedAt,
    statusChangedAt: row.statusChangedAt,
    // IDB stores contentJson as unknown to avoid re-serialising; the server
    // is the authority, so the double cast is safe in practice.
    message: row.message as unknown as SavedMessageView["message"],
    unavailableReason: row.unavailableReason,
  }
}

/**
 * Write-through sync: after any list fetch or socket event, mirror the
 * authoritative rows into IDB so the next render — online or offline — reads
 * from the live Dexie query instead of the TanStack cache.
 */
export async function persistSavedRows(_workspaceId: string, rows: SavedMessageView[]): Promise<void> {
  if (rows.length === 0) return
  await db.savedMessages.bulkPut(rows.map(toCached))
}

export async function removeSavedRow(savedId: string): Promise<void> {
  await db.savedMessages.delete(savedId)
}

/**
 * Reconcile the cached set for a (workspace, status) page with the server's
 * authoritative page: rows that are in IDB for this (workspace, status) but
 * missing from the response — and weren't written locally after the fetch
 * started — are deleted. Mirrors the stream-sync pattern (workspace-sync.ts)
 * so entries that were removed while we were offline (or that drifted between
 * staging deploys) don't linger in the Saved view forever.
 *
 * `fetchStartedAt` is the Date.now() taken immediately before the network
 * call. Rows with `_cachedAt >= fetchStartedAt` are assumed to be from
 * concurrent socket writes and left intact.
 *
 * `hasMore` signals the server has more pages beyond this response. When
 * true we skip deletion entirely — otherwise we'd wipe locally-cached
 * page 2+ rows that were never in the server's response window.
 */
export async function replaceSavedPage(
  workspaceId: string,
  status: SavedStatus,
  rows: SavedMessageView[],
  fetchStartedAt: number,
  hasMore: boolean,
  account: AccountWriteContext = { generation: getAccountGeneration(), database: getActiveDb() }
): Promise<void> {
  if (getAccountGeneration() !== account.generation) return
  const { database } = account
  const indexKey = status === "saved" ? "[workspaceId+status+_savedAtMs]" : "[workspaceId+status+_statusChangedAtMs]"

  const toDelete: string[] = hasMore
    ? []
    : await (async () => {
        const existing = await database.savedMessages
          .where(indexKey)
          .between([workspaceId, status, -Infinity], [workspaceId, status, Infinity], true, true)
          .toArray()
        const serverIds = new Set(rows.map((row) => row.id))
        return existing.filter((row) => !serverIds.has(row.id) && row._cachedAt < fetchStartedAt).map((row) => row.id)
      })()

  if (getAccountGeneration() !== account.generation) return
  await database.transaction("rw", database.savedMessages, async () => {
    if (getAccountGeneration() !== account.generation) return
    if (toDelete.length > 0) await database.savedMessages.bulkDelete(toDelete)
    if (rows.length > 0) await database.savedMessages.bulkPut(rows.map(toCached))
  })
}

/**
 * Live saved list backed by IDB, with server sync via TanStack Query. The
 * Dexie query is the render source so the Saved view works offline; the
 * server fetch runs in the background and rehydrates IDB when data arrives.
 *
 * Saved tab sorts by savedAt DESC; Done and Archived tabs sort by
 * statusChangedAt DESC.
 */
export function useSavedList(workspaceId: string, status: SavedStatus) {
  const savedService = useSavedService()
  // Optional: the Saved view normally mounts inside the workspace SyncEngine
  // provider, but the hook must stay safe (and keep its healing) without one.
  const syncEngine = useOptionalSyncEngine()

  const serverQuery = useQuery({
    queryKey: savedKeys.list(workspaceId, status),
    queryFn: async () => {
      // Capture before the await so concurrent socket writes land after
      // fetchStartedAt and survive reconciliation.
      const fetchStartedAt = Date.now()
      const account = { generation: getAccountGeneration(), database: getActiveDb() }
      const res = await savedService.list(workspaceId, { status, limit: 50 })
      // `hasMore` gates reconciliation-delete: only prune when the server
      // response is the complete set for this tab (nextCursor === null).
      await replaceSavedPage(workspaceId, status, res.saved, fetchStartedAt, res.nextCursor !== null, account)
      return res
    },
    // INV-53: when a SyncEngine is mounted, a socket reconnect runs
    // `refreshAfterConnectivityResume()` → workspace catch-up (workspace-
    // layout's isOnline effect), replaying the user-scoped saved entries
    // through the gate-registered workspace-sync handlers, so the engine path
    // skips the blanket `refetchOnReconnect`. Mounts without an engine keep it
    // for the pure browser online/offline case. `refetchOnMount: true` plus
    // `staleTime: Infinity` makes the invalidation land on the next render.
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: !syncEngine,
    enabled: !!workspaceId,
  })

  const rows = useLiveQuery(async () => {
    if (!workspaceId) return [] as CachedSavedMessage[]
    const indexKey = status === "saved" ? "[workspaceId+status+_savedAtMs]" : "[workspaceId+status+_statusChangedAtMs]"
    return db.savedMessages
      .where(indexKey)
      .between([workspaceId, status, -Infinity], [workspaceId, status, Infinity], true, true)
      .reverse()
      .toArray()
  }, [workspaceId, status])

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

const savedViews = new WeakMap<CachedSavedMessage, SavedMessageView>()
const savedByMessageId = new WeakMap<readonly CachedSavedMessage[], Map<string, SavedMessageView>>()

/**
 * The workspace's saved rows indexed by message, built once per registry
 * snapshot. Views are kept per cached row, so an unchanged row hands back the
 * same object across snapshots and its readers skip the re-render. The first
 * row per message wins, in primary-key order — what the old per-message index
 * read's `.first()` returned.
 */
function savedForMessageIn(rows: readonly CachedSavedMessage[], messageId: string): SavedMessageView | null {
  let index = savedByMessageId.get(rows)
  if (!index) {
    index = new Map()
    for (const row of rows) {
      if (!row.messageId || index.has(row.messageId)) continue
      let view = savedViews.get(row)
      if (!view) {
        view = fromCached(row)
        savedViews.set(row, view)
      }
      index.set(row.messageId, view)
    }
    savedByMessageId.set(rows, index)
  }
  return index.get(messageId) ?? null
}

/**
 * Cache-only observer for "is this message saved?" — hover buttons and context
 * menus read it without fetching. Every reader shares the workspace's one
 * saved-rows registry entry: a timeline mounts this per row, and a per-row
 * Dexie query each woke on every IDB commit in the app.
 */
export function useSavedForMessage(workspaceId: string, messageId: string | null): SavedMessageView | null {
  const enabled = Boolean(workspaceId && messageId)
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? subscribeWorkspaceTable(workspaceId, "savedMessages", listener) : () => {}),
    [workspaceId, enabled]
  )
  const getSnapshot = useCallback(() => {
    if (!workspaceId || !messageId) return null
    const rows = getWorkspaceTableSnapshot(workspaceId, "savedMessages")
    return rows ? savedForMessageIn(rows, messageId) : null
  }, [workspaceId, messageId])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useSaveMessage(workspaceId: string) {
  const savedService = useSavedService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (input: SaveMessageInput) => savedService.create(workspaceId, input),
    showResult: (saved) => {
      void persistSavedRows(workspaceId, [saved])
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "done") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "archived") })
    },
  })
}

export function useUpdateSaved(workspaceId: string) {
  const savedService = useSavedService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ savedId, input }: { savedId: string; input: UpdateSavedMessageInput }) =>
      savedService.update(workspaceId, savedId, input),
    showResult: (saved) => {
      void persistSavedRows(workspaceId, [saved])
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "done") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "archived") })
    },
  })
}

export function useDeleteSaved(workspaceId: string) {
  const savedService = useSavedService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (savedId: string) => savedService.delete(workspaceId, savedId),
    showResult: (_res, savedId) => {
      void removeSavedRow(savedId)
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "saved") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "done") })
      queryClient.invalidateQueries({ queryKey: savedKeys.list(workspaceId, "archived") })
    },
  })
}

export type { SavedMessageListResponse }

/**
 * Live count of saved items with a fired-but-unacknowledged reminder. Used by
 * the sidebar badge — having saved things isn't itself noisy, but a fired
 * reminder is the signal worth surfacing. Range-query on the
 * `[workspaceId+status+_reminderFiredAtMs]` compound index, between 1 and
 * +Infinity, so Dexie counts the fired rows without materialising objects.
 */
export function useLiveSavedCount(workspaceId: string): number {
  const count = useLiveQuery(async () => {
    if (!workspaceId) return 0
    return db.savedMessages
      .where("[workspaceId+status+_reminderFiredAtMs]")
      .between([workspaceId, "saved", 1], [workspaceId, "saved", Infinity], true, true)
      .count()
  }, [workspaceId])
  // Hold steady during a catch-up replay so the badge settles once with the rest
  // of the sidebar instead of ticking per replayed reminder (apply-window gate).
  return useBatchedValue(count ?? 0, workspaceId)
}
