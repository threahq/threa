import { db, getActiveDb, sequenceToNum, type CachedEvent, type ThreaDatabase, type AccountWriteContext } from "@/db"
import { mergeStreamByRevision, persistStreamByRevision, withStreamRevisions } from "@/lib/title-merge"
import { getAccountGeneration, isNoOpRewrite, putEventsBounded } from "@/db/event-writes"
import {
  StreamTypes,
  THREAD_ANCHORABLE_EVENT_TYPES,
  type StreamEvent,
  type Stream,
  type StreamBootstrap,
  type StreamPreviewHistory,
  type StreamReadFrontier,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
  type ThreadSummary,
  type WorkspaceBootstrap,
  type BotRuntimePresenceSummary,
  type JSONContent,
  type SlotMap,
  type SharedMessageSlot,
  type DocMovedEventPayload,
} from "@threahq/types"
import { getPerfCapture } from "@/lib/perf/capture"
import { writeSlotCarrier } from "@/stores/slot-store"
import { patchConversationMessage } from "@/stores/conversation-messages-store"
import { seedDecryption } from "@/lib/crypto/decrypt-cache"
import type { AttachmentRef } from "@/lib/crypto/attachment-crypto"
import type { SyncEventSource } from "./socket-event-gate"
import { commandsApi } from "@/api"
import type { ReactionAnswer } from "@/api/messages"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import { delegationKeys } from "@/hooks/use-stream-delegations"
import { subagentKeys } from "@/hooks/use-subagent-run"
import { commandKeys } from "@/hooks/use-stream-commands"
import { agentOutcomeKeys } from "@/hooks/use-agent-outcomes"
import { refreshUnsharedReferencesIf } from "@/hooks/use-unshared-references"
import type { QueryClient } from "@tanstack/react-query"
import type { Table } from "dexie"
import { commitCounterMutation, type LiveCommitBatch } from "./catch-up-batch"
import { effectiveFreshness } from "./bootstrap-diff"
import {
  readPendingReactions,
  transactionWithPendingReactions,
  withPendingReactions,
  withReactor,
} from "./pending-reactions"
import { mergeReadStateIntoBootstrapCache, putReadStateIdb, toStreamReadFrontier } from "./read-state"
import {
  applyMovedSourceOrdinal,
  dropMessageActivities,
  dropReactionActivity,
  rehomeActivities,
} from "./unread-counters"
import { upsertActiveCall, updateCallParticipants } from "@/stores/active-calls-store"
import { agentActivityStreamContext, reconcileAgentActivityFromStreamEvents } from "@/stores/agent-activity-store"
import { isAgentSessionLifecycleEvent } from "@/lib/agent-session-lifecycle"
import { contextItemsFromEvent, type ContextRowsContext } from "@/lib/stream-context/rows"
import {
  deleteContextRowsForMessage,
  dropMovedDocContextRow,
  putMovedDocContextRows,
  putLocalContextRows,
  reparentContextRows,
  replaceContextRowsForMessage,
} from "@/stores/stream-context-store"

// ============================================================================
// Bootstrap application — writes stream bootstrap data to IndexedDB
// ============================================================================

export interface CachedStreamBootstrap extends StreamBootstrap {
  windowVersion: number
  /**
   * Oldest sequence the window covers: "0" when it opened on an empty stream,
   * null when unknown. An append may lower it but never raises it — `events`
   * cannot say this once a catch-up page lands on a window that opened empty,
   * and a floor taken from that page hides everything that arrived live below it.
   */
  windowFloor: string | null
}

/** True when a runtime in this state contributes session-control commands to the stream's command set (mirrors the backend's available/busy gate). */
function commandsLive(presence: BotRuntimePresenceSummary | null | undefined): boolean {
  return presence?.status === "available" || presence?.status === "busy"
}

function preserveDmDisplayName(nextStream: Stream, previousStream?: Stream): Stream {
  const isDmWithNullName = nextStream.type === StreamTypes.DM && nextStream.displayName == null
  if (isDmWithNullName && previousStream?.displayName) {
    return { ...nextStream, displayName: previousStream.displayName }
  }
  return nextStream
}

function dedupeAndSortEvents(events: StreamEvent[]): StreamEvent[] {
  const byId = new Map<string, StreamEvent>()
  for (const event of events) {
    byId.set(event.id, event)
  }
  return Array.from(byId.values()).sort((a, b) => {
    const seqA = BigInt(a.sequence)
    const seqB = BigInt(b.sequence)
    if (seqA < seqB) return -1
    if (seqA > seqB) return 1
    return 0
  })
}

function maxSequence(a: string, b: string): string {
  return BigInt(a) >= BigInt(b) ? a : b
}

function openingWindowFloor(bootstrap: StreamBootstrap): string | null {
  const oldest = getBootstrapWindowFloor(bootstrap.events)
  if (oldest !== null) return oldest.toString()
  return bootstrap.syncMode === "replace" && !bootstrap.hasOlderEvents ? "0" : null
}

function lowerWindowFloor(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return a ?? b
  return BigInt(a) <= BigInt(b) ? a : b
}

export function toCachedStreamBootstrap(
  bootstrap: StreamBootstrap,
  previous?: CachedStreamBootstrap,
  options?: { incrementWindowVersionOnReplace?: boolean }
): CachedStreamBootstrap {
  const nextStream = preserveDmDisplayName(bootstrap.stream, previous?.stream)
  const shouldIncrementWindowVersion = bootstrap.syncMode === "replace" && options?.incrementWindowVersionOnReplace
  const shouldAppend = bootstrap.syncMode === "append" && previous
  // The slot carrier is stripped before the envelope reaches TanStack: slots
  // live in `db.slots` (written by `writeBootstrapEventsAndStream`), never in
  // the bootstrap query cache (Amendment A2/A5).
  const { slots: _slots, sharedMessages: _sharedMessages, ...envelope } = bootstrap
  return {
    ...envelope,
    stream: nextStream,
    events: shouldAppend ? dedupeAndSortEvents([...previous.events, ...bootstrap.events]) : bootstrap.events,
    latestSequence: shouldAppend
      ? maxSequence(previous.latestSequence, bootstrap.latestSequence)
      : bootstrap.latestSequence,
    hasOlderEvents: shouldAppend ? previous.hasOlderEvents : bootstrap.hasOlderEvents,
    windowFloor: shouldAppend
      ? lowerWindowFloor(previous.windowFloor, openingWindowFloor(bootstrap))
      : openingWindowFloor(bootstrap),
    windowVersion: shouldIncrementWindowVersion ? (previous?.windowVersion ?? 0) + 1 : (previous?.windowVersion ?? 0),
  }
}

async function resolveUnknownOptimisticAnchors(
  workspaceId: string,
  streamId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const db = database
  const unresolved = (await db.events.where("_status").anyOf(["pending", "failed", "editing"]).toArray()).filter(
    (event) => event.workspaceId === workspaceId && event.streamId === streamId && event._anchorSequenceNum == null
  )
  if (unresolved.length === 0) return

  const persistedEvents = await db.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between([workspaceId, streamId, 0], [workspaceId, streamId, Number.MAX_SAFE_INTEGER], true, true)
    .filter((event) => event._status == null)
    .toArray()
  if (persistedEvents.length === 0) return

  const now = Date.now()
  const resolved = unresolved.flatMap((event) => {
    const optimisticCreatedAt = Date.parse(event.createdAt)
    const anchor = persistedEvents.reduce<number | null>((current, persisted) => {
      if (Date.parse(persisted.createdAt) > optimisticCreatedAt) return current
      return Math.max(current ?? 0, persisted._sequenceNum)
    }, null)
    const resolvedAnchor =
      anchor ?? Math.max(0, Math.min(...persistedEvents.map((persisted) => persisted._sequenceNum)) - 1)
    return [{ ...event, _anchorSequenceNum: resolvedAnchor, _cachedAt: now }]
  })
  await putEventsBounded(db.events, resolved)
}

export async function bumpLaterOptimisticAnchors(
  workspaceId: string,
  streamId: string,
  confirmedOptimisticSequence: number,
  confirmedPersistedSequence: number,
  confirmedOptimisticId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  const db = database
  await db.events
    .where("_status")
    .anyOf(["pending", "failed", "editing"])
    .filter(
      (event) =>
        event.workspaceId === workspaceId &&
        event.streamId === streamId &&
        (event._sequenceNum > confirmedOptimisticSequence ||
          (event._sequenceNum === confirmedOptimisticSequence && event.id.localeCompare(confirmedOptimisticId) > 0)) &&
        (event._anchorSequenceNum ?? -1) < confirmedPersistedSequence
    )
    .modify((event) => {
      event._anchorSequenceNum = confirmedPersistedSequence
      event._cachedAt = Date.now()
    })
}

export async function getLatestPersistedSequence(
  workspaceId: string,
  streamId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<string | null> {
  const latestEvent = await database.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between([workspaceId, streamId, 0], [workspaceId, streamId, Number.MAX_SAFE_INTEGER], true, true)
    .reverse()
    .filter((event) => event._status == null)
    .first()

  return latestEvent?.sequence ?? null
}

export interface PersistedTail {
  /** Global sequence of the newest persisted row — the `bootstrap?after=` catch-up cursor. */
  latestSequence: string | null
  /**
   * Highest `broadcastSequence` among recent persisted rows (broadcast order
   * matches global order, so the first stamped row scanning downward holds
   * the max). `null` when the cache predates the broadcast counter.
   */
  latestBroadcastSequence: string | null
}

/**
 * Bound on the downward scan for a stamped row. Unstamped rows above the
 * last stamped one only occur transitionally (pre-INV-61 cached rows);
 * past the bound we fall back to the global-sequence gap heuristic.
 */
const TAIL_SCAN_LIMIT = 50

export async function getPersistedTail(workspaceId: string, streamId: string): Promise<PersistedTail> {
  const recent = await db.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between([workspaceId, streamId, 0], [workspaceId, streamId, Number.MAX_SAFE_INTEGER], true, true)
    .reverse()
    .filter((event) => event._status == null)
    .until((event) => event.broadcastSequence != null, true)
    .limit(TAIL_SCAN_LIMIT)
    .toArray()

  return {
    latestSequence: recent[0]?.sequence ?? null,
    latestBroadcastSequence: recent.find((event) => event.broadcastSequence != null)?.broadcastSequence ?? null,
  }
}

function getBootstrapWindowFloor(events: StreamEvent[]): bigint | null {
  if (events.length === 0) return null
  return events.reduce((min, event) => {
    const sequence = BigInt(event.sequence)
    return sequence < min ? sequence : min
  }, BigInt(events[0].sequence))
}

function getBootstrapWindowCeiling(events: StreamEvent[], latestSequence: string): bigint {
  if (events.length === 0) return BigInt(latestSequence)
  return events.reduce((max, event) => {
    const sequence = BigInt(event.sequence)
    return sequence > max ? sequence : max
  }, BigInt(events[0].sequence))
}

/**
 * A `temp_` row with no queue entry is stale unless its send succeeded at or
 * after this bootstrap's fetch started: the response then predates the message,
 * and the socket echo (or a later bootstrap) still owns the swap.
 */
async function cleanupStaleOptimisticEvents(
  workspaceId: string,
  streamId: string,
  database: ThreaDatabase,
  fetchStartedAt?: number
): Promise<void> {
  const db = database
  // Include legacy temp_ rows without _status; `_`'s successor bounds the whole prefix.
  const tempEvents = await db.events
    .where("[workspaceId+id]")
    .between([workspaceId, "temp_"], [workspaceId, "temp`"], true, false)
    .filter((event) => event.streamId === streamId)
    .toArray()

  const pendingCommandEventIds = new Set(
    (await db.pendingOperations.where("type").equals("dispatch_command").toArray())
      .map((op) => op.payload.optimisticEventId)
      .filter((id): id is string => typeof id === "string")
  )

  for (const temp of tempEvents) {
    if (temp._status === "failed") continue
    if (temp._sentAt !== undefined && (fetchStartedAt === undefined || temp._sentAt >= fetchStartedAt)) continue
    const stillPending = await db.pendingMessages.get(temp.id)
    if (!stillPending && !pendingCommandEventIds.has(temp.id)) {
      await db.events.delete([workspaceId, temp.id])
    }
  }
}

type BootstrapHistory = Pick<
  StreamBootstrap,
  "stream" | "events" | "latestSequence" | "hasOlderEvents" | "syncMode" | "snapshotAt" | "slots" | "sharedMessages"
> &
  Partial<Pick<StreamBootstrap, "membership" | "contextBag" | "readState" | "threadStates" | "connectedWorkspaces">>

async function pruneBootstrapReplaceWindow(
  workspaceId: string,
  streamId: string,
  bootstrap: BootstrapHistory,
  database: ThreaDatabase
): Promise<void> {
  const db = database
  const bootstrapEventIds = new Set(bootstrap.events.map((event) => event.id))
  const bootstrapWindowFloor = getBootstrapWindowFloor(bootstrap.events)
  if (bootstrapWindowFloor === null) return

  // Use the actual max event sequence as the ceiling, NOT latestSequence.
  // latestSequence can be higher than the max returned event when new events
  // are created between the server's event query and sequence query. Using
  // latestSequence as the ceiling would delete valid socket events that
  // arrived in that gap (subscribe-then-fetch race, INV-53).
  const bootstrapWindowCeiling = getBootstrapWindowCeiling(bootstrap.events, bootstrap.latestSequence)

  const staleWindowEvents = await db.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between(
      [workspaceId, streamId, sequenceToNum(bootstrapWindowFloor.toString())],
      [workspaceId, streamId, sequenceToNum(bootstrapWindowCeiling.toString())],
      true,
      true
    )
    .filter((event) => {
      if (bootstrapEventIds.has(event.id)) return false
      if (event._status === "pending" || event._status === "failed") return false
      // Numeric index bounds can round; keep the deletion window exact.
      const sequence = BigInt(event.sequence)
      return sequence >= bootstrapWindowFloor && sequence <= bootstrapWindowCeiling
    })
    .toArray()

  for (const staleEvent of staleWindowEvents) {
    await db.events.delete([workspaceId, staleEvent.id])
  }
}

/**
 * Returns the standalone frontier preserved because the local row was touched
 * at/after `fetchStartedAt` (undefined when the response's readState applied
 * normally) — `applyStreamBootstrap` republishes it to the query caches.
 */
async function writeBootstrapEventsAndStream(
  workspaceId: string,
  streamId: string,
  bootstrap: BootstrapHistory,
  now: number,
  fetchStartedAt: number | undefined,
  account: AccountWriteContext,
  preserveExistingStream = false
): Promise<StreamReadFrontier | undefined> {
  const db = account.database
  await cleanupStaleOptimisticEvents(workspaceId, streamId, db, fetchStartedAt)

  if (bootstrap.syncMode !== "append") {
    await pruneBootstrapReplaceWindow(workspaceId, streamId, bootstrap, db)
  }

  // Persist the bootstrap's slot carrier in the same transaction as its events.
  // An append response merges incoming keys; a replace response is the
  // authoritative snapshot of THIS event window and resets exactly the keys the
  // window's events reference (Amendment A2/A4, B2).
  await writeSlotCarrier(
    bootstrap.syncMode === "append"
      ? { database: db, workspaceId, streamId, carrier: bootstrap, mode: "merge", cachedAt: now }
      : {
          database: db,
          workspaceId,
          streamId,
          carrier: bootstrap,
          mode: "replace",
          windowEvents: bootstrap.events,
          cachedAt: now,
        }
  )

  if (bootstrap.events.length > 0) {
    // For message_created events, the bootstrap snapshot can race against
    // socket updates that already landed in IDB. We resolve this in two
    // tiers:
    //
    //   1. Freshness skip — if the row was patched by a socket handler
    //      AFTER the backend's snapshot was taken (`_patchedAt > snapshotMs`),
    //      bootstrap's enrichment for that row may be stale, so we preserve
    //      the existing row entirely. Example: a reaction:added arrives at
    //      the client before the bootstrap response; the bootstrap's
    //      reactions enrichment query ran before the reaction committed, so
    //      its payload omits the reaction — overwriting would lose it.
    //
    //   2. Per-field merge — if the row wasn't patched after the snapshot
    //      (or no snapshotAt is on the wire), we still merge per-field so
    //      bootstrap-internal-inconsistency races (e.g.
    //      getThreadsWithReplyCounts and getThreadSummaries seeing different
    //      snapshots of the same reply) can't omit a field that was already
    //      populated in IDB.
    //
    // Threadable card payloads (delegation:created / call_started) are NOT
    // immutable: they accrue healed thread stats (threadId/replyCount/
    // threadSummary), so they get the same two-tier treatment as messages below.
    // Every other event type's payload IS immutable post-creation, so a plain
    // overwrite is equivalent for them.
    const snapshotMs = bootstrap.snapshotAt ? Date.parse(bootstrap.snapshotAt) : null
    const pendingReactions = await readPendingReactions(db, workspaceId)
    const existingRows = await db.events.bulkGet(bootstrap.events.map((e) => [workspaceId, e.id]))
    const existingById = new Map(
      existingRows.filter((row): row is NonNullable<typeof row> => row != null).map((row) => [row.id, row] as const)
    )

    // The bootstrap can carry the server copy of a message whose optimistic
    // temp_* row is still in IDB: a reload can interrupt the send pipeline
    // after the server committed, so the message:created echo that normally
    // swaps optimistic → real (handleMessageCreated) died with the old page —
    // and the queue's re-send hits the backend's idempotent replay path, which
    // returns the existing message WITHOUT emitting a new event, so no echo
    // ever comes. Without this swap both copies render until the next
    // bootstrap whose cleanupStaleOptimisticEvents happens to run after the
    // outbox row is gone. Mirror the echo swap here: real row written first
    // (bulkPut below), optimistic row + outbox entry deleted after, E2E
    // decrypt cache seeded from the optimistic plaintext.
    const messageCreatedWithClientId = bootstrap.events
      .filter((e) => e.eventType === "message_created")
      .map((e) => ({ realEvent: e, clientMessageId: (e.payload as { clientMessageId?: string }).clientMessageId }))
      .filter((pair): pair is { realEvent: StreamEvent; clientMessageId: string } => !!pair.clientMessageId)
    const optimisticRows = await db.events.bulkGet(
      messageCreatedWithClientId.map((pair) => [workspaceId, pair.clientMessageId])
    )
    const optimisticSwaps = messageCreatedWithClientId.flatMap(({ realEvent }, i) => {
      const optimistic = optimisticRows[i]
      return optimistic ? [{ realEvent, optimistic }] : []
    })
    const optimisticByRealEventId = new Map(optimisticSwaps.map((s) => [s.realEvent.id, s.optimistic] as const))
    const commandDispatchedWithClientId = bootstrap.events
      .filter((event) => event.eventType === "command_dispatched")
      .map((event) => ({
        realEvent: event,
        clientCommandId: (event.payload as { clientCommandId?: string }).clientCommandId,
      }))
      .filter((pair): pair is { realEvent: StreamEvent; clientCommandId: string } => !!pair.clientCommandId)
    const optimisticCommandRows = await db.events.bulkGet(
      commandDispatchedWithClientId.map((pair) => [workspaceId, pair.clientCommandId])
    )
    const optimisticCommandSwaps = commandDispatchedWithClientId.flatMap(({ realEvent }, index) => {
      const optimistic = optimisticCommandRows[index]
      return optimistic?._status != null ? [{ realEvent, optimistic }] : []
    })

    const toWrite: CachedEvent[] = []
    for (const e of bootstrap.events) {
      const base = { ...e, workspaceId, _sequenceNum: sequenceToNum(e.sequence), _cachedAt: now }
      const existing = existingById.get(e.id)
      if (e.eventType !== "message_created") {
        // Threadable card: same freshness-skip + per-field merge as messages, so
        // a `thread:updated` heal that raced this snapshot's enrichment survives.
        if (existing && THREAD_ANCHORABLE_EVENT_TYPES.includes(e.eventType)) {
          if (snapshotMs !== null && existing._patchedAt !== undefined && existing._patchedAt > snapshotMs) {
            continue
          }
          const merged: CachedEvent = {
            ...base,
            payload: {
              ...(existing.payload as Record<string, unknown>),
              ...(e.payload as Record<string, unknown>),
            },
            _patchedAt: existing._patchedAt,
          }
          if (!isNoOpRewrite(existing, merged)) {
            toWrite.push(merged)
          }
          continue
        }
        if (existing === undefined || !isNoOpRewrite(existing, base)) {
          toWrite.push(base)
        }
        continue
      }
      if (!existing) {
        // Same carry as the echo swap: a board reply's conversationId lives
        // only on the optimistic payload (the server event doesn't carry it),
        // so bring it across or the card row blinks out until the
        // conversation:updated aggregate lands.
        const carriedConversationId = (
          optimisticByRealEventId.get(e.id)?.payload as { conversationId?: string } | undefined
        )?.conversationId
        toWrite.push(
          withPendingReactions(
            carriedConversationId && !(base.payload as { conversationId?: string }).conversationId
              ? {
                  ...base,
                  payload: { ...(base.payload as Record<string, unknown>), conversationId: carriedConversationId },
                }
              : base,
            pendingReactions
          )
        )
        continue
      }
      if (snapshotMs !== null && existing._patchedAt !== undefined && existing._patchedAt > snapshotMs) {
        // Skip the put — existing row is fresher than this snapshot.
        continue
      }
      const merged = withPendingReactions(
        {
          ...base,
          payload: {
            ...(existing.payload as Record<string, unknown>),
            ...(e.payload as Record<string, unknown>),
          },
          // Preserve the patch watermark so subsequent bootstraps still see
          // that this row has been touched by socket activity.
          _patchedAt: existing._patchedAt,
        },
        pendingReactions
      )
      if (!isNoOpRewrite(existing, merged)) {
        toWrite.push(merged)
      }
    }

    await putEventsBounded(db.events, toWrite)
    await resolveUnknownOptimisticAnchors(workspaceId, streamId, db)

    // Real rows are in place (bulkPut above, or already present via a skipped
    // rewrite) — now drop the optimistic copies and their outbox entries so a
    // liveQuery frame never shows neither copy. Deleting the outbox row also
    // stops the queue from replaying a send the server already committed.
    for (const { realEvent, optimistic } of optimisticSwaps) {
      await bumpLaterOptimisticAnchors(
        workspaceId,
        streamId,
        optimistic._sequenceNum,
        sequenceToNum(realEvent.sequence),
        optimistic.id,
        db
      )
      await db.events.delete([workspaceId, optimistic.id])
      await db.pendingMessages.delete(optimistic.id)
      const plaintext = readPlaintextContent(optimistic.payload)
      if (plaintext && isEncryptedPayload(realEvent.payload) && getAccountGeneration() === account.generation) {
        seedDecryption(realEvent.id, plaintext)
      }
    }
    for (const { realEvent, optimistic } of optimisticCommandSwaps) {
      await bumpLaterOptimisticAnchors(
        workspaceId,
        streamId,
        optimistic._sequenceNum,
        sequenceToNum(realEvent.sequence),
        optimistic.id,
        db
      )
      await db.events.bulkDelete([
        [workspaceId, optimistic.id],
        [workspaceId, `${optimistic.id}:failed`],
      ])
      const operations = await db.pendingOperations.where("type").equals("dispatch_command").toArray()
      await db.pendingOperations.bulkDelete(
        operations
          .filter((operation) => operation.payload.optimisticEventId === optimistic.id)
          .map((operation) => operation.id)
      )
    }
  }

  await applyBootstrapThreadStates(workspaceId, streamId, bootstrap, now, db)

  // Merge stream metadata without destroying fields that only exist on the
  // workspace bootstrap's StreamWithPreview (e.g. lastMessagePreview, which
  // is the sidebar's activity sort key). Use update() for existing records
  // and fall back to put() if the stream doesn't exist in IDB yet.
  const stream = preserveDmDisplayName(bootstrap.stream)
  const cachedStream = await db.streams.get([workspaceId, stream.id])
  if (preserveExistingStream && cachedStream) return undefined
  const preservedReadState = await persistBootstrapReadState(workspaceId, streamId, bootstrap, now, fetchStartedAt, db)
  // A preserved local frontier is what the envelope must carry into the
  // per-stream query cache (callers write it via `toCachedStreamBootstrap`
  // after this returns) — same reflect-the-preserved-local-value precedent as
  // `applyReconnectBootstrapBatch`'s sidebarConfig.
  if (preservedReadState) bootstrap.readState = preservedReadState
  const incomingStreamData = {
    ...stream,
    ...("membership" in bootstrap ? { notificationLevel: bootstrap.membership?.notificationLevel } : {}),
    ...("contextBag" in bootstrap ? { contextBag: bootstrap.contextBag } : {}),
    ...(bootstrap.connectedWorkspaces
      ? { connectedWorkspaceIds: bootstrap.connectedWorkspaces.map((workspace) => workspace.id) }
      : {}),
    _cachedAt: now,
  }
  const fullStreamData = cachedStream ? mergeStreamByRevision(cachedStream, incomingStreamData) : incomingStreamData
  // The envelope is cached too (as with readState above), so it carries the revisions IDB kept.
  bootstrap.stream = withStreamRevisions(bootstrap.stream, fullStreamData)

  const isDmWithNullName = stream.type === StreamTypes.DM && stream.displayName == null
  if (isDmWithNullName) {
    const { displayName: _, ...withoutDisplayName } = fullStreamData
    const updated = await db.streams.update([workspaceId, stream.id], withoutDisplayName as never)
    if (updated === 0) {
      await db.streams.put(fullStreamData)
    }
    return preservedReadState
  }

  const updated = await db.streams.update([workspaceId, stream.id], fullStreamData as never)
  if (updated === 0) {
    await db.streams.put(fullStreamData)
  }
  return preservedReadState
}

/**
 * Persist the bootstrap's read frontier — the sole read source. A present row is
 * max-merged over any stored row so a snapshot can't regress a fresher socket
 * echo — with one hard rule: an explicit unread-to-zero row (null watermark,
 * non-null lastReadAt — a sanctioned downward move) is never clobbered by a
 * non-null snapshot frontier, since the snapshot may predate the unread. A
 * confirmed ABSENT row (null) is the "before the first message" frontier; seed a
 * never-read sentinel when no row exists yet (without clobbering a fresher row).
 * Absent field (payloads cached before it shipped) changes nothing.
 *
 * Freshness gate first: when `fetchStartedAt` is given and the stored row was
 * written at/after it — a socket read/read_set/read_messages echo or an
 * optimistic mutation landed while this request was in flight — the local row
 * postdates the snapshot and is preserved EXACTLY: no merge, no sentinel seed.
 * The preserved frontier is returned so the caller republishes it to the
 * per-stream/workspace caches; sequence max alone cannot decide here, since an
 * explicit unread is a sanctioned downward move — operation order (touched-at)
 * decides.
 */
async function persistBootstrapReadState(
  workspaceId: string,
  streamId: string,
  bootstrap: BootstrapHistory,
  now: number,
  fetchStartedAt: number | undefined,
  database: ThreaDatabase
): Promise<StreamReadFrontier | undefined> {
  const db = database
  if (bootstrap.readState === undefined) return undefined
  const existingRow = await db.streamReadState.get(`${workspaceId}:${streamId}`)
  if (
    fetchStartedAt !== undefined &&
    existingRow &&
    effectiveFreshness(workspaceId, "streamReadState", existingRow.id, existingRow._cachedAt) >= fetchStartedAt
  ) {
    return toStreamReadFrontier(existingRow)
  }
  if (bootstrap.readState === null) {
    if (!existingRow) {
      await putReadStateIdb(
        workspaceId,
        streamId,
        { lastReadEventId: null, lastReadSequence: null, lastReadAt: null },
        now,
        db
      )
    }
    return undefined
  }
  const incoming = bootstrap.readState
  const storedExplicitUnread =
    existingRow != null && existingRow.lastReadEventId == null && existingRow.lastReadAt != null
  if (incoming.lastReadEventId != null && storedExplicitUnread) return undefined
  const incomingSeq = incoming.lastReadSequence != null ? BigInt(incoming.lastReadSequence) : null
  const storedSeq = existingRow?.lastReadSequence != null ? BigInt(existingRow.lastReadSequence) : null
  if (!existingRow || storedSeq == null || incomingSeq == null || incomingSeq >= storedSeq) {
    await putReadStateIdb(workspaceId, streamId, incoming, now, db)
  }
  return undefined
}

/**
 * Heal thread state on already-persisted parent rows from the bootstrap's
 * `threadStates` map (append-mode responses). Thread patches (`thread:updated`
 * reply_count) have no broadcast sequence and mutate rows behind the append
 * cursor, so one missed live patch would otherwise stay stale until a hard
 * refresh — this makes every stream open converge on the server's state.
 *
 * Same freshness rule as the event merge above: rows patched by a socket
 * handler AFTER the bootstrap snapshot keep their (newer) values. Only
 * `_cachedAt` is bumped — this is bootstrap data, not a socket patch, so
 * `_patchedAt` must stay untouched for later bootstraps to reason against.
 */
type BootstrapThreadState = NonNullable<StreamBootstrap["threadStates"]>[number]

async function applyBootstrapThreadStates(
  workspaceId: string,
  streamId: string,
  bootstrap: BootstrapHistory,
  now: number,
  database: ThreaDatabase
): Promise<void> {
  const db = database
  if (!bootstrap.threadStates || bootstrap.threadStates.length === 0) return

  const snapshotMs = bootstrap.snapshotAt ? Date.parse(bootstrap.snapshotAt) : null

  // A row patched by a socket handler AFTER the bootstrap snapshot keeps its
  // (newer) values — the snapshot may have read stale data. Only `_cachedAt` is
  // bumped: this is bootstrap data, not a socket patch.
  const isStale = (event: CachedEvent): boolean =>
    snapshotMs !== null && event._patchedAt !== undefined && event._patchedAt > snapshotMs
  const differs = (payload: Record<string, unknown>, state: BootstrapThreadState): boolean =>
    payload.threadId !== state.threadId ||
    ((payload.replyCount as number | undefined) ?? 0) !== state.replyCount ||
    JSON.stringify(payload.threadSummary ?? null) !== JSON.stringify(state.threadSummary)
  const heal = (event: CachedEvent, state: BootstrapThreadState): void => {
    event.payload = {
      ...(event.payload as Record<string, unknown>),
      threadId: state.threadId,
      replyCount: state.replyCount,
      threadSummary: state.threadSummary,
    }
    event._cachedAt = now
  }

  // Message anchors: located by payload.messageId over the indexed
  // message_created rows. Event anchors (card threads): located by event id
  // (the anchor id IS the event's primary key).
  const anchorIdOf = (s: BootstrapThreadState): string | null => s.anchorId
  const messageStateByAnchor = new Map<string, BootstrapThreadState>()
  const eventAnchorStates: BootstrapThreadState[] = []
  for (const s of bootstrap.threadStates) {
    const id = anchorIdOf(s)
    if (id === null || id === undefined) continue
    if (id.startsWith("msg_")) messageStateByAnchor.set(id, s)
    else eventAnchorStates.push(s)
  }

  if (messageStateByAnchor.size > 0) {
    await db.events
      .where("[workspaceId+streamId+eventType]")
      .equals([workspaceId, streamId, "message_created"])
      .filter((event) => {
        const state = messageStateByAnchor.get((event.payload as { messageId?: string })?.messageId ?? "")
        if (!state || isStale(event)) return false
        return differs(event.payload as Record<string, unknown>, state)
      })
      .modify((event) => {
        const state = messageStateByAnchor.get((event.payload as { messageId?: string })?.messageId ?? "")
        if (state) heal(event, state)
      })
  }

  for (const state of eventAnchorStates) {
    await db.events
      .where("[workspaceId+id]")
      .equals([workspaceId, anchorIdOf(state) as string])
      .modify((event) => {
        if (event.streamId !== streamId || isStale(event)) return
        if (differs(event.payload as Record<string, unknown>, state)) heal(event, state)
      })
  }
}

export interface StreamBootstrapApplyOptions {
  /** Local epoch ms when the bootstrap request departed. A standalone
   * read-state row touched at/after this instant (socket echo or optimistic
   * mutation) postdates the snapshot and is preserved exactly — the same
   * fetch-window freshness rule as the workspace bootstrap merge. */
  fetchStartedAt?: number
  /** When given, a preserved local frontier is also mirrored into the
   * workspace bootstrap query cache so the in-memory frontier map never lags
   * the preserved IDB row (the per-stream cache rides the patched envelope). */
  queryClient?: QueryClient
}

/**
 * Write stream bootstrap data to IndexedDB (merge, not replace).
 *
 * Events are MERGED into IDB via bulkPut. We never delete events here
 * because socket events may have arrived between the bootstrap snapshot
 * and this write (subscribe-then-fetch, INV-53). Deleting would lose them.
 *
 * Stale optimistic events (temp_* no longer in the send queue) are cleaned
 * up since they'll never receive a server confirmation.
 *
 * The read layer (useEvents) handles windowing — it filters IDB events to
 * the bootstrap window + newer, so stale events from previous sessions
 * don't leak into the display.
 */
export async function applyStreamBootstrap(
  workspaceId: string,
  streamId: string,
  bootstrap: StreamBootstrap,
  options?: StreamBootstrapApplyOptions
): Promise<void> {
  const account = { database: getActiveDb(), generation: getAccountGeneration() }
  const db = account.database
  const now = Date.now()
  let preservedReadState: StreamReadFrontier | undefined
  let appliedUnreadCount = false
  await db.transaction(
    "rw",
    [db.events, db.streams, db.streamReadState, db.unreadState, db.pendingMessages, db.pendingOperations, db.slots],
    async () => {
      preservedReadState = await writeBootstrapEventsAndStream(
        workspaceId,
        streamId,
        bootstrap,
        now,
        options?.fetchStartedAt,
        account
      )
      const unreadState = await db.unreadState.get(workspaceId)
      const touchedAt = unreadState?.counterTouchedAt?.[streamId]
      // Counters apply only under a known fetch start: without `fetchStartedAt`
      // the touched-at guard cannot order this snapshot against a live ordinal
      // that raised the count while the fetch was in flight, and applying
      // anyway would absorb that ordinal into `latestOrdinals` (max-merge) so
      // the re-delivered activity could never raise unread again.
      if (
        unreadState &&
        options?.fetchStartedAt !== undefined &&
        (touchedAt === undefined || touchedAt < options.fetchStartedAt)
      ) {
        await db.unreadState.put({
          ...unreadState,
          unreadCounts: { ...unreadState.unreadCounts, [streamId]: bootstrap.unreadCount },
          latestOrdinals:
            bootstrap.messageCount !== undefined
              ? { ...unreadState.latestOrdinals, [streamId]: bootstrap.messageCount }
              : unreadState.latestOrdinals,
          _cachedAt: now,
        })
        appliedUnreadCount = true
      }
    }
  )
  if (getAccountGeneration() !== account.generation) return
  if (preservedReadState && options?.queryClient) {
    mergeReadStateIntoBootstrapCache(options.queryClient, workspaceId, streamId, preservedReadState)
  }
  if (appliedUnreadCount && options?.queryClient) {
    const unreadState = await db.unreadState.get(workspaceId)
    const touchedAt = unreadState?.counterTouchedAt?.[streamId]
    const remainsCurrent =
      unreadState !== undefined &&
      options.fetchStartedAt !== undefined &&
      (touchedAt === undefined || touchedAt < options.fetchStartedAt)
    if (remainsCurrent) {
      options.queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (current) =>
        current
          ? {
              ...current,
              unreadCounts: { ...current.unreadCounts, [streamId]: unreadState.unreadCounts[streamId] ?? 0 },
              messageCounts:
                bootstrap.messageCount !== undefined
                  ? { ...current.messageCounts, [streamId]: unreadState.latestOrdinals?.[streamId] ?? 0 }
                  : current.messageCounts,
            }
          : current
      )
    }
  }
  if (getAccountGeneration() !== account.generation) return
  seedStreamActiveCall(workspaceId, streamId, bootstrap)
  reconcileStreamBootstrapAgentActivity(workspaceId, bootstrap)
}

export async function applyStreamPreviewHistories(
  workspaceId: string,
  histories: StreamPreviewHistory[],
  account: AccountWriteContext,
  isCurrent: () => boolean,
  isEligible: (streamId: string) => boolean,
  fetchStartedAt: number
): Promise<Set<string>> {
  const db = account.database
  const applied = new Set<string>()
  const current = () => isCurrent() && getAccountGeneration() === account.generation
  for (const history of histories) {
    if (!current()) throw new Error("Obsolete preview recovery")
    if (!isEligible(history.stream.id)) continue
    let becameIneligible = false
    try {
      const written = await db.transaction(
        "rw",
        [db.events, db.streams, db.streamReadState, db.pendingMessages, db.pendingOperations, db.slots],
        async () => {
          if (!current()) throw new Error("Obsolete preview recovery")
          if (!isEligible(history.stream.id)) return false
          await writeBootstrapEventsAndStream(
            workspaceId,
            history.stream.id,
            history,
            Date.now(),
            fetchStartedAt,
            account,
            true
          )
          if (!current()) throw new Error("Obsolete preview recovery")
          if (!isEligible(history.stream.id)) {
            becameIneligible = true
            throw new Error("Preview stream became ineligible")
          }
          return true
        }
      )
      if (written) applied.add(history.stream.id)
    } catch (error) {
      if (!becameIneligible || !current()) throw error
    }
  }
  if (!current()) return applied
  for (const history of histories) {
    if (applied.has(history.stream.id) && isEligible(history.stream.id)) {
      reconcileStreamBootstrapAgentActivity(workspaceId, history)
    }
  }
  return applied
}

export function reconcileStreamBootstrapAgentActivity(
  workspaceId: string,
  bootstrap: Pick<StreamBootstrap, "stream" | "events">
): void {
  const { stream } = bootstrap
  if (stream.workspaceId !== workspaceId) return
  reconcileAgentActivityFromStreamEvents(workspaceId, agentActivityStreamContext(stream), bootstrap.events)
}

async function reconcileAppendedAgentActivity(
  workspaceId: string,
  streamId: string,
  event: StreamEvent
): Promise<void> {
  const stream = await db.streams.get([workspaceId, streamId])
  if (!stream) return
  reconcileAgentActivityFromStreamEvents(workspaceId, agentActivityStreamContext(stream), [event])
}

/**
 * Seed the active-calls store with this stream's live call (INV-53 pair for the
 * timeline card's live avatars + the reload rejoin bar). The workspace bootstrap
 * seeds dot PRESENCE; this refines the joined roster for the stream in view.
 * Calls live only on non-thread roots today, so rootStreamId equals streamId.
 * A plain module-store write (not IDB), so it is safe from inside a caller's
 * Dexie transaction — both bootstrap paths (initial open AND reconnect re-apply)
 * must run it or the open stream's roster goes stale after a reconnect.
 */
function seedStreamActiveCall(workspaceId: string, streamId: string, bootstrap: StreamBootstrap): void {
  if (!bootstrap.activeCall) return
  upsertActiveCall(workspaceId, {
    callId: bootstrap.activeCall.callId,
    streamId,
    rootStreamId: streamId,
    mode: bootstrap.activeCall.mode,
    participantCount: bootstrap.activeCall.participantCount,
    participantUserIds: bootstrap.activeCall.participantUserIds,
  })
}

/**
 * Same as `applyStreamBootstrap` but written for callers that have already
 * opened a `db.transaction` — it delegates to `writeBootstrapEventsAndStream`
 * and performs the same store-side active-call seeding.
 */
export async function applyStreamBootstrapInCurrentTransaction(
  workspaceId: string,
  streamId: string,
  bootstrap: StreamBootstrap,
  now = Date.now(),
  fetchStartedAt?: number,
  account: AccountWriteContext = { database: getActiveDb(), generation: getAccountGeneration() }
): Promise<void> {
  if (getAccountGeneration() !== account.generation) return
  await writeBootstrapEventsAndStream(workspaceId, streamId, bootstrap, now, fetchStartedAt, account)
  if (getAccountGeneration() === account.generation) seedStreamActiveCall(workspaceId, streamId, bootstrap)
}

// ============================================================================
// Socket event handler payloads
// ============================================================================

interface MessageEventPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
  /** Canonical slot map (`shared:<messageId>` keys). */
  slots?: SlotMap
  /** TEMPORARY legacy bare-key map for pre-slots servers / sync_log rows (D8 removal). */
  sharedMessages?: Record<string, SharedMessageSlot>
}

interface MessageDeletedPayload {
  workspaceId: string
  streamId: string
  messageId: string
  deletedAt: string
}

interface MessagesMovedPayload {
  workspaceId: string
  streamId: string
  sourceStreamId: string
  destinationStreamId: string
  targetMessageId: string
  movedMessageIds: string[]
  thread: Stream
  events: StreamEvent[]
  removedEventIds: string[]
  /** Slot carrier for the moved messages' share refs, hydrated room-uniform
   *  for the destination stream (B3) — merged under the destination leg. */
  slots?: SlotMap
  /** TEMPORARY legacy bare-key map for pre-slots servers / sync_log rows (D8 removal). */
  sharedMessages?: Record<string, SharedMessageSlot>
  /** Tombstone event inserted into the source stream — appended to the
   *  source-side IDB cache so the timeline keeps a "moved → thread" trace. */
  sourceTombstoneEvent: StreamEvent
  /** Authoritative replyCount for the drop-target after the move (see backend payload doc). */
  parentReplyCount: number
  /** Recomputed thread summary for the drop-target — same shape as `thread:updated` ships. */
  parentThreadSummary: ThreadSummary | null
  /** Source stream's post-move `message_created` count. SET onto the
   *  source `latestOrdinals` so the count that dropped when rows relocated heals
   *  (max-merge alone never corrects it). Optional during rollout → absent keeps
   *  today's behavior. */
  sourceMessageOrdinal?: number
}

interface ReactionPayload {
  workspaceId: string
  streamId: string
  messageId: string
  emoji: string
  userId: string
  /** Stream sequence of the reaction event; absent from backends deployed before it was sent. */
  sequence?: string
}

export interface StreamCreatedPayload {
  workspaceId: string
  streamId: string
  stream: Stream
}

export interface ThreadUpdatedPayload {
  workspaceId: string
  /** The PARENT stream (routing scope) — where the anchored timeline item lives. */
  streamId: string
  parentStreamId: string
  /** Canonical id of the anchored item: `msg_…` (message) or `event_…` (card). */
  anchorId: string
  threadId: string
  /** Omitted on edit-path patches (summary-only refresh, no count change). */
  replyCount?: number
  threadSummary?: ThreadSummary | null
}

interface CommandEventPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
  authorId: string
}

interface AsideAnchoredPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
  authorId: string
}

interface AgentSessionEventPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
}

interface MemberRemovedPayload {
  workspaceId: string
  streamId: string
  memberId: string
  event: StreamEvent
}

interface MemosCapturedPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
}

interface StreamLifecycleEventPayload {
  workspaceId: string
  streamId: string
  stream: Stream
  event: StreamEvent
}

interface DescriptionSetPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
}

export interface LinkPreviewReadyPayload {
  workspaceId: string
  streamId: string
  messageId: string
  previews: LinkPreviewSummary[]
}

/**
 * The live `link_preview:ready` broadcast can't carry per-viewer `inAppData` (no
 * single viewer to resolve against), so it would wipe data the history fetch
 * already baked onto the cached event. Carry that `inAppData` forward by preview
 * id when the incoming copy lacks it, so an in-app card keeps rendering
 * synchronously instead of dropping back to the async resolve. Matching on id is
 * safe because a preview row is keyed by normalized url: the same id always means
 * the same link target, so the carried tier still applies; a preview pointing at a
 * different target carries a different id and is correctly left to resolve async.
 */
export function preserveBakedInAppData(
  incoming: LinkPreviewSummary[],
  existing: LinkPreviewSummary[] | undefined
): LinkPreviewSummary[] {
  const baked = new Map(existing?.filter((p) => p.inAppData).map((p) => [p.id, p.inAppData]))
  if (baked.size === 0) return incoming
  return incoming.map((p) => (p.inAppData || !baked.has(p.id) ? p : { ...p, inAppData: baked.get(p.id) }))
}

// ============================================================================
// Helper: find and update a message_created event in IndexedDB
// ============================================================================

/**
 * Replace one memo's card content across every cached message in a stream that
 * cites it — the client half of `memo:updated`.
 *
 * A memo card renders from the message payload and never fetches, so this is the
 * only path by which a retitle reaches a reader who already has the message on
 * screen. It patches ONLY messages that already carry a summary for this memo:
 * the server decided per room what may be shown, and an event arriving for a
 * stream is not permission to add a card to a message that never had one.
 */
export async function updateMemoEmbedSummary(
  workspaceId: string,
  streamId: string,
  summary: MemoEmbedSummary
): Promise<void> {
  await db.events
    .where("[workspaceId+streamId+eventType]")
    .equals([workspaceId, streamId, "message_created"])
    .filter((e) => {
      const embeds = (e.payload as { memoEmbeds?: MemoEmbedSummary[] })?.memoEmbeds
      return Array.isArray(embeds) && embeds.some((entry) => entry.memoId === summary.memoId)
    })
    .modify((event) => {
      const payload = event.payload as { memoEmbeds?: MemoEmbedSummary[] }
      event.payload = {
        ...payload,
        memoEmbeds: (payload.memoEmbeds ?? []).map((entry) => (entry.memoId === summary.memoId ? summary : entry)),
      }
      const now = Date.now()
      event._cachedAt = now
      event._patchedAt = now
    })
}

export async function updateMessageEvent(
  workspaceId: string,
  streamId: string,
  messageId: string,
  /** Returning `null` leaves the row untouched: no write, no liveQuery wake. */
  updater: (payload: Record<string, unknown>) => Record<string, unknown> | null,
  database: ThreaDatabase = getActiveDb()
): Promise<boolean> {
  // modify() runs the callback inside a readwrite cursor so the read and write
  // are atomic. This prevents lost updates when multiple socket handlers
  // (messages:moved, stream:created, thread:updated) update the same parent
  // message concurrently — the second transaction sees the first's writes.
  let patched = false
  const patch = (event: CachedEvent): false | void => {
    patched = true
    const updatedPayload = updater(event.payload as Record<string, unknown>)
    if (updatedPayload === null) return false
    const now = Date.now()
    event.payload = updatedPayload
    event._cachedAt = now
    // Freshness watermark — see `_patchedAt` doc on CachedEvent. Only
    // bumped by socket-handler patches (and the optimistic helpers below
    // that mirror them); bootstrap apply leaves it alone so a later
    // bootstrap response can decide whether its enrichment is stale.
    event._patchedAt = now
  }

  // The `[workspaceId+payload.messageId]` sparse index makes this a direct lookup.
  // The stream/type guard stays inside the cursor so a message that moved
  // streams is still not patched in its old stream — today's semantics.
  // `false` (not a bare return) is what tells Dexie to SKIP the row: any
  // other return value re-puts it, which would fire observability for every
  // same-id row in another stream.
  const capture = getPerfCapture()
  capture.count("stream.patchStarted")
  const stop = capture.time("stream.eventPatch")
  await database.events
    .where("[workspaceId+payload.messageId]")
    .equals([workspaceId, messageId])
    .modify((event) => {
      if (event.streamId !== streamId || event.eventType !== "message_created") return false
      return patch(event)
    })
    .finally(stop)
  return patched
}

export type ReactionDelta = "added" | "removed"

export interface ReactionChange {
  streamId: string
  messageId: string
  emoji: string
  userId: string
}

export type QueuedReactionChange = Omit<ReactionChange, "streamId">

/**
 * Applies one user's reaction delta to the cached message. Both the socket
 * event and the actor's own request answer land here, so whichever arrives
 * second is a no-op and neither can drop another user's concurrent reaction.
 * The user's queued changes are laid back over it, so a replay's answer or echo
 * never shows a state the user has already changed.
 */
async function applyReaction(
  workspaceId: string,
  /** A null `streamId` patches the message wherever it lives now, as the queued overlay does. */
  reaction: QueuedReactionChange & { streamId: string | null },
  change: "added" | "removed",
  claimed: boolean
): Promise<void> {
  const database = getActiveDb()
  await transactionWithPendingReactions(
    database,
    workspaceId,
    [database.events, database.conversationMessages],
    async (pending) => {
      const streamIds =
        reaction.streamId !== null
          ? [reaction.streamId]
          : new Set(
              (
                await database.events
                  .where("[workspaceId+payload.messageId]")
                  .equals([workspaceId, reaction.messageId])
                  .filter((event) => event.eventType === "message_created")
                  .toArray()
              ).map((event) => event.streamId)
            )
      for (const streamId of streamIds) {
        await updateMessageEvent(
          workspaceId,
          streamId,
          reaction.messageId,
          (p) => {
            const reactions = (p.reactions as Record<string, string[]> | undefined) ?? {}
            const next = pending(reaction.messageId, withReactor(reactions, reaction, change))
            if (next !== reactions) return { ...p, reactions: next }
            // A claimed change that found its state already shown (a queued reaction's
            // replay) still marks the row fresh: its echo will be skipped, so a bootstrap
            // snapshot older than this change must not overwrite it.
            return claimed ? p : null
          },
          database
        )
      }
      await patchConversationMessage(workspaceId, reaction.messageId, (row) => ({
        reactions: pending(row.messageId, withReactor(row.reactions, reaction, change)) ?? {},
      }))
    }
  )
}

/**
 * Highest applied reaction-event sequence per stream, message, emoji and user.
 * An answer and its socket echo arrive in either order, so arrival order says
 * nothing; the event's stream sequence decides, and a change older than one
 * already applied never lands.
 */
const appliedReactionSequences = new Map<string, bigint>()
const MAX_APPLIED_REACTION_SEQUENCES = 2000

function rememberReactionSequence(key: string, sequence: bigint): void {
  appliedReactionSequences.delete(key)
  appliedReactionSequences.set(key, sequence)
  if (appliedReactionSequences.size <= MAX_APPLIED_REACTION_SEQUENCES) return
  const oldest = appliedReactionSequences.keys().next().value
  if (oldest !== undefined) appliedReactionSequences.delete(oldest)
}

/**
 * Applies a sequenced reaction change once. A failed write releases its claim,
 * unless a newer change claimed meanwhile, so the matching echo can still land.
 */
async function applyClaimedReaction(
  workspaceId: string,
  reaction: ReactionChange,
  sequence: string,
  change: ReactionDelta
): Promise<void> {
  const key = `${workspaceId}:${reaction.streamId}:${reaction.messageId}:${reaction.emoji}:${reaction.userId}`
  const next = BigInt(sequence)
  const previous = appliedReactionSequences.get(key)
  if (previous !== undefined && previous >= next) return
  rememberReactionSequence(key, next)
  try {
    await applyReaction(workspaceId, reaction, change, true)
  } catch (error) {
    if (appliedReactionSequences.get(key) === next) {
      if (previous === undefined) appliedReactionSequences.delete(key)
      else rememberReactionSequence(key, previous)
    }
    throw error
  }
}

/**
 * Lands the actor's own reaction from the request's answer. An answer without
 * a sequence changed nothing on the server. A failed local write is logged,
 * never thrown: the server change already committed, so no caller may retry it.
 */
export async function applyReactionAnswer(
  workspaceId: string,
  { message, reaction }: ReactionAnswer,
  change: ReactionDelta
): Promise<void> {
  if (!reaction?.sequence) return
  const applied = { streamId: message.streamId, messageId: message.id, emoji: reaction.emoji, userId: reaction.userId }
  try {
    await applyClaimedReaction(workspaceId, applied, reaction.sequence, change)
  } catch (error) {
    console.error("[applyReactionAnswer] Writing the reaction answer failed", error)
  }
}

/**
 * Shows a reaction the server hasn't seen yet. It claims no sequence, so the
 * later answer or echo still lands and is a no-op.
 */
export async function applyQueuedReaction(
  workspaceId: string,
  reaction: QueuedReactionChange,
  change: ReactionDelta
): Promise<void> {
  await applyReaction(workspaceId, { ...reaction, streamId: null }, change, false)
}

async function applyReactionEvent(
  workspaceId: string,
  { sequence, ...reaction }: ReactionChange & { sequence?: string },
  change: ReactionDelta
) {
  if (sequence === undefined) await applyReaction(workspaceId, reaction, change, false)
  else await applyClaimedReaction(workspaceId, reaction, sequence, change)
}

/**
 * Patch the timeline row a thread anchors on, by its canonical anchor id. A
 * `msg_` anchor routes to the message_created row via {@link updateMessageEvent};
 * an `event_` anchor (card thread) is located by the event's own primary key.
 * One lookup for both kinds (mirrors `matchesDeepLinkTarget`: payload.messageId
 * for messages, event id for cards).
 */
export async function updateEventByAnchor(
  workspaceId: string,
  streamId: string,
  anchorId: string,
  updater: (payload: Record<string, unknown>) => Record<string, unknown>,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  if (anchorId.startsWith("msg_")) {
    await updateMessageEvent(workspaceId, streamId, anchorId, updater, database)
    return
  }
  await database.events
    .where("[workspaceId+id]")
    .equals([workspaceId, anchorId])
    .modify((event) => {
      if (event.streamId !== streamId) return
      const now = Date.now()
      event.payload = updater(event.payload as Record<string, unknown>)
      event._cachedAt = now
      event._patchedAt = now
    })
}

/** Server caps thread participants at 3, ordered by first reply. */
const THREAD_SUMMARY_PARTICIPANT_LIMIT = 3

function mergeThreadSummary(existing: ThreadSummary | undefined, next: ThreadSummary): ThreadSummary {
  if (!existing) return next
  const actor = next.latestReply
  const participants = existing.participants.some((p) => p.id === actor.actorId)
    ? existing.participants
    : [...existing.participants, { id: actor.actorId, type: actor.actorType }].slice(
        0,
        THREAD_SUMMARY_PARTICIPANT_LIMIT
      )
  return { lastReplyAt: next.lastReplyAt, participants, latestReply: actor }
}

/**
 * Optimistically update an anchor item's replyCount and threadId in IDB.
 *
 * Called after draft thread submission so the reply count appears instantly
 * when the user navigates back via breadcrumb. The socket handler for
 * thread:updated may miss this event because the panel navigated away
 * from the parent stream (handlers were cleaned up on unmount). Keyed by the
 * anchor's canonical id so event-anchored (card) threads bump too.
 *
 * `summary` exists because count-only is a visible height snap: the thread card
 * renders a preview row only when it has a `threadSummary`, so a send collapses
 * the card to a single summary-less row until `thread:updated` heals it ~400ms
 * later and the row grows back. Passing the sender's own reply as the summary
 * makes the heal a visually identical no-op.
 */
export async function optimisticReplyCountUpdate(
  workspaceId: string,
  parentStreamId: string,
  anchorId: string,
  threadId: string,
  summary?: ThreadSummary
): Promise<void> {
  await updateEventByAnchor(workspaceId, parentStreamId, anchorId, (p) => ({
    ...p,
    threadId,
    replyCount: ((p.replyCount as number) ?? 0) + 1,
    ...(summary ? { threadSummary: mergeThreadSummary(p.threadSummary as ThreadSummary | undefined, summary) } : {}),
  }))
}

/**
 * Swap the threadId on an anchor item without touching replyCount.
 *
 * Used when promoting a draft thread: the initial optimistic update set the
 * threadId to the draft panel ID (and incremented replyCount by 1) so the UI
 * surfaced the pending reply immediately. Once the real thread stream is
 * created, we swap the threadId to the server-assigned one so navigation
 * targets the real thread.
 */
export async function setParentThreadId(
  workspaceId: string,
  parentStreamId: string,
  anchorId: string,
  threadId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await updateEventByAnchor(workspaceId, parentStreamId, anchorId, (p) => ({ ...p, threadId }), database)
}

// ============================================================================
// Socket event handlers — write exclusively to IndexedDB
// ============================================================================

/**
 * Register stream-level socket event handlers that write to IndexedDB only.
 * Returns a cleanup function that unregisters all handlers.
 *
 * The workspace bootstrap cache (TanStack Query) is still updated for
 * lastMessagePreview on message:created — this is a transitional coupling
 * that will be removed in Phase 3 when workspace data moves to IDB.
 */
function contentHasSharedMessage(contentJson: unknown): boolean {
  if (!contentJson || typeof contentJson !== "object") return false
  const node = contentJson as { type?: unknown; content?: unknown[] }
  if (node.type === "sharedMessage") return true
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (contentHasSharedMessage(child)) return true
    }
  }
  return false
}

/** Plaintext content carried by an optimistic (self-sent) event payload, if present. */
function readPlaintextContent(
  payload: unknown
): { contentMarkdown: string; contentJson: JSONContent; attachmentRefs: AttachmentRef[] } | null {
  const p = payload as { contentMarkdown?: unknown; contentJson?: unknown; attachmentRefs?: unknown } | undefined
  if (!p || typeof p.contentMarkdown !== "string" || !p.contentJson) return null
  // The optimistic row carries the sealed attachmentRefs (key/iv/filename) so
  // the seed below can render the sender's own E2E attachments without waiting
  // for a decrypt that the seed itself would suppress.
  const attachmentRefs = Array.isArray(p.attachmentRefs) ? (p.attachmentRefs as AttachmentRef[]) : []
  return { contentMarkdown: p.contentMarkdown, contentJson: p.contentJson as JSONContent, attachmentRefs }
}

/** Whether a server event payload is E2E-sealed (ciphertext + envelope on the wire). */
function isEncryptedPayload(payload: unknown): boolean {
  const p = payload as { ciphertext?: unknown; envelope?: unknown } | undefined
  return !!p && typeof p.ciphertext === "string" && !!p.envelope
}

/**
 * The scope a stream's context rows are filed under: the stream itself plus its
 * effective root, so a thread's artifacts still surface in the root's tree feed
 * (INV-62). Falls back to the stream as its own root when its row isn't cached.
 */
async function resolveContextScope(workspaceId: string, streamId: string): Promise<ContextRowsContext> {
  const stream = await db.streams.get([workspaceId, streamId])
  return { workspaceId, streamId, rootStreamId: stream?.rootStreamId ?? streamId }
}

/**
 * Maintain the local "In this stream" rows for an event the client just applied.
 * Derived rows are `_status: "pending"` until the read endpoint seeds the
 * server's copy over the same `key`, so the panel shows an artifact the instant
 * its message lands — offline included — without a duplicate on reconcile.
 *
 * E2E events are skipped: their payload is ciphertext at rest, the server
 * projects no rows for a sealed stream, and the panel derives that view from
 * decrypted content instead.
 */
async function applyContextRowsForEvent(
  workspaceId: string,
  streamId: string,
  event: CachedEvent,
  opts?: { replaceMessageId?: string }
): Promise<void> {
  if (isEncryptedPayload(event.payload)) return
  const rows = contextItemsFromEvent(
    event,
    await resolveContextScope(workspaceId, streamId),
    await resolveMemoSourceEvents(workspaceId, streamId, event)
  )
  if (opts?.replaceMessageId) {
    await replaceContextRowsForMessage(workspaceId, opts.replaceMessageId, rows)
    return
  }
  await putLocalContextRows(rows)
}

/**
 * The `message_created` events a `memos:captured` payload cites, by message id.
 * A memo row is anchored on its source messages, not on the capture broadcast
 * (extraction is debounced, so capture time lands minutes after the landmark) —
 * `indexCapturedMemos` resolves the same way, and the two must agree or they
 * write different identity keys. Empty for every other event type.
 */
async function resolveMemoSourceEvents(
  workspaceId: string,
  streamId: string,
  event: CachedEvent
): Promise<Map<string, CachedEvent>> {
  const resolved = new Map<string, CachedEvent>()
  if (event.eventType !== "memos:captured") return resolved
  const payload = event.payload as { memos?: { sourceMessageIds?: string[] }[] } | undefined
  const wanted = new Set((payload?.memos ?? []).flatMap((memo) => memo.sourceMessageIds ?? []))
  if (wanted.size === 0) return resolved
  await db.events
    .where("[workspaceId+streamId+eventType]")
    .equals([workspaceId, streamId, "message_created"])
    .each((candidate) => {
      const messageId = (candidate.payload as { messageId?: string })?.messageId
      if (messageId && wanted.has(messageId)) resolved.set(messageId, candidate)
    })
  return resolved
}

export interface StreamSocketHandlerOptions {
  /**
   * Called after a live event was written whose sequence leaves a hole behind
   * the previously-latest persisted event — i.e. events were missed while this
   * client wasn't receiving (zombie socket, server bounce, a catch-up fetch
   * that raced live delivery). `afterSequence` is the pre-write latest, so a
   * `bootstrap?after=` fetch from it closes the hole (INV-53: overlap is safe,
   * gaps are not). When both sides carry a `broadcastSequence` the check is
   * exact (INV-61: the broadcast chain is dense for every viewer). Only the
   * transitional global-sequence fallback can report a gap that turns out to
   * be empty — the backfill is idempotent and self-quiets.
   */
  onSequenceGap?: (gap: { streamId: string; afterSequence: string }) => void
  /**
   * The engine's live write batch. The handlers' stream-scoped transactions run
   * through it, so a background stream's events commit together once per window
   * while an on-screen stream's still commit one by one as they arrive. Absent
   * → every write runs in its own transaction.
   */
  liveWrites?: LiveCommitBatch
}

/**
 * Pre-write tail-gap check: returns the catch-up cursor (latest persisted
 * global sequence) when the incoming event skips past the persisted tail,
 * null when contiguous, older-than-tail, or there is nothing to gap against.
 *
 * The comparison runs on the dense broadcast chain when both sides are
 * stamped — exact, no false positives from other viewers' command events.
 * Unstamped events (own command echoes, pre-INV-61 caches) fall back to the
 * conservative global-sequence heuristic.
 */
export function detectSequenceGap(
  tail: PersistedTail,
  incoming: Pick<StreamEvent, "sequence" | "broadcastSequence">
): string | null {
  if (tail.latestSequence === null) return null
  if (incoming.broadcastSequence != null && tail.latestBroadcastSequence != null) {
    return Number(incoming.broadcastSequence) > Number(tail.latestBroadcastSequence) + 1 ? tail.latestSequence : null
  }
  return sequenceToNum(incoming.sequence) > sequenceToNum(tail.latestSequence) + 1 ? tail.latestSequence : null
}

type SequenceGapListener = NonNullable<StreamSocketHandlerOptions["onSequenceGap"]>

function bindStreamSocketHandlers(
  socket: SyncEventSource,
  workspaceId: string,
  streamId: string,
  queryClient: QueryClient,
  sequenceGapListeners: ReadonlySet<SequenceGapListener>,
  getLiveWrites: () => LiveCommitBatch | undefined
): () => void {
  // Registrants join and leave a shared binding, so the listener set is read at
  // dispatch time, never captured at bind time.
  const wantsSequenceGap = () => sequenceGapListeners.size > 0
  const notifySequenceGap = (gap: { streamId: string; afterSequence: string }) => {
    for (const listener of [...sequenceGapListeners]) listener(gap)
  }

  const persist = (tables: Table[], write: () => Promise<void>): Promise<void> => {
    const liveWrites = getLiveWrites()
    return liveWrites ? liveWrites.persistStreamWrite(streamId, tables, write) : db.transaction("rw", tables, write)
  }

  const handleMessageCreated = async (payload: MessageEventPayload) => {
    const stopApply = getPerfCapture().time("stream.eventApply")
    try {
      // E2E payloads stay as ciphertext + envelope at rest; decryption runs on
      // demand in the render path. The wire `contentMarkdown` / `contentJson`
      // for E2E messages is the backend placeholder, so the sidebar preview
      // write below is a placeholder-by-placeholder substitution — the sidebar
      // surfaces it as the sentinel via `stream.e2eEnabled`.
      const newEvent = payload.event
      const newPayload = newEvent.payload as {
        contentJson: unknown
        clientMessageId?: string
      }
      const now = Date.now()

      // When this is the echo of a message we sent, the optimistic row still holds
      // the plaintext we just encrypted. Capture it so we can seed the decrypt
      // cache for the server event id below — otherwise the encrypted server event
      // would flash "decrypting" as the optimistic row is swapped for the sent row.
      let optimisticPlaintext: {
        contentMarkdown: string
        contentJson: JSONContent
        attachmentRefs: AttachmentRef[]
      } | null = null

      // Set when this event's sequence reveals missed events behind it; reported
      // after the transaction commits so the backfill never runs inside it.
      let gapAfterSequence: string | null = null

      getPerfCapture().count("stream.idbTransaction")
      // Read after the transaction only: the `return` it drives stays inside the
      // callback, so the write path's control flow is unchanged.
      let alreadyPersisted = false
      const stopEventTx = getPerfCapture().time("stream.eventTx")
      try {
        await persist([db.events, db.pendingMessages, db.slots], async () => {
          // A failed batch re-runs this body alone; start from a clean slate.
          alreadyPersisted = false
          gapAfterSequence = null
          // Merge the carrier's slots in the same transaction as the event. A
          // map-less carrier is a no-op; the merge is idempotent so it runs even
          // when the event already exists (heals a pre-slots row on replay).
          await writeSlotCarrier({
            database: db,
            workspaceId,
            streamId,
            carrier: payload,
            mode: "merge",
            cachedAt: now,
          })

          const existing = await db.events.get([workspaceId, newEvent.id])
          if (existing) {
            alreadyPersisted = true
            return
          }

          // Tail-gap check must read the latest BEFORE this write advances it.
          if (wantsSequenceGap()) {
            gapAfterSequence = detectSequenceGap(await getPersistedTail(workspaceId, streamId), newEvent)
          }

          // Read the optimistic row (keyed by the client id the server echoes back)
          // BEFORE writing the real event, so we can carry forward state the server
          // event doesn't itself carry.
          let carriedConversationId: string | undefined
          let optimistic: CachedEvent | undefined
          if (newPayload.clientMessageId) {
            optimistic = await db.events.get([workspaceId, newPayload.clientMessageId])
            optimisticPlaintext = readPlaintextContent(optimistic?.payload)
            // A board reply tags its optimistic event with the conversation it
            // attaches to; the server `message:created` does NOT carry that (the
            // conversation aggregate rides a separate `conversation:updated`). Carry
            // it onto the real event so the board card keeps showing the reply in the
            // window between this swap and the aggregate update — otherwise the row
            // would blink out (its id isn't in `conversation.messageIds` yet, and the
            // optimistic copy is about to be deleted). Read-side only; ignored by the
            // timeline. See `useBoardCardMessages`.
            carriedConversationId = (optimistic?.payload as { conversationId?: string } | undefined)?.conversationId
          }

          // Add the real event BEFORE deleting the optimistic one so that
          // Dexie live-query observers never see a frame with neither event.
          const eventToStore = carriedConversationId
            ? {
                ...newEvent,
                payload: { ...(newEvent.payload as Record<string, unknown>), conversationId: carriedConversationId },
              }
            : newEvent
          await db.events.put({
            ...eventToStore,
            workspaceId,
            _sequenceNum: sequenceToNum(newEvent.sequence),
            _cachedAt: now,
          })
          await resolveUnknownOptimisticAnchors(workspaceId, streamId)

          if (newPayload.clientMessageId) {
            if (optimistic) {
              await bumpLaterOptimisticAnchors(
                workspaceId,
                streamId,
                optimistic._sequenceNum,
                sequenceToNum(newEvent.sequence),
                optimistic.id
              )
            }
            await db.events.delete([workspaceId, newPayload.clientMessageId]).catch(() => {})
            await db.pendingMessages.delete(newPayload.clientMessageId).catch(() => {})
          }
        })
      } finally {
        stopEventTx()
      }
      if (alreadyPersisted) getPerfCapture().count("stream.eventDuplicate")

      if (gapAfterSequence !== null) {
        notifySequenceGap({ streamId, afterSequence: gapAfterSequence })
      }

      const stopContextRows = getPerfCapture().time("stream.contextRows")
      try {
        await applyContextRowsForEvent(workspaceId, streamId, {
          ...newEvent,
          workspaceId,
          _sequenceNum: sequenceToNum(newEvent.sequence),
          _cachedAt: now,
        })
      } finally {
        stopContextRows()
      }

      // Seed the decrypt cache so the encrypted server event renders its content
      // immediately. Only meaningful for E2E events (the wire payload carries a
      // ciphertext); for plaintext sends the render path ignores the cache.
      if (optimisticPlaintext && isEncryptedPayload(newEvent.payload)) {
        seedDecryption(newEvent.id, optimisticPlaintext)
      }

      if (!(payload.slots || payload.sharedMessages) && contentHasSharedMessage(newPayload.contentJson)) {
        // Deploy skew (D-Fallback): a share-bearing event with NEITHER map —
        // pre-hydration outbox rows / old backends — refetch so the pointer still
        // hydrates (the bootstrap apply repopulates db.slots). A legacy map is
        // data, not map-less, so it never lands here.
        await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })
        await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
      }
    } finally {
      stopApply()
    }
  }

  /**
   * A memo's card content changed. The server sends this only to streams whose
   * room may see the memo, and only for a real edit — it is the one thing that
   * may redraw a card, since nothing here loads late.
   */
  const handleMemoUpdated = async (payload: {
    workspaceId: string
    streamId: string
    memoId: string
    summary: MemoEmbedSummary
  }) => {
    await updateMemoEmbedSummary(workspaceId, streamId, payload.summary)
    await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
    // Label pages render from their own query, not db.events, and the backend
    // resolves their summaries fresh at read — an invalidation IS the repaint.
    await queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === "labels" && q.queryKey[1] === workspaceId && q.queryKey[3] === "messages",
    })
  }

  const handleMessageEdited = async (payload: MessageEventPayload) => {
    const editEvent = payload.event
    const editPayload = editEvent.payload as {
      messageId: string
      contentJson: unknown
      contentMarkdown: string
      memoEmbeds?: MemoEmbedSummary[]
    }
    // An edit re-records the message's references server-side.
    refreshUnsharedReferencesIf(queryClient, workspaceId, (r) => r.messageId === editPayload.messageId)

    const now = Date.now()
    await db.transaction("rw", [db.events, db.slots], async () => {
      await updateMessageEvent(workspaceId, streamId, editPayload.messageId, (p) => ({
        ...p,
        contentJson: editPayload.contentJson,
        contentMarkdown: editPayload.contentMarkdown,
        // The edit payload's array decides WHICH memos have cards (always
        // carried, empty included, so a removed reference loses its card).
        // Per memo, though, a `memo:updated` patch may have landed while this
        // edit event was in flight carrying the pre-update summary — the
        // strictly newer one wins so the card never repaints backwards.
        // `card_version` orders absolutely; ms `updatedAt` (which can tie on
        // two same-millisecond edits) is the fallback for summaries stored
        // before the version shipped.
        memoEmbeds: (editPayload.memoEmbeds ?? []).map((entry) => {
          const prior = (p.memoEmbeds as MemoEmbedSummary[] | undefined)?.find((x) => x.memoId === entry.memoId)
          if (!prior) return entry
          const priorIsNewer =
            prior.version !== undefined && entry.version !== undefined
              ? prior.version > entry.version
              : Date.parse(prior.updatedAt) > Date.parse(entry.updatedAt)
          return priorIsNewer ? prior : entry
        }),
        editedAt: editEvent.createdAt,
      }))
      await writeSlotCarrier({ database: db, workspaceId, streamId, carrier: payload, mode: "merge", cachedAt: now })
    })
    // Mirror onto the backfill store so an expanded card's server-fetched row
    // takes the edit too (no-op when the message isn't cached there).
    await patchConversationMessage(workspaceId, editPayload.messageId, {
      contentMarkdown: editPayload.contentMarkdown,
      editedAt: editEvent.createdAt,
    })

    // Replace, not patch: an edit can drop a link the message used to carry, so
    // the message's rows are rebuilt from the now-updated event (which still
    // holds the attachments the edit payload doesn't carry). Only when a rebuild
    // source exists — `db.events` holds a window, not the whole history, and
    // deleting without rebuilding would drop the seeded server rows of an older
    // message with nothing to write back.
    const editedEvent = await db.events
      .where("[workspaceId+streamId+eventType]")
      .equals([workspaceId, streamId, "message_created"])
      .filter((e) => (e.payload as { messageId?: string })?.messageId === editPayload.messageId)
      .first()
    if (editedEvent) {
      await applyContextRowsForEvent(workspaceId, streamId, editedEvent, { replaceMessageId: editPayload.messageId })
    }

    if (!(payload.slots || payload.sharedMessages) && contentHasSharedMessage(editPayload.contentJson)) {
      // Deploy-skew fallback — see handleMessageCreated.
      await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })
      await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
    }
  }

  const handleMessageDeleted = async (payload: MessageDeletedPayload) => {
    await updateMessageEvent(workspaceId, streamId, payload.messageId, (p) => ({
      ...p,
      deletedAt: payload.deletedAt,
    }))
    await patchConversationMessage(workspaceId, payload.messageId, { deletedAt: payload.deletedAt })

    // A deleted message holds no context rows — the server drops them in the
    // delete transaction with no separate event.
    await deleteContextRowsForMessage(workspaceId, payload.messageId)

    // Fix A2: the delete transaction marks the message's activity rows read
    // server-side with no counter event, so drop the held rows here to match.
    commitCounterMutation(queryClient, workspaceId, (s) => dropMessageActivities(s, payload.messageId))
  }

  const handleMessagesMoved = async (payload: MessagesMovedPayload) => {
    if (payload.sourceStreamId !== streamId && payload.destinationStreamId !== streamId) return

    const now = Date.now()
    await db.transaction("rw", [db.events, db.streams, db.slots], async () => {
      if (payload.sourceStreamId === streamId) {
        await db.events.bulkDelete(payload.removedEventIds.map((id) => [workspaceId, id]))
        // Append the source tombstone after the deletes so the timeline
        // shows a "moved 3 messages → thread" trace where the messages
        // used to be. The event was assigned a fresh sequence in the
        // source stream so it sorts naturally at the bottom of the
        // post-move state.
        await db.events.put({
          ...payload.sourceTombstoneEvent,
          workspaceId,
          _sequenceNum: sequenceToNum(payload.sourceTombstoneEvent.sequence),
          _cachedAt: now,
        })
        // SET replyCount + threadSummary directly from the payload (not
        // additive) so the patch is idempotent against the sibling
        // `thread:updated` event — they carry the same authoritative
        // values, and whichever arrives second just overwrites with the
        // identical result. This makes `messages:moved` self-sufficient:
        // the thread card surfaces with the right count even if
        // `thread:updated` is delayed or lost.
        await updateMessageEvent(workspaceId, streamId, payload.targetMessageId, (p) => ({
          ...p,
          threadId: payload.thread.id,
          replyCount: payload.parentReplyCount,
          threadSummary: payload.parentThreadSummary,
        }))
      }

      if (payload.destinationStreamId === streamId) {
        await putEventsBounded(
          db.events,
          payload.events.map((event) => ({
            ...event,
            workspaceId,
            _sequenceNum: sequenceToNum(event.sequence),
            _cachedAt: now,
          }))
        )
        // B3: the moved messages' pointer cards would skeleton in the
        // destination panel (cross-stream sources aren't in the local event
        // cache and this path has no D-Fallback) — merge the move's carrier
        // under the destination stream. Merge, not replace: the tombstone/
        // append semantics preserve the destination's existing rows.
        await writeSlotCarrier({ database: db, workspaceId, streamId, carrier: payload, mode: "merge", cachedAt: now })
      }

      const cachedThread = await db.streams.get([workspaceId, payload.thread.id])
      const thread = cachedThread ? mergeStreamByRevision(cachedThread, payload.thread) : payload.thread
      await db.streams.put({ ...thread, _cachedAt: now })
    })

    // Re-home the moved messages' context rows onto the thread. Gated on the
    // SOURCE (like the activity rehome below): the destination of a move is
    // usually a freshly created thread with no subscription and therefore no
    // registered handlers, so a destination gate would never fire.
    if (payload.sourceStreamId === streamId) {
      await reparentContextRows(
        workspaceId,
        payload.movedMessageIds,
        payload.destinationStreamId,
        payload.thread.rootStreamId ?? payload.thread.id
      )
    }

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      const streamExists = old.streams.some((stream) => stream.id === payload.thread.id)
      return {
        ...old,
        streams: streamExists
          ? old.streams.map((stream) =>
              stream.id === payload.thread.id
                ? { ...mergeStreamByRevision(stream, payload.thread), lastMessagePreview: stream.lastMessagePreview }
                : stream
            )
          : [...old.streams, { ...payload.thread, lastMessagePreview: null }],
      }
    })

    // Re-home held activity rows from the source stream to the destination (D4):
    // the server UPDATEs user_activity.stream_id on a move with no counter event.
    // This handler fires once per subscribed stream (source AND destination), so
    // gate on the source to apply the workspace-wide rehome exactly once. Fix A1:
    // the same gate SETs the source's latest ordinal to its post-move count so
    // the phantom unread from vacated `message_created` rows heals.
    if (payload.sourceStreamId === streamId) {
      commitCounterMutation(queryClient, workspaceId, (s) =>
        rehomeActivities(s, payload.sourceStreamId, payload.destinationStreamId, payload.movedMessageIds)
      )
      if (payload.sourceMessageOrdinal !== undefined) {
        const sourceOrdinal = payload.sourceMessageOrdinal
        commitCounterMutation(queryClient, workspaceId, (s) =>
          applyMovedSourceOrdinal(s, payload.sourceStreamId, sourceOrdinal, payload.movedMessageIds)
        )
      }
    }
  }

  const handleReactionAdded = async (payload: ReactionPayload) => {
    await applyReactionEvent(workspaceId, { ...payload, streamId }, "added")
  }

  const handleReactionRemoved = async (payload: ReactionPayload) => {
    await applyReactionEvent(workspaceId, { ...payload, streamId }, "removed")

    // Drop the held activity row this reaction produced (D4): the server deleted
    // the user_activity row without a counter event, so the derived activity/
    // mention counts fall to match the feed without a separate emit.
    commitCounterMutation(queryClient, workspaceId, (s) =>
      dropReactionActivity(s, { messageId: payload.messageId, actorId: payload.userId, emoji: payload.emoji })
    )
  }

  const handleStreamCreated = async (payload: StreamCreatedPayload) => {
    if ((payload.stream.parentStreamId ?? payload.streamId) !== streamId) return
    const stream = payload.stream
    // An aside is anchored like a thread but is never the anchor's thread:
    // writing `threadId` would hijack the thread affordance, and its stream row
    // reaches the creator's cache through the workspace layer (read-side
    // listing filters keep it out of the sidebar). Its only timeline trace is
    // the `aside:anchored` row.
    if (stream.type === StreamTypes.ASIDE) return
    const anchorId = stream.parentAnchorId
    if (!anchorId) return

    await updateEventByAnchor(workspaceId, streamId, anchorId, (p) => ({
      ...p,
      threadId: stream.id,
    }))

    await persistStreamByRevision(stream)

    queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
      if (!old) return old
      const streamExists = old.streams.some((existing) => existing.id === stream.id)
      return {
        ...old,
        streams: streamExists
          ? old.streams.map((existing) =>
              existing.id === stream.id
                ? { ...mergeStreamByRevision(existing, stream), lastMessagePreview: existing.lastMessagePreview }
                : existing
            )
          : [...old.streams, { ...stream, lastMessagePreview: null }],
      }
    })
  }

  // Live thread reply-stat patch for EVERY anchor kind. Heals the anchored row
  // (message or card) by canonical id. Payloads carry ABSOLUTE counts, so this
  // is idempotent last-write-wins (no double-increment, no flicker).
  const handleThreadUpdated = async (payload: ThreadUpdatedPayload) => {
    // Heal only the fields the patch carries: the edit path omits replyCount
    // (summary-only refresh) so it can't overwrite a concurrent create/delete's
    // authoritative count.
    await updateEventByAnchor(workspaceId, streamId, payload.anchorId, (p) => ({
      ...p,
      ...(payload.replyCount !== undefined ? { replyCount: payload.replyCount } : {}),
      ...(payload.threadSummary !== undefined ? { threadSummary: payload.threadSummary } : {}),
      threadId: payload.threadId,
    }))
    // Also keep the thread's OWN streams row fresh — `replyCount`/`lastReplyAt`
    // there feed the sidebar/quick-switcher thread rows (stream-context-row), and
    // no other handler patches them between bootstraps. No-ops when the thread row
    // isn't cached (never opened).
    const streamPatch: { replyCount?: number; lastReplyAt?: string | null } = {}
    if (payload.replyCount !== undefined) streamPatch.replyCount = payload.replyCount
    if (payload.threadSummary !== undefined) streamPatch.lastReplyAt = payload.threadSummary?.lastReplyAt ?? null
    if (Object.keys(streamPatch).length > 0) await db.streams.update([workspaceId, payload.threadId], streamPatch)
  }

  const handleAppendEvent = async (
    payload:
      | AgentSessionEventPayload
      | CommandEventPayload
      | AsideAnchoredPayload
      | MemberRemovedPayload
      | MemosCapturedPayload
      | StreamLifecycleEventPayload
      | DescriptionSetPayload
  ) => {
    const cachedEvent: CachedEvent = {
      ...payload.event,
      workspaceId,
      _sequenceNum: sequenceToNum(payload.event.sequence),
      _cachedAt: Date.now(),
    }
    // Set when this event's sequence reveals missed events behind it; reported
    // after the transaction commits so the backfill never runs inside it.
    let gapAfterSequence: string | null = null
    // Same transactional shape as handleMessageCreated: dedupe, gap-read, and
    // put must be atomic, or a concurrent append can land between the gap read
    // and this write and make the cursor lie in either direction.
    const capture = getPerfCapture()
    capture.count("stream.appendStarted")
    const stop = capture.time("stream.appendTx")
    await persist([db.events, db.pendingOperations], async () => {
      // A failed batch re-runs this body alone; start from a clean slate.
      gapAfterSequence = null
      const existing = await db.events.get([workspaceId, payload.event.id])
      if (existing) return
      // Tail-gap check must read the latest BEFORE this write advances it.
      if (wantsSequenceGap()) {
        gapAfterSequence = detectSequenceGap(await getPersistedTail(workspaceId, streamId), payload.event)
      }
      const commandClientId =
        payload.event.eventType === "command_dispatched"
          ? (payload.event.payload as { clientCommandId?: string }).clientCommandId
          : undefined
      const commandCandidate = commandClientId ? await db.events.get([workspaceId, commandClientId]) : undefined
      const optimisticCommand = commandCandidate?._status != null ? commandCandidate : undefined
      await db.events.put(cachedEvent)
      await resolveUnknownOptimisticAnchors(workspaceId, streamId)
      if (commandClientId && optimisticCommand) {
        await bumpLaterOptimisticAnchors(
          workspaceId,
          streamId,
          optimisticCommand._sequenceNum,
          sequenceToNum(payload.event.sequence),
          optimisticCommand.id
        )
        await db.events.bulkDelete([
          [workspaceId, commandClientId],
          [workspaceId, `${commandClientId}:failed`],
        ])
        const operations = await db.pendingOperations.where("type").equals("dispatch_command").toArray()
        await db.pendingOperations.bulkDelete(
          operations
            .filter((operation) => operation.payload.optimisticEventId === commandClientId)
            .map((operation) => operation.id)
        )
      }
    }).finally(stop)
    if (gapAfterSequence !== null) {
      notifySequenceGap({ streamId, afterSequence: gapAfterSequence })
    }

    // The appended rows that carry context artifacts: `memos:captured` names each
    // memo and its source messages (INV-69), `doc:created` the doc it hosts here.
    if (payload.event.eventType === "memos:captured" || payload.event.eventType === "doc:created") {
      await applyContextRowsForEvent(workspaceId, streamId, cachedEvent)
    }
    if (payload.event.eventType === "doc:moved") {
      const move = payload.event.payload as DocMovedEventPayload
      if (move.toStreamId === streamId) {
        await putMovedDocContextRows(
          contextItemsFromEvent(cachedEvent, await resolveContextScope(workspaceId, streamId))
        )
      } else {
        await dropMovedDocContextRow(workspaceId, streamId, move.docId, cachedEvent.id)
      }
    }
    if (isAgentSessionLifecycleEvent(payload.event)) {
      await reconcileAppendedAgentActivity(workspaceId, streamId, payload.event)
    }
  }

  // Call started/ended append to the timeline like any broadcast/patch event
  // (call_started is the slotted card; call_ended is the patch carrying the end
  // summary). The stream:call_started/ended events also update the active-calls
  // store, but that runs in workspace-sync (which owns the store from the
  // workspace/user-room fan-out that reaches the sidebar); here we only append
  // the row so the card renders in the timeline.
  //
  // call:participants_changed is stream-scoped and carries NO timeline row — it
  // only refreshes the live card's roster in the active-calls store.
  const handleCallParticipantsChanged = (payload: {
    workspaceId: string
    streamId: string
    callId: string
    participantCount: number
    participantUserIds: string[]
  }) => {
    updateCallParticipants(workspaceId, {
      callId: payload.callId,
      streamId: payload.streamId,
      participantCount: payload.participantCount,
      participantUserIds: payload.participantUserIds,
    })
  }

  // Delegation events append to the timeline like any broadcast/patch event,
  // and additionally refresh the authoritative list behind the "In this
  // stream" panel (statuses live in these patches, so the list query is the
  // only view that stays correct outside the loaded window). Invalidation
  // refetches only while the panel has the query mounted; otherwise it just
  // marks stale.
  const handleDelegationEvent = async (payload: Parameters<typeof handleAppendEvent>[0]) => {
    await handleAppendEvent(payload)
    await queryClient.invalidateQueries({ queryKey: delegationKeys.stream(workspaceId, streamId) })
    await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
  }

  // The card renders from the `subagent:created` payload plus the in-window
  // status patches, so the append IS the update. The two authoritative reads
  // that can't see this window — the outcomes board, and the run a deep-linked
  // thread falls back to — are invalidated alongside it (INV-53).
  const handleSubagentEvent = async (payload: Parameters<typeof handleAppendEvent>[0]) => {
    await handleAppendEvent(payload)
    await queryClient.invalidateQueries({ queryKey: subagentKeys.all })
    await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
  }

  // Follow-ups have no `fired`/`failed` event, so these two are the only live
  // signals the outcomes read gets — schedule and cancel.
  const handleFollowUpEvent = async (payload: Parameters<typeof handleAppendEvent>[0]) => {
    await handleAppendEvent(payload)
    await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
  }

  const handleLinkPreviewReady = async (payload: LinkPreviewReadyPayload) => {
    await updateMessageEvent(workspaceId, streamId, payload.messageId, (p) => ({
      ...p,
      linkPreviews: preserveBakedInAppData(payload.previews, p.linkPreviews as LinkPreviewSummary[] | undefined),
    }))
    await patchConversationMessage(workspaceId, payload.messageId, (row) => ({
      linkPreviews: preserveBakedInAppData(payload.previews, row.linkPreviews),
    }))
  }

  /**
   * A pointer-referenced source message in another stream changed (edit/
   * delete/move). The payload carries the re-hydrated entry — merge it into the
   * slot store so the pointer card updates in place, no refetch.
   */
  const handlePointerInvalidated = async (payload: {
    workspaceId: string
    targetStreamId: string
    sourceMessageId: string
    slots?: SlotMap
    /** TEMPORARY legacy bare-key map (D8 removal). */
    sharedMessages?: Record<string, SharedMessageSlot>
  }) => {
    if (payload.targetStreamId !== streamId) return
    // A grant from the author's other device arrives only as this invalidation.
    refreshUnsharedReferencesIf(queryClient, workspaceId, (r) => r.sourceMessageId === payload.sourceMessageId)
    if (payload.slots || payload.sharedMessages) {
      await writeSlotCarrier({
        database: db,
        workspaceId,
        streamId,
        carrier: payload,
        mode: "merge",
        cachedAt: Date.now(),
      })
      return
    }
    // Deploy-skew fallback — see handleMessageCreated.
    await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })
    await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
  }

  // Bot runtime presence updates fan out to every stream room the bot is a
  // member of. Patch the cached bootstrap so any open scratchpad showing the
  // status strip re-renders without a refetch.
  //
  // `lastSeenAt` is intentionally excluded from the equality check — Pi runtimes
  // touch presence on every poll/step (multiple times per second during active
  // sessions), but the UI only renders `status`, `statusText`, and
  // `displayName`. Including `lastSeenAt` here forced the bootstrap cache to
  // patch on every heartbeat, which cascaded into a full StreamContent
  // re-render (and the heavy composer subtree with it) and made typing on
  // mobile feel laggy whenever a bot was active.
  const handleBotRuntimePresence = (payload: {
    workspaceId: string
    streamId: string
    botId: string
    presence: BotRuntimePresenceSummary | null
  }) => {
    // The stream's effective command set follows runtime liveness: a runtime
    // coming online adds its session-control commands (/stop, /model…),
    // one going away removes them. `commands` was computed server-side at
    // bootstrap time, so on a liveness edge refresh it — otherwise a scratchpad
    // opened before its agent connected keeps an empty slash menu until the
    // next full bootstrap. Available↔busy flips (every turn) don't change the
    // set and must not trigger refetches.
    let commandsAffected = false
    queryClient.setQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId), (old) => {
      if (!old) return old
      const current = old.botRuntimePresence ?? {}
      const previous = current[payload.botId] ?? null
      const next = payload.presence
      if (
        previous?.status === next?.status &&
        previous?.statusText === next?.statusText &&
        previous?.displayName === next?.displayName &&
        previous?.acceptingInvocations === next?.acceptingInvocations &&
        previous?.runtimeKind === next?.runtimeKind &&
        previous?.instanceId === next?.instanceId
      ) {
        return old
      }
      commandsAffected = commandsLive(previous) !== commandsLive(next) || previous?.instanceId !== next?.instanceId
      return {
        ...old,
        botRuntimePresence: { ...current, [payload.botId]: next },
      }
    })
    if (commandsAffected) void refreshStreamCommands()
  }

  const refreshStreamCommands = async () => {
    try {
      const commands = await commandsApi.listForStream(workspaceId, streamId)
      queryClient.setQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId), (old) =>
        old ? { ...old, commands } : old
      )
      // Composers off the bootstrap path (the conversation panel, board cards)
      // read the fetched query, not the bootstrap — write both or a runtime
      // coming online never reaches the palette there.
      queryClient.setQueryData(commandKeys.forStream(workspaceId, streamId), commands)
    } catch {
      // Best-effort freshness — the next bootstrap converges the command set.
    }
  }

  // Handlers stamp this workspace's id onto every row they write, and a copied
  // stream shares its id across workspaces, so another workspace's payload must
  // never reach them.
  const cleanups: Array<() => void> = []
  const on = <P extends { workspaceId: string }>(event: string, handler: (payload: P) => unknown) => {
    const guarded = (payload: P) => (payload.workspaceId === workspaceId ? handler(payload) : undefined)
    socket.on(event, guarded)
    cleanups.push(() => socket.off(event, guarded))
  }
  const onStream = <P extends { workspaceId: string; streamId: string }>(
    event: string,
    handler: (payload: P) => unknown
  ) => {
    cleanups.push(
      routeStreamEvent(socket, event, streamId, (payload) =>
        payload.workspaceId === workspaceId ? handler(payload as P) : undefined
      )
    )
  }
  // A handler writing this stream's rows outside `persist` first lets its
  // deferred writes land, or an edit, reaction or move would miss a message
  // still waiting in the window.
  const afterDeferredWrites =
    <P>(handler: (payload: P) => Promise<void>) =>
    (payload: P): Promise<void> => {
      const pending = getLiveWrites()?.settle(streamId)
      return pending ? pending.then(() => handler(payload)) : handler(payload)
    }

  onStream("message:created", handleMessageCreated)
  onStream("message:edited", afterDeferredWrites(handleMessageEdited))
  onStream("memo:updated", afterDeferredWrites(handleMemoUpdated))
  onStream("message:deleted", afterDeferredWrites(handleMessageDeleted))
  on("messages:moved", afterDeferredWrites(handleMessagesMoved))
  onStream("reaction:added", afterDeferredWrites(handleReactionAdded))
  onStream("reaction:removed", afterDeferredWrites(handleReactionRemoved))
  on("stream:created", afterDeferredWrites(handleStreamCreated))
  onStream("thread:updated", afterDeferredWrites(handleThreadUpdated))
  onStream("stream:member_joined", handleAppendEvent)
  onStream("stream:member_added", handleAppendEvent)
  onStream("stream:member_removed", handleAppendEvent)
  onStream("command:dispatched", handleAppendEvent)
  onStream("command:completed", handleAppendEvent)
  onStream("command:failed", handleAppendEvent)
  onStream("command:progress", handleAppendEvent)
  onStream("stream:aside_anchored", handleAppendEvent)
  onStream("stream:doc_created", handleAppendEvent)
  onStream("stream:doc_moved", handleAppendEvent)
  onStream("stream:doc_activity", handleAppendEvent)
  onStream("agent_session:started", handleAppendEvent)
  onStream("agent_session:completed", handleAppendEvent)
  onStream("agent_session:failed", handleAppendEvent)
  onStream("agent_session:interrupted", handleAppendEvent)
  onStream("agent_session:deleted", handleAppendEvent)
  onStream("stream:memos_captured", handleAppendEvent)
  onStream("stream:agent_follow_up_scheduled", handleFollowUpEvent)
  onStream("stream:agent_follow_up_cancelled", handleFollowUpEvent)
  onStream("stream:delegation_created", handleDelegationEvent)
  onStream("stream:delegation_status_changed", handleDelegationEvent)
  onStream("stream:subagent_created", handleSubagentEvent)
  onStream("stream:subagent_status_changed", handleSubagentEvent)
  // Bot-access request/resolution rows append to the timeline like any other
  // broadcast/patch event; there is no list hook behind them (the card renders
  // from the payload snapshot + the in-window status patch), so a plain append
  // is all that's needed.
  onStream("stream:bot_access_requested", handleAppendEvent)
  onStream("stream:bot_access_status_changed", handleAppendEvent)
  onStream("stream:decision_requested", handleAppendEvent)
  onStream("stream:decision_resolved", handleAppendEvent)
  onStream("stream:brief_updated", handleAppendEvent)
  onStream("stream:call_started", handleAppendEvent)
  onStream("stream:call_ended", handleAppendEvent)
  onStream("call:participants_changed", handleCallParticipantsChanged)
  onStream("stream:archived", handleAppendEvent)
  onStream("stream:unarchived", handleAppendEvent)
  onStream("stream:description_set", handleAppendEvent)
  onStream("link_preview:ready", afterDeferredWrites(handleLinkPreviewReady))
  on("pointer:invalidated", afterDeferredWrites(handlePointerInvalidated))
  onStream("bot_runtime:presence", handleBotRuntimePresence)

  return () => {
    for (const cleanup of cleanups) cleanup()
  }
}

interface StreamRegistrationEntry {
  refCount: number
  cleanup: () => void
  sequenceGapListeners: Set<SequenceGapListener>
  signature: { workspaceId: string; queryClient: QueryClient }
  /** Outside the signature: a registrant without a batch (a draft panel's
   *  hook mounted before the engine) shares the binding, and the first batch
   *  any registrant brings serves it. */
  liveWrites: LiveCommitBatch | undefined
}

// INV-9 exception: the whole point is one handler set shared by every
// registrant for a key, so the registry cannot live in a component or an
// engine instance — either would be per-registrant. Keyed by event source in a
// WeakMap so a dead gate or socket takes its entries with it.
const streamRegistrations = new WeakMap<SyncEventSource, Map<string, StreamRegistrationEntry>>()

type StreamEventRoute = (payload: { workspaceId: string; streamId: string }) => unknown

interface StreamEventRouter {
  listener: (payload: { workspaceId: string; streamId?: string } | undefined) => unknown
  routes: Map<string, StreamEventRoute>
}

// Same INV-9 exception as `streamRegistrations`: one listener per (source, event) routes by `streamId`, so an event
// costs one handler call however many streams are registered. Per-stream listeners each ran and returned early,
// which under agent load meant ~13 calls per `bot_runtime:presence` frame.
const streamEventRouters = new WeakMap<SyncEventSource, Map<string, StreamEventRouter>>()

function routeStreamEvent(
  source: SyncEventSource,
  event: string,
  streamId: string,
  route: StreamEventRoute
): () => void {
  let byEvent = streamEventRouters.get(source)
  if (!byEvent) {
    byEvent = new Map()
    streamEventRouters.set(source, byEvent)
  }
  let router = byEvent.get(event)
  if (!router) {
    const routes = new Map<string, StreamEventRoute>()
    const created: StreamEventRouter = {
      routes,
      listener: (payload) => {
        const target = payload?.streamId === undefined ? undefined : routes.get(payload.streamId)
        return target?.(payload as { workspaceId: string; streamId: string })
      },
    }
    router = created
    byEvent.set(event, created)
    source.on(event, created.listener)
  }
  const owner = router
  owner.routes.set(streamId, route)
  return () => {
    if (owner.routes.get(streamId) !== route) return
    owner.routes.delete(streamId)
    if (owner.routes.size > 0) return
    source.off(event, owner.listener)
    if (byEvent.get(event) === owner) byEvent.delete(event)
  }
}

function describeSignatureConflicts(
  existing: StreamRegistrationEntry["signature"],
  next: StreamRegistrationEntry["signature"]
): string[] {
  const conflicts: string[] = []
  if (existing.workspaceId !== next.workspaceId) {
    conflicts.push(`workspaceId: existing ${existing.workspaceId}, new ${next.workspaceId}`)
  }
  if (existing.queryClient !== next.queryClient) {
    conflicts.push("queryClient: a different QueryClient instance")
  }
  return conflicts
}

/**
 * Registers the stream handler set, sharing one binding per
 * `(eventSource, streamId)`. The open stream is registered twice — once per
 * membership by the SyncEngine, once by `useStreamSocket` — through the same
 * event gate, so without sharing every handler runs twice for every event on
 * that stream.
 */
export function registerStreamSocketHandlers(
  socket: SyncEventSource,
  workspaceId: string,
  streamId: string,
  queryClient: QueryClient,
  options?: StreamSocketHandlerOptions
): () => void {
  const onSequenceGap = options?.onSequenceGap
  // A fresh wrapper per registration: two registrants may pass the same
  // function reference, and a release must remove only its own listener.
  const listener: SequenceGapListener | null = onSequenceGap ? (gap) => onSequenceGap(gap) : null

  const signature = { workspaceId, queryClient }
  let byStream = streamRegistrations.get(socket)
  if (!byStream) {
    byStream = new Map()
    streamRegistrations.set(socket, byStream)
  }

  let entry = byStream.get(streamId)
  if (entry) {
    const conflicts = describeSignatureConflicts(entry.signature, signature)
    if (conflicts.length > 0) {
      throw new Error(
        `registerStreamSocketHandlers: conflicting wiring for stream ${streamId} on one event source — ` +
          `${conflicts.join("; ")}. ` +
          `A shared registration serves the first registrant's wiring; register against a distinct event source instead.`
      )
    }
    entry.refCount += 1
    if (listener) entry.sequenceGapListeners.add(listener)
    entry.liveWrites ??= options?.liveWrites
  } else {
    const sequenceGapListeners = new Set<SequenceGapListener>(listener ? [listener] : [])
    const created: StreamRegistrationEntry = {
      refCount: 1,
      cleanup: () => {},
      sequenceGapListeners,
      signature,
      liveWrites: options?.liveWrites,
    }
    created.cleanup = bindStreamSocketHandlers(
      socket,
      workspaceId,
      streamId,
      queryClient,
      sequenceGapListeners,
      () => created.liveWrites
    )
    entry = created
    byStream.set(streamId, entry)
  }

  const held = entry
  // React StrictMode runs an effect's teardown twice; a second decrement would
  // unbind a stream another holder is still using.
  let released = false
  return () => {
    if (released) return
    released = true
    if (listener) held.sequenceGapListeners.delete(listener)
    held.refCount -= 1
    if (held.refCount > 0) return
    held.cleanup()
    const live = streamRegistrations.get(socket)
    if (live?.get(streamId) === held) live.delete(streamId)
  }
}
