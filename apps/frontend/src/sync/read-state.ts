import type { QueryClient } from "@tanstack/react-query"
import type {
  StreamBootstrap,
  StreamReadFrontier,
  StreamReadFrontierSnapshot,
  WorkspaceBootstrap,
} from "@threahq/types"
import { db, getActiveDb, type CachedStreamReadState, type ThreaDatabase } from "@/db"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { streamKeys } from "@/hooks/use-streams"
import { applyStreamReadMessages, applyStreamsReadAllOrdinals, dropMessageActivities } from "./unread-counters"
import { applyCountersToCache, putCountersIdb, type CounterMutator } from "./catch-up-batch"
import { effectiveFreshness } from "./bootstrap-diff"

export async function putReadStateIdb(
  workspaceId: string,
  streamId: string,
  fields: StreamReadFrontier,
  now = Date.now(),
  database: ThreaDatabase = getActiveDb()
): Promise<void> {
  await database.streamReadState.put({
    id: `${workspaceId}:${streamId}`,
    workspaceId,
    streamId,
    lastReadEventId: fields.lastReadEventId,
    lastReadSequence: fields.lastReadSequence,
    lastReadAt: fields.lastReadAt,
    _cachedAt: now,
  })
}

export function toStreamReadFrontier(row: CachedStreamReadState): StreamReadFrontier {
  return {
    lastReadEventId: row.lastReadEventId,
    lastReadSequence: row.lastReadSequence,
    lastReadAt: row.lastReadAt,
  }
}

export async function readStateTouchedSince(workspaceId: string, streamId: string, since: number): Promise<boolean> {
  const row = await db.streamReadState.get(`${workspaceId}:${streamId}`)
  if (row === undefined) return false
  return effectiveFreshness(workspaceId, "streamReadState", row.id, row._cachedAt) >= since
}

export async function putReadStateIdbIfUntouchedSince(
  workspaceId: string,
  streamId: string,
  fields: StreamReadFrontier,
  since: number,
  now = Date.now()
): Promise<boolean> {
  return db.transaction("rw", [db.streamReadState], async () => {
    if (await readStateTouchedSince(workspaceId, streamId, since)) return false
    await putReadStateIdb(workspaceId, streamId, fields, now)
    return true
  })
}

export function mergeReadStateIntoBootstrapCache(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string,
  fields: StreamReadFrontier
): void {
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old) return old
    return {
      ...old,
      streamReadState: { ...(old.streamReadState ?? {}), [streamId]: fields },
    }
  })
}

export interface ReadStateSnapshot {
  streamId: string
  readMessageIds: string[]
  lastReadEventId: string | null
  lastReadSequence: string
  lastReadOrdinal: number
  markedMessageIds?: string[]
}

export function snapshotCounterMutator(snapshot: ReadStateSnapshot): CounterMutator {
  return (state) => {
    let next = applyStreamReadMessages(state, snapshot.streamId, {
      readMessageIds: snapshot.readMessageIds,
      lastReadOrdinal: snapshot.lastReadOrdinal,
    })
    for (const messageId of snapshot.markedMessageIds ?? []) {
      next = dropMessageActivities(next, messageId)
    }
    return next
  }
}

function mirrorSnapshotToCache(queryClient: QueryClient, workspaceId: string, snapshot: ReadStateSnapshot): void {
  const frontier: StreamReadFrontier = {
    lastReadEventId: snapshot.lastReadEventId,
    lastReadSequence: snapshot.lastReadSequence,
    lastReadAt: new Date().toISOString(),
  }

  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old) return old
    return {
      ...old,
      streamReadState: { ...(old.streamReadState ?? {}), [snapshot.streamId]: frontier },
    }
  })

  queryClient.setQueryData<StreamBootstrap | undefined>(streamKeys.bootstrap(workspaceId, snapshot.streamId), (old) => {
    if (!old) return old
    return { ...old, readState: frontier }
  })
}

async function writeSnapshotWatermarkIdb(workspaceId: string, snapshot: ReadStateSnapshot): Promise<void> {
  await putReadStateIdb(
    workspaceId,
    snapshot.streamId,
    {
      lastReadEventId: snapshot.lastReadEventId,
      lastReadSequence: snapshot.lastReadSequence,
      lastReadAt: new Date().toISOString(),
    },
    Date.now()
  )
}

export function commitReadStateSnapshot(
  queryClient: QueryClient,
  workspaceId: string,
  snapshot: ReadStateSnapshot,
  commitCounter: (mutate: CounterMutator) => void
): void {
  mirrorSnapshotToCache(queryClient, workspaceId, snapshot)
  commitCounter(snapshotCounterMutator(snapshot))
  void db.transaction("rw", [db.streamReadState], () => writeSnapshotWatermarkIdb(workspaceId, snapshot))
}

export async function applyReadStateSnapshotsIdb(
  workspaceId: string,
  snapshots: ReadStateSnapshot[],
  startedAt?: number
): Promise<void> {
  if (snapshots.length === 0) return
  await db.transaction("rw", [db.unreadState, db.streamReadState], async () => {
    let effective = snapshots
    if (startedAt !== undefined) {
      effective = []
      for (const snapshot of snapshots) {
        if (await readStateTouchedSince(workspaceId, snapshot.streamId, startedAt)) continue
        effective.push(snapshot)
      }
      if (effective.length === 0) return
    }
    const mutators = effective.map(snapshotCounterMutator)
    await putCountersIdb(workspaceId, mutators)
    for (const snapshot of effective) {
      await writeSnapshotWatermarkIdb(workspaceId, snapshot)
    }
  })
}

export interface ResolvedReadAllFrontier {
  streamId: string
  frontier: StreamReadFrontier
}

function frontierSequence(frontier: StreamReadFrontier): bigint | null {
  return frontier.lastReadSequence != null ? BigInt(frontier.lastReadSequence) : null
}

export async function resolveReadAllFrontiers(
  queryClient: QueryClient,
  workspaceId: string,
  frontiers: StreamReadFrontierSnapshot[] | undefined
): Promise<ResolvedReadAllFrontier[]> {
  if (!frontiers || frontiers.length === 0) return []

  const now = new Date().toISOString()
  const workspaceMap =
    queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))?.streamReadState ?? {}

  const idbRows = await db.streamReadState.bulkGet(frontiers.map((snapshot) => `${workspaceId}:${snapshot.streamId}`))
  const resolved: ResolvedReadAllFrontier[] = []
  for (const [index, snapshot] of frontiers.entries()) {
    const candidates: StreamReadFrontier[] = []
    const idbRow = idbRows[index]
    if (idbRow) {
      candidates.push({
        lastReadEventId: idbRow.lastReadEventId,
        lastReadSequence: idbRow.lastReadSequence,
        lastReadAt: idbRow.lastReadAt,
      })
    }
    const perStream = queryClient.getQueryData<StreamBootstrap | undefined>(
      streamKeys.bootstrap(workspaceId, snapshot.streamId)
    )?.readState
    if (perStream) candidates.push(perStream)
    const workspaceFrontier = workspaceMap[snapshot.streamId]
    if (workspaceFrontier) candidates.push(workspaceFrontier)
    candidates.push({
      lastReadEventId: snapshot.lastReadEventId,
      lastReadSequence: snapshot.lastReadSequence,
      lastReadAt: snapshot.lastReadAt ?? now,
    })

    let canonical = candidates[0]
    let canonicalSeq = frontierSequence(canonical)
    for (const candidate of candidates.slice(1)) {
      const candidateSeq = frontierSequence(candidate)
      if (candidateSeq != null && (canonicalSeq == null || candidateSeq > canonicalSeq)) {
        canonical = candidate
        canonicalSeq = candidateSeq
      }
    }
    resolved.push({ streamId: snapshot.streamId, frontier: canonical })
  }
  return resolved
}

export async function putReadAllFrontiersIdb(workspaceId: string, resolved: ResolvedReadAllFrontier[]): Promise<void> {
  if (resolved.length === 0) return
  const cachedAt = Date.now()
  await db.streamReadState.bulkPut(
    resolved.map(({ streamId, frontier }) => ({
      id: `${workspaceId}:${streamId}`,
      workspaceId,
      streamId,
      lastReadEventId: frontier.lastReadEventId,
      lastReadSequence: frontier.lastReadSequence,
      lastReadAt: frontier.lastReadAt,
      _cachedAt: cachedAt,
    }))
  )
}

export function publishReadAllFrontiersToCache(
  queryClient: QueryClient,
  workspaceId: string,
  resolved: ResolvedReadAllFrontier[]
): void {
  if (resolved.length === 0) return

  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
    if (!old) return old
    const merged = { ...(old.streamReadState ?? {}) }
    for (const { streamId, frontier } of resolved) merged[streamId] = frontier
    return { ...old, streamReadState: merged }
  })

  for (const { streamId, frontier } of resolved) {
    queryClient.setQueryData<StreamBootstrap | undefined>(streamKeys.bootstrap(workspaceId, streamId), (old) =>
      old ? { ...old, readState: frontier } : old
    )
  }
}

export async function commitReadAll(
  queryClient: QueryClient,
  workspaceId: string,
  reads: Array<{ streamId: string; lastReadOrdinal: number }>,
  frontiers: StreamReadFrontierSnapshot[] | undefined
): Promise<void> {
  const mutators: CounterMutator[] = [(state) => applyStreamsReadAllOrdinals(state, reads)]
  const haveFrontiers = Boolean(frontiers && frontiers.length > 0)

  let resolved: ResolvedReadAllFrontier[] = []
  await db.transaction("rw", haveFrontiers ? [db.unreadState, db.streamReadState] : [db.unreadState], async () => {
    await putCountersIdb(workspaceId, mutators)
    if (haveFrontiers) {
      resolved = await resolveReadAllFrontiers(queryClient, workspaceId, frontiers)
      await putReadAllFrontiersIdb(workspaceId, resolved)
    }
  })

  applyCountersToCache(queryClient, workspaceId, mutators)
  publishReadAllFrontiersToCache(queryClient, workspaceId, resolved)
}
