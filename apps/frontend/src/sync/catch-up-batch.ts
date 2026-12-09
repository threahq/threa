import type { QueryClient } from "@tanstack/react-query"
import type { Table } from "dexie"
import type { LastMessagePreview, StreamReadFrontierSnapshot, WorkspaceBootstrap } from "@threahq/types"
import { db } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { getPerfCapture } from "@/lib/perf/capture"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { activityKeys } from "@/hooks/use-activity"
import { diffCounterStreams, toCounterState, withCounterState, type UnreadCounterState } from "./unread-counters"
import {
  publishReadAllFrontiersToCache,
  putReadAllFrontiersIdb,
  resolveReadAllFrontiers,
  type ResolvedReadAllFrontier,
} from "./read-state"

export const LIVE_WRITE_WINDOW_MS = 200

interface DeferredStreamWrite {
  tables: Table[]
  write: () => Promise<void>
  resolve: () => void
  reject: (error: unknown) => void
}

type PendingFold = {
  mutators: CounterMutator[]
  previews: Map<string, LastMessagePreview | null>
  snapshots: StreamReadFrontierSnapshot[]
  writes: DeferredStreamWrite[]
}

const EMPTY_FOLD: Omit<PendingFold, "writes"> = { mutators: [], previews: new Map(), snapshots: [] }

function uniqueTables(tables: Table[]): Table[] {
  return [...new Map(tables.map((table) => [table.name, table])).values()]
}

export type CounterMutator = (state: UnreadCounterState) => UnreadCounterState

function fold(mutators: CounterMutator[], seed: UnreadCounterState): UnreadCounterState {
  return mutators.reduce<UnreadCounterState>((state, mutate) => mutate(state), seed)
}

export function applyCountersToCache(queryClient: QueryClient, workspaceId: string, mutators: CounterMutator[]): void {
  if (mutators.length === 0) return
  const key = workspaceKeys.bootstrap(workspaceId)
  if (queryClient.getQueryData<WorkspaceBootstrap>(key)) {
    queryClient.setQueryData<WorkspaceBootstrap>(key, (old) =>
      old ? withCounterState(old, fold(mutators, toCounterState(old))) : old
    )
  } else {
    queryClient.invalidateQueries({ queryKey: key })
  }
}

function withPreviews(
  bootstrap: WorkspaceBootstrap,
  previews: Map<string, LastMessagePreview | null>
): WorkspaceBootstrap {
  if (previews.size === 0) return bootstrap
  return {
    ...bootstrap,
    streams: bootstrap.streams.map((stream) =>
      previews.has(stream.id) ? { ...stream, lastMessagePreview: previews.get(stream.id) ?? null } : stream
    ),
  }
}

function applyPreviewsToCache(
  queryClient: QueryClient,
  workspaceId: string,
  previews: Map<string, LastMessagePreview | null>
): void {
  if (previews.size === 0) return
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) =>
    old ? withPreviews(old, previews) : old
  )
}

export async function putCountersIdb(workspaceId: string, mutators: CounterMutator[]): Promise<void> {
  if (mutators.length === 0) return
  const state = await db.unreadState.get(workspaceId)
  if (!state) return
  const seed = { ...state, unreadActivities: state.unreadActivities ?? [] }
  const folded = fold(mutators, seed)
  const now = Date.now()
  const counterTouchedAt = { ...state.counterTouchedAt }
  for (const streamId of diffCounterStreams(seed, folded)) counterTouchedAt[streamId] = now
  await db.unreadState.put({ ...seed, ...folded, counterTouchedAt, _cachedAt: now })
}

async function putPreviewsIdb(workspaceId: string, previews: Map<string, LastMessagePreview | null>): Promise<void> {
  if (previews.size === 0) return
  const now = Date.now()
  for (const [streamId, preview] of previews) {
    await db.streams.update([workspaceId, streamId], { lastMessagePreview: preview, _cachedAt: now })
  }
}

export function commitCounterMutation(queryClient: QueryClient, workspaceId: string, mutate: CounterMutator): void {
  const mutators = [mutate]
  applyCountersToCache(queryClient, workspaceId, mutators)
  getPerfCapture().count("stream.idbTransaction")
  void db.transaction("rw", [db.unreadState], () => putCountersIdb(workspaceId, mutators))
}

export function commitStreamPreview(
  queryClient: QueryClient,
  workspaceId: string,
  streamId: string,
  preview: LastMessagePreview | null
): void {
  const previews = new Map([[streamId, preview]])
  applyPreviewsToCache(queryClient, workspaceId, previews)
  getPerfCapture().count("stream.idbTransaction")
  void db.transaction("rw", [db.streams], () => putPreviewsIdb(workspaceId, previews))
}

export class LiveCommitBatch {
  private counterMutators: CounterMutator[] = []
  private streamPreviews = new Map<string, LastMessagePreview | null>()
  private readAllSnapshots: StreamReadFrontierSnapshot[] = []
  private streamWrites: DeferredStreamWrite[] = []
  private deferredStreamIds = new Set<string>()
  private committingStreamIds = new Set<string>()
  private readonly foregroundWrites = new Map<string, Promise<void>>()
  private listeningForHide = false
  private scheduled = false
  private windowTimer: ReturnType<typeof setTimeout> | null = null
  private destroyed = false
  private readonly accountGeneration = getAccountGeneration()
  private reseedRequested = false
  private chain: Promise<void> = Promise.resolve()

  constructor(
    private readonly queryClient: QueryClient,
    private readonly workspaceId: string,
    private readonly onFlushFailed?: () => void,
    private readonly defersStreamWrite?: (streamId: string) => boolean
  ) {}

  applyCounter(mutate: CounterMutator, streamId?: string): void {
    if (this.destroyed) return
    this.counterMutators.push(mutate)
    this.schedule(streamId)
  }

  setStreamPreview(streamId: string, preview: LastMessagePreview | null): void {
    if (this.destroyed) return
    this.streamPreviews.set(streamId, preview)
    this.schedule(streamId)
  }

  applyReadAllFrontiers(frontiers: StreamReadFrontierSnapshot[] | undefined): void {
    if (this.destroyed || !frontiers || frontiers.length === 0) return
    this.readAllSnapshots.push(...frontiers)
    this.schedule()
  }

  persistStreamWrite(streamId: string, tables: Table[], write: () => Promise<void>): Promise<void> {
    if (this.destroyed || !this.defersStreamWrite?.(streamId)) {
      const run = () => db.transaction("rw", tables, write)
      const queued = this.flushDeferred(streamId)
      const committed = queued ? queued.then(run) : run()
      this.trackForegroundWrite(streamId, committed)
      return committed
    }
    return new Promise<void>((resolve, reject) => {
      this.streamWrites.push({ tables, write, resolve, reject })
      this.defer(streamId)
    })
  }

  settle(streamId: string): Promise<void> | null {
    const flushed = this.flushDeferred(streamId)
    const foreground = this.foregroundWrites.get(streamId)
    if (flushed && foreground) return Promise.all([flushed, foreground]).then(() => {})
    return flushed ?? foreground ?? null
  }

  private flushDeferred(streamId: string): Promise<void> | null {
    if (!this.hasDeferred(streamId)) return null
    return this.flush().catch(() => {})
  }

  private trackForegroundWrite(streamId: string, committed: Promise<void>): void {
    const earlier = this.foregroundWrites.get(streamId)
    const landed = Promise.all([earlier, committed.catch(() => {})]).then(() => {})
    this.foregroundWrites.set(streamId, landed)
    void landed.then(() => {
      if (this.foregroundWrites.get(streamId) === landed) this.foregroundWrites.delete(streamId)
    })
  }

  hasDeferred(streamId: string): boolean {
    return this.deferredStreamIds.has(streamId) || this.committingStreamIds.has(streamId)
  }

  flush(): Promise<void> {
    this.scheduled = false
    this.clearWindow()
    const attempt = this.chain.then(() => this.commit())
    this.chain = attempt.catch(this.logFlushFailure)
    return attempt
  }

  private readonly logFlushFailure = (error: unknown): void => {
    console.error("Live commit batch flush failed", { workspaceId: this.workspaceId, error })
  }

  private readonly flushOnHide = (event: Event): void => {
    if (event.type === "visibilitychange" && document.visibilityState !== "hidden") return
    if (this.windowTimer) void this.flush().catch(() => {})
  }

  destroy(): void {
    this.destroyed = true
    this.counterMutators = []
    this.streamPreviews.clear()
    this.readAllSnapshots = []
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.flushOnHide)
      document.removeEventListener("visibilitychange", this.flushOnHide)
    }
    this.clearWindow()
    if (this.streamWrites.length > 0) void this.flush().catch(() => {})
  }

  private schedule(streamId?: string): void {
    if (streamId !== undefined && this.defersStreamWrite?.(streamId)) {
      this.defer(streamId)
      return
    }
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      if (!this.scheduled) return
      void this.flush().catch(() => {})
    })
  }

  private defer(streamId: string): void {
    this.deferredStreamIds.add(streamId)
    if (!this.listeningForHide && typeof window !== "undefined") {
      this.listeningForHide = true
      window.addEventListener("pagehide", this.flushOnHide)
      document.addEventListener("visibilitychange", this.flushOnHide)
    }
    this.windowTimer ??= setTimeout(() => {
      this.windowTimer = null
      void this.flush().catch(() => {})
    }, LIVE_WRITE_WINDOW_MS)
  }

  private clearWindow(): void {
    if (!this.windowTimer) return
    clearTimeout(this.windowTimer)
    this.windowTimer = null
  }

  private takePending(): PendingFold {
    const pending = {
      mutators: this.counterMutators,
      previews: this.streamPreviews,
      snapshots: this.readAllSnapshots,
      writes: this.streamWrites,
    }
    this.counterMutators = []
    this.streamPreviews = new Map()
    this.readAllSnapshots = []
    this.streamWrites = []
    this.committingStreamIds = this.deferredStreamIds
    this.deferredStreamIds = new Set()
    return pending
  }

  private async commit(): Promise<void> {
    try {
      await this.runCommit(this.takePending())
    } finally {
      this.committingStreamIds = new Set()
    }
  }

  private async runCommit(pending: PendingFold): Promise<void> {
    const { writes } = pending
    if (getAccountGeneration() !== this.accountGeneration) {
      const error = new Error("Live write dropped: the account changed before it committed")
      for (const write of writes) write.reject(error)
      return
    }
    const { mutators, previews, snapshots } = this.destroyed ? EMPTY_FOLD : pending
    const haveFold = mutators.length > 0 || previews.size > 0 || snapshots.length > 0
    if (!haveFold && writes.length === 0) return

    const stopFold = haveFold ? getPerfCapture().time("stream.liveCommitFold") : () => {}
    const haveFrontiers = snapshots.length > 0
    const foldTables = haveFrontiers ? [db.streams, db.unreadState, db.streamReadState] : [db.streams, db.unreadState]
    let resolved: ResolvedReadAllFrontier[] = []
    try {
      getPerfCapture().count("stream.idbTransaction")
      if (writes.length > 0) getPerfCapture().mark("stream.liveWriteBatch", writes.length)
      await db.transaction(
        "rw",
        uniqueTables([...writes.flatMap((write) => write.tables), ...(haveFold ? foldTables : [])]),
        async () => {
          for (const write of writes) await write.write()
          if (!haveFold) return
          await putCountersIdb(this.workspaceId, mutators)
          await putPreviewsIdb(this.workspaceId, previews)
          if (haveFrontiers) {
            resolved = await resolveReadAllFrontiers(this.queryClient, this.workspaceId, snapshots)
            await putReadAllFrontiersIdb(this.workspaceId, resolved)
          }
        }
      )
    } catch (error) {
      stopFold()
      if (writes.length === 0) {
        this.reportFailure(error, mutators.length > 0)
        return
      }
      console.error("Live write batch failed; retrying each write alone", { workspaceId: this.workspaceId, error })
      for (const write of writes) {
        await db.transaction("rw", write.tables, write.write).then(write.resolve, write.reject)
      }
      if (haveFold) await this.runCommit({ mutators, previews, snapshots, writes: [] })
      return
    }
    for (const write of writes) write.resolve()
    if (!haveFold) return

    try {
      if (this.destroyed) return
      if (getAccountGeneration() !== this.accountGeneration) return
      this.publish(mutators, previews)
      publishReadAllFrontiersToCache(this.queryClient, this.workspaceId, resolved)
      this.reseedRequested = false
    } catch (error) {
      this.reportFailure(error, mutators.length > 0)
    } finally {
      stopFold()
    }
  }

  private reportFailure(error: unknown, hadCounters: boolean): void {
    console.error("Live commit batch flush failed", { workspaceId: this.workspaceId, error })
    if (hadCounters && !this.reseedRequested) {
      this.reseedRequested = true
      this.onFlushFailed?.()
    }
  }

  private publish(mutators: CounterMutator[], previews: Map<string, LastMessagePreview | null>): void {
    const key = workspaceKeys.bootstrap(this.workspaceId)
    if (!this.queryClient.getQueryData<WorkspaceBootstrap>(key)) {
      applyCountersToCache(this.queryClient, this.workspaceId, mutators)
      applyPreviewsToCache(this.queryClient, this.workspaceId, previews)
      return
    }
    this.queryClient.setQueryData<WorkspaceBootstrap>(key, (old) => {
      if (!old) return old
      const counted = mutators.length === 0 ? old : withCounterState(old, fold(mutators, toCounterState(old)))
      return withPreviews(counted, previews)
    })
  }
}

export class CatchUpBatch {
  private readonly counterMutators: CounterMutator[] = []
  private readonly streamPreviews = new Map<string, LastMessagePreview | null>()
  private readonly readAllSnapshots: StreamReadFrontierSnapshot[] = []
  private activityFeedStale = false

  constructor(
    private readonly queryClient: QueryClient,
    private readonly workspaceId: string
  ) {}

  applyCounter(mutate: CounterMutator): void {
    this.counterMutators.push(mutate)
  }

  setStreamPreview(streamId: string, preview: LastMessagePreview | null): void {
    this.streamPreviews.set(streamId, preview)
  }

  applyReadAllFrontiers(frontiers: StreamReadFrontierSnapshot[] | undefined): void {
    if (!frontiers || frontiers.length === 0) return
    this.readAllSnapshots.push(...frontiers)
  }

  markActivityFeedStale(): void {
    this.activityFeedStale = true
  }

  async flush(): Promise<void> {
    const haveCounters = this.counterMutators.length > 0
    const havePreviews = this.streamPreviews.size > 0
    const haveFrontiers = this.readAllSnapshots.length > 0

    let resolvedFrontiers: ResolvedReadAllFrontier[] = []
    if (haveCounters || havePreviews || haveFrontiers) {
      await db.transaction(
        "rw",
        haveFrontiers ? [db.unreadState, db.streams, db.streamReadState] : [db.unreadState, db.streams],
        async () => {
          await putCountersIdb(this.workspaceId, this.counterMutators)
          await putPreviewsIdb(this.workspaceId, this.streamPreviews)
          if (haveFrontiers) {
            resolvedFrontiers = await resolveReadAllFrontiers(this.queryClient, this.workspaceId, this.readAllSnapshots)
            await putReadAllFrontiersIdb(this.workspaceId, resolvedFrontiers)
          }
        }
      )
    }

    applyCountersToCache(this.queryClient, this.workspaceId, this.counterMutators)
    applyPreviewsToCache(this.queryClient, this.workspaceId, this.streamPreviews)
    publishReadAllFrontiersToCache(this.queryClient, this.workspaceId, resolvedFrontiers)

    if (this.activityFeedStale) {
      this.queryClient.invalidateQueries({ queryKey: activityKeys.list(this.workspaceId) })
    }
  }
}
