import { activityKeys } from "@/hooks/use-activity"
import { db, getActiveDb, sequenceToNum, type CachedEvent, type ThreaDatabase, type AccountWriteContext } from "@/db"
import { mergeStreamByRevision, persistStreamByRevision, withStreamRevisions } from "@/lib/title-merge"
import { getAccountGeneration, isNoOpRewrite, putEventsBounded } from "@/db/event-writes"
import {
  StreamTypes,
  THREAD_ANCHORABLE_EVENT_TYPES,
  type Activity,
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
import { detectSequenceGap, type PersistedTail } from "./contiguity"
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
  isReactionActivity,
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

export interface CachedStreamBootstrap extends StreamBootstrap {
  windowVersion: number
  windowFloor: string | null
}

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

async function cleanupStaleOptimisticEvents(
  workspaceId: string,
  streamId: string,
  database: ThreaDatabase,
  fetchStartedAt?: number
): Promise<void> {
  const db = database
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
      const sequence = BigInt(event.sequence)
      return sequence >= bootstrapWindowFloor && sequence <= bootstrapWindowCeiling
    })
    .toArray()

  for (const staleEvent of staleWindowEvents) {
    await db.events.delete([workspaceId, staleEvent.id])
  }
}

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
    const snapshotMs = bootstrap.snapshotAt ? Date.parse(bootstrap.snapshotAt) : null
    const pendingReactions = await readPendingReactions(db, workspaceId)
    const existingRows = await db.events.bulkGet(bootstrap.events.map((e) => [workspaceId, e.id]))
    const existingById = new Map(
      existingRows.filter((row): row is NonNullable<typeof row> => row != null).map((row) => [row.id, row] as const)
    )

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
        continue
      }
      const merged = withPendingReactions(
        {
          ...base,
          payload: {
            ...(existing.payload as Record<string, unknown>),
            ...(e.payload as Record<string, unknown>),
          },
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

  const stream = preserveDmDisplayName(bootstrap.stream)
  const cachedStream = await db.streams.get([workspaceId, stream.id])
  if (preserveExistingStream && cachedStream) return undefined
  const preservedReadState = await persistBootstrapReadState(workspaceId, streamId, bootstrap, now, fetchStartedAt, db)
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
  fetchStartedAt?: number
  queryClient?: QueryClient
}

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

interface MessageEventPayload {
  workspaceId: string
  streamId: string
  event: StreamEvent
  slots?: SlotMap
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
  slots?: SlotMap
  sharedMessages?: Record<string, SharedMessageSlot>
  sourceTombstoneEvent: StreamEvent
  parentReplyCount: number
  parentThreadSummary: ThreadSummary | null
  sourceMessageOrdinal?: number
}

interface ReactionPayload {
  workspaceId: string
  streamId: string
  messageId: string
  emoji: string
  userId: string
  sequence?: string
}

export interface StreamCreatedPayload {
  workspaceId: string
  streamId: string
  stream: Stream
}

export interface ThreadUpdatedPayload {
  workspaceId: string
  streamId: string
  parentStreamId: string
  anchorId: string
  threadId: string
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

export function preserveBakedInAppData(
  incoming: LinkPreviewSummary[],
  existing: LinkPreviewSummary[] | undefined
): LinkPreviewSummary[] {
  const baked = new Map(existing?.filter((p) => p.inAppData).map((p) => [p.id, p.inAppData]))
  if (baked.size === 0) return incoming
  return incoming.map((p) => (p.inAppData || !baked.has(p.id) ? p : { ...p, inAppData: baked.get(p.id) }))
}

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
      event.payload = { ...payload, memoEmbeds: replaceMemoEmbed(payload.memoEmbeds ?? [], summary) }
      const now = Date.now()
      event._cachedAt = now
      event._patchedAt = now
    })
  await db.conversationMessages
    .where("workspaceId")
    .equals(workspaceId)
    .filter((row) => row.memoEmbeds?.some((entry) => entry.memoId === summary.memoId) ?? false)
    .modify((row) => {
      row.memoEmbeds = replaceMemoEmbed(row.memoEmbeds ?? [], summary)
      row._cachedAt = Date.now()
    })
}

function replaceMemoEmbed(embeds: MemoEmbedSummary[], summary: MemoEmbedSummary): MemoEmbedSummary[] {
  return embeds.map((entry) => (entry.memoId === summary.memoId ? summary : entry))
}

function mergeEditedMemoEmbeds(
  prior: MemoEmbedSummary[] | undefined,
  edited: MemoEmbedSummary[] | undefined
): MemoEmbedSummary[] {
  return (edited ?? []).map((entry) => {
    const match = prior?.find((x) => x.memoId === entry.memoId)
    if (!match) return entry
    const priorIsNewer =
      match.version !== undefined && entry.version !== undefined
        ? match.version > entry.version
        : Date.parse(match.updatedAt) > Date.parse(entry.updatedAt)
    return priorIsNewer ? match : entry
  })
}

export async function updateMessageEvent(
  workspaceId: string,
  streamId: string,
  messageId: string,
  updater: (payload: Record<string, unknown>) => Record<string, unknown> | null,
  database: ThreaDatabase = getActiveDb()
): Promise<boolean> {
  let patched = false
  const patch = (event: CachedEvent): false | void => {
    patched = true
    const updatedPayload = updater(event.payload as Record<string, unknown>)
    if (updatedPayload === null) return false
    const now = Date.now()
    event.payload = updatedPayload
    event._cachedAt = now
    event._patchedAt = now
  }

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

async function applyReaction(
  workspaceId: string,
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

const appliedReactionSequences = new Map<string, bigint>()
const MAX_APPLIED_REACTION_SEQUENCES = 2000

function rememberReactionSequence(key: string, sequence: bigint): void {
  appliedReactionSequences.delete(key)
  appliedReactionSequences.set(key, sequence)
  if (appliedReactionSequences.size <= MAX_APPLIED_REACTION_SEQUENCES) return
  const oldest = appliedReactionSequences.keys().next().value
  if (oldest !== undefined) appliedReactionSequences.delete(oldest)
}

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

export async function setParentThreadId(
  workspaceId: string,
  parentStreamId: string,
  anchorId: string,
  threadId: string,
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await updateEventByAnchor(workspaceId, parentStreamId, anchorId, (p) => ({ ...p, threadId }), database)
}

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

function readPlaintextContent(
  payload: unknown
): { contentMarkdown: string; contentJson: JSONContent; attachmentRefs: AttachmentRef[] } | null {
  const p = payload as { contentMarkdown?: unknown; contentJson?: unknown; attachmentRefs?: unknown } | undefined
  if (!p || typeof p.contentMarkdown !== "string" || !p.contentJson) return null
  const attachmentRefs = Array.isArray(p.attachmentRefs) ? (p.attachmentRefs as AttachmentRef[]) : []
  return { contentMarkdown: p.contentMarkdown, contentJson: p.contentJson as JSONContent, attachmentRefs }
}

function isEncryptedPayload(payload: unknown): boolean {
  const p = payload as { ciphertext?: unknown; envelope?: unknown } | undefined
  return !!p && typeof p.ciphertext === "string" && !!p.envelope
}

async function resolveContextScope(workspaceId: string, streamId: string): Promise<ContextRowsContext> {
  const stream = await db.streams.get([workspaceId, streamId])
  return { workspaceId, streamId, rootStreamId: stream?.rootStreamId ?? streamId }
}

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
  onSequenceGap?: (gap: { streamId: string; afterSequence: string }) => void
  liveWrites?: LiveCommitBatch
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
      const newEvent = payload.event
      const newPayload = newEvent.payload as {
        contentJson: unknown
        clientMessageId?: string
      }
      const now = Date.now()

      let optimisticPlaintext: {
        contentMarkdown: string
        contentJson: JSONContent
        attachmentRefs: AttachmentRef[]
      } | null = null

      let gapAfterSequence: string | null = null

      getPerfCapture().count("stream.idbTransaction")
      let alreadyPersisted = false
      const stopEventTx = getPerfCapture().time("stream.eventTx")
      try {
        await persist([db.events, db.pendingMessages, db.slots], async () => {
          alreadyPersisted = false
          gapAfterSequence = null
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

          if (wantsSequenceGap()) {
            gapAfterSequence = detectSequenceGap(await getPersistedTail(workspaceId, streamId), newEvent)
          }

          let carriedConversationId: string | undefined
          let optimistic: CachedEvent | undefined
          if (newPayload.clientMessageId) {
            optimistic = await db.events.get([workspaceId, newPayload.clientMessageId])
            optimisticPlaintext = readPlaintextContent(optimistic?.payload)
            carriedConversationId = (optimistic?.payload as { conversationId?: string } | undefined)?.conversationId
          }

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

      if (optimisticPlaintext && isEncryptedPayload(newEvent.payload)) {
        seedDecryption(newEvent.id, optimisticPlaintext)
      }

      if (!(payload.slots || payload.sharedMessages) && contentHasSharedMessage(newPayload.contentJson)) {
        await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })
        await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
      }
    } finally {
      stopApply()
    }
  }

  const handleMemoUpdated = async (payload: {
    workspaceId: string
    streamId: string
    memoId: string
    summary: MemoEmbedSummary
  }) => {
    await updateMemoEmbedSummary(workspaceId, streamId, payload.summary)
    await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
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
    refreshUnsharedReferencesIf(queryClient, workspaceId, (r) => r.messageId === editPayload.messageId)

    const now = Date.now()
    await db.transaction("rw", [db.events, db.slots], async () => {
      await updateMessageEvent(workspaceId, streamId, editPayload.messageId, (p) => ({
        ...p,
        contentJson: editPayload.contentJson,
        contentMarkdown: editPayload.contentMarkdown,
        memoEmbeds: mergeEditedMemoEmbeds(p.memoEmbeds as MemoEmbedSummary[] | undefined, editPayload.memoEmbeds),
        editedAt: editEvent.createdAt,
      }))
      await writeSlotCarrier({ database: db, workspaceId, streamId, carrier: payload, mode: "merge", cachedAt: now })
    })
    await patchConversationMessage(workspaceId, editPayload.messageId, (row) => ({
      contentMarkdown: editPayload.contentMarkdown,
      editedAt: editEvent.createdAt,
      ...(editPayload.memoEmbeds ? { memoEmbeds: mergeEditedMemoEmbeds(row.memoEmbeds, editPayload.memoEmbeds) } : {}),
    }))

    const editedEvent = await db.events
      .where("[workspaceId+streamId+eventType]")
      .equals([workspaceId, streamId, "message_created"])
      .filter((e) => (e.payload as { messageId?: string })?.messageId === editPayload.messageId)
      .first()
    if (editedEvent) {
      await applyContextRowsForEvent(workspaceId, streamId, editedEvent, { replaceMessageId: editPayload.messageId })
    }

    if (!(payload.slots || payload.sharedMessages) && contentHasSharedMessage(editPayload.contentJson)) {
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

    await deleteContextRowsForMessage(workspaceId, payload.messageId)

    commitCounterMutation(queryClient, workspaceId, (s) => dropMessageActivities(s, payload.messageId))
  }

  const handleMessagesMoved = async (payload: MessagesMovedPayload) => {
    if (payload.sourceStreamId !== streamId && payload.destinationStreamId !== streamId) return

    const now = Date.now()
    await db.transaction("rw", [db.events, db.streams, db.slots], async () => {
      if (payload.sourceStreamId === streamId) {
        await db.events.bulkDelete(payload.removedEventIds.map((id) => [workspaceId, id]))
        await db.events.put({
          ...payload.sourceTombstoneEvent,
          workspaceId,
          _sequenceNum: sequenceToNum(payload.sourceTombstoneEvent.sequence),
          _cachedAt: now,
        })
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
        await writeSlotCarrier({ database: db, workspaceId, streamId, carrier: payload, mode: "merge", cachedAt: now })
      }

      const cachedThread = await db.streams.get([workspaceId, payload.thread.id])
      const thread = cachedThread ? mergeStreamByRevision(cachedThread, payload.thread) : payload.thread
      await db.streams.put({ ...thread, _cachedAt: now })
    })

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

    const match = { messageId: payload.messageId, actorId: payload.userId, emoji: payload.emoji }
    commitCounterMutation(queryClient, workspaceId, (s) => dropReactionActivity(s, match))
    queryClient.setQueriesData<Activity[]>({ queryKey: activityKeys.list(workspaceId) }, (old) =>
      old?.filter((a) => !isReactionActivity(a, match))
    )
  }

  const handleStreamCreated = async (payload: StreamCreatedPayload) => {
    if ((payload.stream.parentStreamId ?? payload.streamId) !== streamId) return
    const stream = payload.stream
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

  const handleThreadUpdated = async (payload: ThreadUpdatedPayload) => {
    await updateEventByAnchor(workspaceId, streamId, payload.anchorId, (p) => ({
      ...p,
      ...(payload.replyCount !== undefined ? { replyCount: payload.replyCount } : {}),
      ...(payload.threadSummary !== undefined ? { threadSummary: payload.threadSummary } : {}),
      threadId: payload.threadId,
    }))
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
    let gapAfterSequence: string | null = null
    const capture = getPerfCapture()
    capture.count("stream.appendStarted")
    const stop = capture.time("stream.appendTx")
    await persist([db.events, db.pendingOperations], async () => {
      gapAfterSequence = null
      const existing = await db.events.get([workspaceId, payload.event.id])
      if (existing) return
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

  const handleDelegationEvent = async (payload: Parameters<typeof handleAppendEvent>[0]) => {
    await handleAppendEvent(payload)
    await queryClient.invalidateQueries({ queryKey: delegationKeys.stream(workspaceId, streamId) })
    await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
  }

  const handleSubagentEvent = async (payload: Parameters<typeof handleAppendEvent>[0]) => {
    await handleAppendEvent(payload)
    await queryClient.invalidateQueries({ queryKey: subagentKeys.all })
    await queryClient.invalidateQueries({ queryKey: agentOutcomeKeys.all })
  }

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

  const handlePointerInvalidated = async (payload: {
    workspaceId: string
    targetStreamId: string
    sourceMessageId: string
    slots?: SlotMap
    sharedMessages?: Record<string, SharedMessageSlot>
  }) => {
    if (payload.targetStreamId !== streamId) return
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
    await queryClient.invalidateQueries({ queryKey: streamKeys.bootstrap(workspaceId, streamId) })
    await queryClient.invalidateQueries({ queryKey: streamKeys.events(workspaceId, streamId) })
  }

  const handleBotRuntimePresence = (payload: {
    workspaceId: string
    streamId: string
    botId: string
    presence: BotRuntimePresenceSummary | null
  }) => {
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
        previous?.instanceId === next?.instanceId &&
        previous?.currentModel === next?.currentModel &&
        previous?.currentThinkingLevel === next?.currentThinkingLevel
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
      queryClient.setQueryData(commandKeys.forStream(workspaceId, streamId), commands)
    } catch {}
  }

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
  liveWrites: LiveCommitBatch | undefined
}

const streamRegistrations = new WeakMap<SyncEventSource, Map<string, StreamRegistrationEntry>>()

type StreamEventRoute = (payload: { workspaceId: string; streamId: string }) => unknown

interface StreamEventRouter {
  listener: (payload: { workspaceId: string; streamId?: string } | undefined) => unknown
  routes: Map<string, StreamEventRoute>
}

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

export function registerStreamSocketHandlers(
  socket: SyncEventSource,
  workspaceId: string,
  streamId: string,
  queryClient: QueryClient,
  options?: StreamSocketHandlerOptions
): () => void {
  const onSequenceGap = options?.onSequenceGap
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
