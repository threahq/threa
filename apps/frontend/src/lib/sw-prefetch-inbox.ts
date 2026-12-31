import { AuthorTypes, type LastMessagePreview, type StreamEvent } from "@threahq/types"
import type { CachedEvent, CachedStream, ThreaDatabase } from "@/db/database"
import { putEventsBounded } from "@/db/event-writes"
import { transactionWithPendingReactions, withPendingReactions, type PendingReactions } from "@/sync/pending-reactions"
import {
  PREFETCH_INBOX_MAX_AGE_MS,
  deletePrefetches,
  discardPrefetches,
  prefetchInboxLockName,
  queuedPrefetches,
  type InboxEntry,
  type PrefetchPayload,
} from "@/db/prefetch-inbox"
import { getPerfCapture } from "@/lib/perf/capture"
import { SW_MSG_PREFETCH_INBOX } from "@/lib/sw-messages"
import { writeSlotCarrier } from "@/stores/slot-store"

function findLatestMessageEvent(events: StreamEvent[]): StreamEvent | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const { eventType, payload } = events[i]
    if (eventType === "message_created" && !(payload as { deletedAt?: string }).deletedAt) return events[i]
  }
  return null
}

function buildPreviewFromEvent(event: StreamEvent): LastMessagePreview {
  const payload = (event.payload ?? {}) as { contentMarkdown?: string }
  return {
    authorId: event.actorId ?? "",
    authorType: event.actorType ?? AuthorTypes.USER,
    content: payload.contentMarkdown ?? "",
    createdAt: event.createdAt,
  }
}

export async function applyPrefetch(database: ThreaDatabase, payload: PrefetchPayload): Promise<void> {
  const { workspaceId, streamId, fetchedAt: cachedAt } = payload
  const { sequenceToNum } = await import("@/db/database")
  const toCached = (events: StreamEvent[], pending: PendingReactions): CachedEvent[] =>
    events.map((e) =>
      withPendingReactions({ ...e, workspaceId, _sequenceNum: sequenceToNum(e.sequence), _cachedAt: cachedAt }, pending)
    )

  if (payload.kind === "eventsAround") {
    const { around } = payload
    await transactionWithPendingReactions(database, workspaceId, [database.events, database.slots], async (pending) => {
      await putEventsBounded(database.events, toCached(around.events, pending))
      await writeSlotCarrier({ database, workspaceId, streamId, carrier: around, mode: "merge", cachedAt })
    })
    return
  }

  const { bootstrap } = payload
  const { events } = bootstrap
  const latestMessageEvent = findLatestMessageEvent(events)
  const derivedPreview = latestMessageEvent ? buildPreviewFromEvent(latestMessageEvent) : null

  await transactionWithPendingReactions(
    database,
    workspaceId,
    [database.events, database.streams, database.slots],
    async (pending) => {
      await putEventsBounded(database.events, toCached(events, pending))

      await writeSlotCarrier(
        bootstrap.syncMode === "append"
          ? { database, workspaceId, streamId, carrier: bootstrap, mode: "merge", cachedAt }
          : { database, workspaceId, streamId, carrier: bootstrap, mode: "replace", windowEvents: events, cachedAt }
      )

      if (!bootstrap.stream) return

      const patch: { _cachedAt: number; lastMessagePreview?: LastMessagePreview } = { _cachedAt: cachedAt }
      if (derivedPreview) patch.lastMessagePreview = derivedPreview

      const updated = await database.streams.update([workspaceId, bootstrap.stream.id], patch)
      if (updated === 0) {
        await database.streams.put({ ...bootstrap.stream, ...patch, workspaceId } as CachedStream)
      }
    }
  )
}

const OPEN_INBOX_WAIT_MS = 300

async function applyPrefetches(database: ThreaDatabase, entries: readonly InboxEntry[], now: () => number) {
  for (const { payload } of entries) {
    if (payload.kind !== "streamBootstrap" && payload.kind !== "eventsAround") {
      console.error("Dropping a service-worker prefetch of unknown kind", payload)
    } else if (payload.fetchedAt >= now() - PREFETCH_INBOX_MAX_AGE_MS) {
      await applyPrefetch(database, payload)
    }
  }
}

async function withDrainLock(dbName: string, drain: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return drain()
  await navigator.locks.request(prefetchInboxLockName(dbName), drain)
}

export function drainPrefetchInbox(database: ThreaDatabase, now: () => number = Date.now): Promise<void> {
  return withDrainLock(database.name, async () => {
    const entries = await queuedPrefetches(database.name)
    await applyPrefetches(database, entries, now)
    await deletePrefetches(entries.map((entry) => entry.key))
  })
}

export function drainPrefetchesOnOpen(database: ThreaDatabase): void {
  database.on(
    "ready",
    (vip) =>
      new Promise<void>((admit) => {
        const startedAt = performance.now()
        let waiting = true
        const timer = setTimeout(() => {
          waiting = false
          admit()
        }, OPEN_INBOX_WAIT_MS)
        withDrainLock(database.name, async () => {
          const entries = await queuedPrefetches(database.name)
          clearTimeout(timer)
          if (waiting) await applyPrefetches(vip as ThreaDatabase, entries, Date.now)
          else getPerfCapture().mark("prefetch.inboxLate", performance.now() - startedAt)
          admit()
          await deletePrefetches(entries.map((entry) => entry.key))
        }).catch(async (error: unknown) => {
          admit()
          console.error("Could not apply the service worker's prefetches; discarding them", error)
          await discardPrefetches(database.name).catch((discardError: unknown) =>
            console.error("Could not discard the service worker's prefetches", discardError)
          )
        })
      }),
    true
  )
}

export function watchPrefetchInbox(database: ThreaDatabase): () => void {
  let draining = Promise.resolve()
  const drain = () => {
    draining = draining
      .then(() => database.open())
      .then(() => drainPrefetchInbox(database))
      .catch((error: unknown) =>
        console.error("Could not apply the service worker's prefetches; retrying later", error)
      )
  }
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown; dbName?: unknown } | null
    if (data?.type === SW_MSG_PREFETCH_INBOX && data.dbName === database.name) drain()
  }
  const onVisibility = () => {
    if (document.visibilityState === "visible") drain()
  }
  const worker = navigator.serviceWorker
  worker?.addEventListener("message", onMessage)
  document.addEventListener("visibilitychange", onVisibility)
  return () => {
    worker?.removeEventListener("message", onMessage)
    document.removeEventListener("visibilitychange", onVisibility)
  }
}
