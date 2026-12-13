import { createContext, useContext } from "react"
import type { Socket } from "socket.io-client"
import type { QueryClient, QueryKey } from "@tanstack/react-query"
import { db, getActiveDb } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { joinRoomFireAndForget, joinRoomBestEffort } from "@/lib/socket-room"
import { pingSocket } from "@/lib/socket-health"
import { ApiError } from "@/api/client"
import {
  applyReconnectBootstrapBatch,
  applyWorkspaceBootstrap,
  bootstrapNonRowFieldsEqual,
  registerWorkspaceSocketHandlers,
} from "./workspace-sync"
import {
  applyStreamBootstrap,
  applyStreamPreviewHistories,
  registerStreamSocketHandlers,
  getLatestPersistedSequence,
  toCachedStreamBootstrap,
  type CachedStreamBootstrap,
} from "./stream-sync"
import { processOperationQueue } from "./operation-queue"
import type { DraftPromotionServices } from "./draft-promotion"
import { applyDraftsBootstrap, type DraftsServiceLike } from "./draft-sync"
import { waitForInitialReveal } from "./reveal-gate"
import { SyncLogCursor } from "./sync-log-cursor"
import { SocketEventGate, type SyncEventSource } from "./socket-event-gate"
import { CatchUpBatch, LiveCommitBatch } from "./catch-up-batch"
import { beginApplyWindow, endApplyWindow, whenReadsSettled } from "@/stores/apply-window"
import { requestStreamEventReadRefresh } from "@/stores/stream-event-read-refresh"
import { getPerfCapture } from "@/lib/perf/capture"
import { SyncStatusStore } from "./sync-status"
import { streamKeys } from "@/hooks/use-streams"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { savedKeys } from "@/hooks/use-saved"
import { scheduledKeys } from "@/hooks/use-scheduled"
import { unsharedReferenceKeys } from "@/hooks/use-unshared-references"
import { activityKeys } from "@/hooks/use-activity"
import { conversationKeys } from "@/hooks/use-conversations"
import { isServerStreamId } from "@/lib/stream-ids"
import {
  STREAM_PREVIEW_HISTORY_MAX_STREAMS,
  defaultFeatureFlagValue,
  type WorkspaceBootstrap,
  type StreamPreviewHistoryBatchResponse,
} from "@threahq/types"

interface FullSweep {
  readonly generation: number
  readonly controllers: ReadonlyMap<string, AbortController>
}

interface StreamRefresh {
  promise: Promise<boolean>
  controller: AbortController
  generation?: number
  readonly startedGeneration: number
}

function awaitRecovery<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

type BootstrapOutcome = { status: "success" } | { status: "cancelled" } | { status: "error"; error: unknown }

interface SyncEngineDeps {
  workspaceId: string
  syncStatus: SyncStatusStore
  queryClient: QueryClient
  workspaceService: {
    bootstrap: (
      workspaceId: string,
      opts?: { fresh?: boolean; accountId?: string | null }
    ) => Promise<WorkspaceBootstrap>
  }
  streamService: {
    previewHistory: (
      workspaceId: string,
      streamIds: string[],
      signal?: AbortSignal
    ) => Promise<StreamPreviewHistoryBatchResponse>
    bootstrap: (
      workspaceId: string,
      streamId: string,
      params?: { after?: string; signal?: AbortSignal }
    ) => Promise<import("@threahq/types").StreamBootstrap>
    create: DraftPromotionServices["streamService"]["create"]
  }
  messageService?: {
    update: (workspaceId: string, messageId: string, data: any) => Promise<any>
    delete: (workspaceId: string, messageId: string) => Promise<void>
  }
  reactionService?: {
    add: (workspaceId: string, messageId: string, emoji: string) => Promise<void>
    remove: (workspaceId: string, messageId: string, emoji: string) => Promise<void>
  }
  scheduledService?: {
    create: (
      workspaceId: string,
      input: import("@threahq/types").ScheduleMessageInput
    ) => Promise<import("@threahq/types").ScheduledMessageView>
    delete: (workspaceId: string, id: string) => Promise<void>
    sendNow: (workspaceId: string, id: string) => Promise<import("@threahq/types").ScheduledMessageView>
  }
  draftsService?: DraftsServiceLike & {
    list: (workspaceId: string) => Promise<{ drafts: import("@threahq/types").Draft[] }>
  }
  syncService?: {
    catchUp: (
      workspaceId: string,
      params: { after: string; limit?: number },
      signal?: AbortSignal
    ) => Promise<import("@threahq/types").SyncCatchUpResponse>
  }
}

const MAX_CATCHUP_PAGES = 20
const CATCHUP_PAGE_LIMIT = 500

const BOARD_SYNC_CONCURRENCY = 6

async function mapBounded<T, R>(items: T[], map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(BOARD_SYNC_CONCURRENCY, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await map(items[index])
      }
    })
  )
  return results
}

export const CATCHUP_COLLAPSE_THRESHOLD = 200

const HEARTBEAT_GRACE_MS = 2_000
const alreadyDraining = () => {}

export function replayHealedQueryKeys(workspaceId: string): QueryKey[] {
  return [
    savedKeys.all,
    scheduledKeys.all,
    unsharedReferenceKeys.list(workspaceId),
    activityKeys.all,
    conversationKeys.workspaceLists(workspaceId),
  ]
}

export class SyncEngine {
  private socket: Socket | null = null
  private subscribedStreams = new Set<string>()
  private streamHandlerCleanups = new Map<string, () => void>()
  private workspaceHandlerCleanup: (() => void) | null = null
  private activeBootstrap: Promise<BootstrapOutcome> | null = null
  private queuedReconnectBootstrap: Promise<BootstrapOutcome> | null = null
  private queuedReconnectForceFull = false
  private activeStreamRefreshes = new Map<string, StreamRefresh>()
  private fullSweep: FullSweep | null = null
  private activeWarmFetches = new Map<string, Promise<void>>()
  private activeGapBackfills = new Map<string, { cursor: string; promise: Promise<void> }>()
  private queuedGapCursors = new Map<string, string>()
  private hasEverConnected = false
  private connectionGeneration = 0
  private coldSweepClaims = new Map<string, BootstrapClaim<CachedStreamBootstrap>>()
  private coldWorkspaceClaim: BootstrapClaim<WorkspaceBootstrap> | null = null
  private coldSweepSettled = false
  private coldSweepStreamIds: ReadonlySet<string> | null = null
  private refreshesDeferredBySweep = new Set<string>()
  private coldSnapshotSettled = false
  private failedEntrySyncId: string | null = null
  isDestroyed = false

  private readonly eventGate: SocketEventGate | null
  private syncLogCursor: SyncLogCursor | null = null
  private activeCatchUp: Promise<void> | null = null
  private catchUpAbort: AbortController | null = null
  private catchUpCycle = 0
  private activeCatchUpCycle = 0
  private queuedCatchUp: Promise<void> | null = null
  private activeCatchUpBatch: CatchUpBatch | null = null
  private readonly liveCommitBatch: LiveCommitBatch
  private batchedLiveWrites = defaultFeatureFlagValue("batchedLiveWrites") === "on"

  private lastSeenHead: bigint | null = null
  private heartbeatGraceTimer: ReturnType<typeof setTimeout> | null = null
  private pendingHeartbeatHead: bigint | null = null
  private heartbeatCleanup: (() => void) | null = null
  private operationQueueRetryTimer: ReturnType<typeof setTimeout> | null = null
  private snapshotRecoveryTimer: ReturnType<typeof setTimeout> | null = null
  private snapshotRecoveryCycle: number | null = null
  private snapshotRecoveryAttempts = 0
  private snapshotRecoveryRequired = false
  private snapshotRecoveryBackoffRequired = false
  private readonly accountGeneration = getAccountGeneration()
  private readonly accountDatabase = getActiveDb()

  private currentStreamId: string | undefined = undefined
  private visibleStreamIds: string[] = []
  private boardStreamIds = new Set<string>()
  private panelStreamIds = new Set<string>()
  private warmStreamDeclarations = new Set<ReadonlySet<string>>()
  private recoveryGeneration = 0
  private previewDrain: Promise<void> | null = null
  private boardDrain: Promise<unknown> = Promise.resolve()
  private recoveryAbort = new AbortController()
  private refreshedWarmStreamIds = new Set<string>()
  private warmStreamsOpen = false
  private currentUser: { id: string } | null = null
  lastWorkspaceError: unknown = null

  readonly workspaceId: string

  constructor(private deps: SyncEngineDeps) {
    this.workspaceId = deps.workspaceId
    this.liveCommitBatch = new LiveCommitBatch(
      deps.queryClient,
      deps.workspaceId,
      () => {
        if (!this.isDestroyed) void this.runBootstrap(true, { forceFull: true })
      },
      (streamId) => this.defersLiveWrite(streamId)
    )
    this.eventGate = deps.syncService
      ? new SocketEventGate(this.workspaceId, {
          onApplied: (syncId) => this.syncLogCursor?.advance(syncId),
          onRecoveryRequired: () => {
            if (!this.isAccountCurrent()) return
            this.snapshotRecoveryRequired = true
            this.snapshotRecoveryBackoffRequired = false
            this.deps.syncStatus.set(`workspace:${this.workspaceId}`, "stale")
            this.beginCatchUpCycle()
            this.scheduleSnapshotRecovery(this.catchUpCycle, 0)
          },
        })
      : null
  }

  setCurrentStreamId(id: string | undefined): void {
    if (this.currentStreamId === id) return
    this.currentStreamId = id
    this.retireFullSweepRoots()
    if (id) {
      void this.liveCommitBatch.settle(id)
      void this.refreshStreamAfterNavigation(id)
    }
  }

  setBatchedLiveWrites(enabled: boolean): void {
    if (this.batchedLiveWrites === enabled) return
    this.batchedLiveWrites = enabled
    if (!enabled) void this.liveCommitBatch.flush().catch(() => {})
  }

  getLiveWrites(): LiveCommitBatch {
    return this.liveCommitBatch
  }

  private defersLiveWrite(streamId: string): boolean {
    return (
      this.batchedLiveWrites &&
      !this.isDestroyed &&
      !this.eventGate?.isPaused() &&
      !this.getVisibleServerStreamIds().includes(streamId)
    )
  }

  setVisibleStreamIds(ids: string[]): void {
    const previous = new Set(this.visibleStreamIds)
    this.visibleStreamIds = ids
    this.retireFullSweepRoots()

    for (const streamId of ids) {
      if (previous.has(streamId) || !isServerStreamId(streamId)) continue
      void this.liveCommitBatch.settle(streamId)
      void this.refreshStreamAfterNavigation(streamId)
    }
  }

  setBoardStreamIds(ids: string[]): void {
    const next = new Set(ids)
    const toSync: string[] = []
    for (const streamId of next) {
      if (this.boardStreamIds.has(streamId) || !isServerStreamId(streamId)) continue
      void this.liveCommitBatch.settle(streamId)
      toSync.push(streamId)
    }
    this.boardStreamIds = next
    this.retireFullSweepRoots()
    if (toSync.length > 0) void this.syncBoardStreams(toSync)
  }

  setPanelStreamIds(ids: string[]): void {
    const next = new Set(ids)
    const toSync: string[] = []
    for (const streamId of next) {
      if (this.panelStreamIds.has(streamId) || !isServerStreamId(streamId)) continue
      void this.liveCommitBatch.settle(streamId)
      toSync.push(streamId)
    }
    this.panelStreamIds = next
    this.retireFullSweepRoots()
    if (toSync.length > 0) void this.syncBoardStreams(toSync)
  }

  warmStreams(ids: Iterable<string>): () => void {
    const declared = new Set([...ids].filter(isServerStreamId))
    this.warmStreamDeclarations.add(declared)
    this.schedulePreviewDrain()
    return () => {
      this.warmStreamDeclarations.delete(declared)
    }
  }

  private canRecoverPreview(generation: number): boolean {
    return (
      this.isAccountCurrent() &&
      generation === this.recoveryGeneration &&
      this.warmStreamsOpen &&
      !!this.socket?.connected &&
      navigator.onLine
    )
  }

  private previewCandidates(): string[] {
    const active = new Set(this.getVisibleServerStreamIds())
    const declared = new Set([...this.warmStreamDeclarations].flatMap((ids) => [...ids]))
    return [...declared].filter((id) => !active.has(id) && !this.refreshedWarmStreamIds.has(id))
  }

  private schedulePreviewDrain(): void {
    if (this.previewDrain || !this.canRecoverPreview(this.recoveryGeneration)) return
    const generation = this.recoveryGeneration
    this.previewDrain = this.drainPreviewHistories(generation).finally(() => {
      this.previewDrain = null
      if (generation !== this.recoveryGeneration) this.schedulePreviewDrain()
    })
  }

  private async drainPreviewHistories(generation: number): Promise<void> {
    const signal = this.recoveryAbort.signal
    await Promise.resolve()
    const attempted = new Set<string>()
    while (this.canRecoverPreview(generation)) {
      const selected = this.previewCandidates()
        .filter((id) => !attempted.has(id))
        .slice(0, STREAM_PREVIEW_HISTORY_MAX_STREAMS)
      if (!selected.length) return
      for (const id of selected) attempted.add(id)
      try {
        await Promise.all(selected.map((id) => this.joinStreamForCatchUp(id)))
      } catch {
        return
      }
      if (!this.canRecoverPreview(generation)) return
      const candidates = new Set(this.previewCandidates())
      const ids = selected.filter((id) => candidates.has(id))
      if (!ids.length) continue
      const fetchStartedAt = Date.now()
      try {
        const response = await this.deps.streamService.previewHistory(this.workspaceId, ids, signal)
        if (!this.canRecoverPreview(generation)) return
        const eligible = (id: string) =>
          [...this.warmStreamDeclarations].some((declared) => declared.has(id)) &&
          !this.getVisibleServerStreamIds().includes(id)
        const results = response.results.filter((result) => ids.includes(result.streamId) && eligible(result.streamId))
        const histories = results.flatMap((result) => (result.status === 200 ? [result.history] : []))
        let applied: Set<string>
        try {
          applied = await applyStreamPreviewHistories(
            this.workspaceId,
            histories,
            { database: this.accountDatabase, generation: this.accountGeneration },
            () => this.canRecoverPreview(generation),
            eligible,
            fetchStartedAt
          )
        } catch {
          if (this.canRecoverPreview(generation)) console.error("Preview history cache write failed")
          continue
        }
        if (!this.canRecoverPreview(generation)) return
        for (const result of results) {
          if (!eligible(result.streamId) || (result.status === 200 && !applied.has(result.streamId))) continue
          this.refreshedWarmStreamIds.add(result.streamId)
          if (result.status !== 200)
            this.applyReconnectStreamError(result.streamId, new ApiError(result.status, result.code, result.code))
        }
      } catch {}
    }
  }

  private fullSweepRootNeeded(streamId: string, sweep: FullSweep): boolean {
    return (
      this.isAccountCurrent() &&
      !sweep.controllers.get(streamId)!.signal.aborted &&
      (sweep.generation === this.recoveryGeneration ||
        this.coldSweepClaims.has(streamId) ||
        this.getVisibleServerStreamIds().includes(streamId))
    )
  }

  private retireFullSweepRoots(): void {
    const sweep = this.fullSweep
    if (!sweep) return
    for (const [streamId, controller] of sweep.controllers) {
      if (!this.fullSweepRootNeeded(streamId, sweep)) controller.abort()
    }
  }

  private replaceRecoveryGeneration(): void {
    this.recoveryGeneration += 1
    this.retireFullSweepRoots()
    this.recoveryAbort.abort()
    this.recoveryAbort = new AbortController()
    this.boardDrain = Promise.resolve()
    for (const [streamId, refresh] of this.activeStreamRefreshes) {
      if (refresh.generation === undefined) continue
      if (this.isAccountCurrent() && this.isForegroundStream(streamId)) {
        refresh.generation = this.recoveryGeneration
      } else {
        refresh.controller.abort()
        this.activeStreamRefreshes.delete(streamId)
        const key = `stream:${streamId}`
        if (this.deps.syncStatus.get(key) === "syncing") this.deps.syncStatus.set(key, "stale")
      }
    }
    this.refreshedWarmStreamIds.clear()
  }

  setCurrentUser(user: { id: string } | null): void {
    this.currentUser = user
  }

  async onConnect(socket: Socket): Promise<void> {
    if (this.isDestroyed) return
    const isReconnect = this.hasEverConnected
    this.hasEverConnected = true
    const connectionGeneration = ++this.connectionGeneration
    this.socket = socket
    this.eventGate?.attach(socket)
    this.replaceRecoveryGeneration()
    const generation = this.recoveryGeneration
    this.beginCatchUpCycle()

    try {
      if (isReconnect) {
        this.deps.syncStatus.setAllStale()
        this.cleanupWorkspaceHandlers()
        this.cleanupStreamHandlers()
      }

      if (this.eventGate) {
        this.trackHeartbeat(socket)
        await this.initializeActiveCursor()
        if (!this.isAccountCurrent() || connectionGeneration !== this.connectionGeneration) return
      }

      void import("@/lib/uploads/upload-manager").then(({ resumeWorkspaceUploads }) =>
        resumeWorkspaceUploads(this.deps.workspaceId)
      )

      this.workspaceHandlerCleanup = registerWorkspaceSocketHandlers(
        this.liveEventSource(socket),
        this.deps.workspaceId,
        this.deps.queryClient,
        {
          getCurrentStreamId: () => this.currentStreamId,
          getCurrentUser: () => this.currentUser,
          subscribeStream: (streamId: string) => void this.subscribeStream(streamId),
          refreshWorkspace: () => {
            void this.runBootstrap(true, { forceFull: true })
          },
          getCatchUpBatch: () => this.activeCatchUpBatch,
          getLiveCommitBatch: () => this.liveCommitBatch,
        }
      )

      await this.runBootstrap(isReconnect)
      if (!this.isAccountCurrent() || connectionGeneration !== this.connectionGeneration) return

      if (!isReconnect && (this.boardStreamIds.size > 0 || this.panelStreamIds.size > 0)) {
        const pending = [...this.boardStreamIds, ...this.panelStreamIds].filter(isServerStreamId)
        if (pending.length > 0) void this.syncBoardStreams([...new Set(pending)])
      }
      this.warmStreamsOpen = true
      this.schedulePreviewDrain()

      this.kickOperationQueue()

      void this.syncDrafts()
    } finally {
      if (generation === this.recoveryGeneration) void this.runCatchUp(isReconnect ? "reconnect" : "connect")
    }
  }

  async refreshAfterConnectivityResume(): Promise<void> {
    if (this.isDestroyed) return
    this.replaceRecoveryGeneration()
    this.beginCatchUpCycle()
    let generation = this.recoveryGeneration
    let connectionGeneration = this.connectionGeneration
    while (true) {
      await this.runBootstrap(true)
      if (!this.isAccountCurrent()) return
      if (generation === this.recoveryGeneration) break
      const connectionChanges = this.connectionGeneration - connectionGeneration
      if (
        this.socket?.connected ||
        !navigator.onLine ||
        connectionChanges <= 0 ||
        this.recoveryGeneration - generation !== connectionChanges
      )
        return
      generation = this.recoveryGeneration
      connectionGeneration = this.connectionGeneration
    }
    this.schedulePreviewDrain()
    this.kickOperationQueue()
    void this.runCatchUp("resume")
  }

  async refreshAfterPull(): Promise<void> {
    if (this.isDestroyed) return
    this.replaceRecoveryGeneration()
    this.beginCatchUpCycle()
    const generation = this.recoveryGeneration
    await this.runBootstrap(true, { forceFull: true })
    if (!this.isAccountCurrent() || generation !== this.recoveryGeneration) return
    await this.runCatchUp("pull")
  }

  async refreshVisibleEventReads(): Promise<void> {
    if (this.isDestroyed) return
    try {
      await requestStreamEventReadRefresh(this.workspaceId, this.getVisibleServerStreamIds())
    } catch (error) {
      console.error("Stream event read refresh failed", { workspaceId: this.workspaceId, error })
    }
  }

  async handlePageResume(): Promise<void> {
    if (this.isDestroyed) return
    void this.refreshVisibleEventReads()
    if (!this.socket || !this.hasEverConnected) return
    if (this.currentStreamId) void this.warmStreamOverHttp(this.currentStreamId)
    if (!this.socket.connected) return

    const healthy = await pingSocket(this.socket)
    if (this.isDestroyed) return

    if (!healthy) {
      this.socket.disconnect()
      this.socket.connect()
      return
    }

    await this.refreshAfterConnectivityResume()
  }

  onDisconnect(): void {
    this.connectionGeneration += 1
    this.replaceRecoveryGeneration()
    this.deps.syncStatus.setAllStale()
  }

  async subscribeStream(streamId: string): Promise<void> {
    if (this.isDestroyed || !this.socket) return
    await this.ensureStreamSubscription(streamId)
  }

  unsubscribeStream(streamId: string): void {
    this.subscribedStreams.delete(streamId)
    const cleanup = this.streamHandlerCleanups.get(streamId)
    if (cleanup) {
      cleanup()
      this.streamHandlerCleanups.delete(streamId)
      getPerfCapture().mark("stream.subscriptions", this.streamHandlerCleanups.size)
    }
  }

  kickOperationQueue(): void {
    if (!this.deps.messageService) return
    if (this.operationQueueRetryTimer) {
      clearTimeout(this.operationQueueRetryTimer)
      this.operationQueueRetryTimer = null
    }
    const { streamService, queryClient } = this.deps
    const create = streamService.create.bind(streamService)
    void processOperationQueue(
      this.deps.messageService,
      this.deps.reactionService ?? { add: async () => {}, remove: async () => {} },
      this.deps.scheduledService,
      this.deps.draftsService,
      () => this.socket !== null && !this.isDestroyed,
      () => this.kickOperationQueue(),
      {
        streamService: { create },
        syncEngine: { subscribeStream: (id) => this.subscribeStream(id), kickOperationQueue: alreadyDraining },
        queryClient,
      }
    ).then((retryAt) => {
      if (retryAt === null || this.isDestroyed || !this.socket) return
      if (this.operationQueueRetryTimer) clearTimeout(this.operationQueueRetryTimer)
      const delay = Math.max(0, retryAt - Date.now())
      this.operationQueueRetryTimer = setTimeout(() => {
        this.operationQueueRetryTimer = null
        this.kickOperationQueue()
      }, delay)
    })
  }

  private async syncDrafts(): Promise<void> {
    const draftsService = this.deps.draftsService
    if (!draftsService) return
    try {
      const { drafts } = await draftsService.list(this.deps.workspaceId)
      if (this.isDestroyed) return
      await applyDraftsBootstrap(this.deps.workspaceId, drafts)
      this.kickOperationQueue()
    } catch {}
  }

  getSyncCursor(): string | null {
    return this.syncLogCursor?.get() ?? null
  }

  getLiveEventSource(): SyncEventSource | null {
    return this.eventGate
  }

  backfillStreamGap(streamId: string, afterSequence: string): Promise<void> {
    if (this.isDestroyed) return Promise.resolve()
    const active = this.activeGapBackfills.get(streamId)
    if (active) {
      if (active.cursor !== afterSequence) {
        const queued = this.queuedGapCursors.get(streamId)
        if (queued === undefined || BigInt(afterSequence) < BigInt(queued)) {
          this.queuedGapCursors.set(streamId, afterSequence)
        }
      }
      return active.promise
    }

    const { workspaceId, streamService, queryClient } = this.deps
    const promise = (async () => {
      try {
        const fetchStartedAt = Date.now()
        const bootstrap = await streamService.bootstrap(workspaceId, streamId, { after: afterSequence })
        if (this.isDestroyed) return
        await applyStreamBootstrap(workspaceId, streamId, bootstrap, { fetchStartedAt, queryClient })
        queryClient.setQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId), (current) =>
          current
            ? toCachedStreamBootstrap(bootstrap, current, {
                incrementWindowVersionOnReplace: bootstrap.syncMode === "replace",
              })
            : current
        )
        this.deps.syncStatus.setError(`stream:${streamId}`, null)
        this.deps.syncStatus.set(`stream:${streamId}`, "synced")
      } catch (error) {
        this.deps.syncStatus.set(`stream:${streamId}`, "stale")
        console.error("Sequence-gap backfill failed", { streamId, afterSequence, error })
      }
    })().finally(() => {
      if (this.activeGapBackfills.get(streamId)?.promise === promise) {
        this.activeGapBackfills.delete(streamId)
      }
      const queued = this.queuedGapCursors.get(streamId)
      if (queued !== undefined) {
        this.queuedGapCursors.delete(streamId)
        void this.backfillStreamGap(streamId, queued)
      }
    })
    this.activeGapBackfills.set(streamId, { cursor: afterSequence, promise })
    return promise
  }

  claimStreamBootstrap(streamId: string): Promise<CachedStreamBootstrap | null> | null {
    if (this.coldSweepSettled || this.isDestroyed || !this.socket || !isServerStreamId(streamId)) return null
    if (this.coldSweepStreamIds !== null && !this.coldSweepStreamIds.has(streamId)) return null
    let claim = this.coldSweepClaims.get(streamId)
    if (!claim) {
      claim = createBootstrapClaim<CachedStreamBootstrap>()
      this.coldSweepClaims.set(streamId, claim)
    }
    return claim.promise
  }

  claimWorkspaceBootstrap(): Promise<WorkspaceBootstrap | null> | null {
    if (this.coldSweepSettled || this.isDestroyed) return null
    this.coldWorkspaceClaim ??= createBootstrapClaim<WorkspaceBootstrap>()
    return this.coldWorkspaceClaim.promise
  }

  private settleColdSweep(
    sweptStreamIds: ReadonlySet<string> = new Set(),
    workspaceBootstrap: WorkspaceBootstrap | null = null
  ): void {
    this.coldSweepSettled = true
    for (const claim of this.coldSweepClaims.values()) claim.resolve(null)
    this.coldSweepClaims.clear()
    this.coldWorkspaceClaim?.resolve(workspaceBootstrap)
    this.coldWorkspaceClaim = null
    const stillVisible = new Set(this.getVisibleServerStreamIds())
    const deferred = [...this.refreshesDeferredBySweep].filter((id) => !sweptStreamIds.has(id) && stillVisible.has(id))
    this.refreshesDeferredBySweep.clear()
    for (const streamId of deferred) void this.refreshStreamAfterNavigation(streamId)
  }

  retryWorkspace(): void {
    if (!this.socket) return
    void this.runBootstrap(false)
  }

  destroy(): void {
    this.connectionGeneration += 1
    this.isDestroyed = true
    this.replaceRecoveryGeneration()
    this.settleColdSweep()
    this.liveCommitBatch.destroy()
    this.cleanupAllHandlers()
    this.subscribedStreams.clear()
    if (this.operationQueueRetryTimer) clearTimeout(this.operationQueueRetryTimer)
    this.operationQueueRetryTimer = null
    if (this.snapshotRecoveryTimer) clearTimeout(this.snapshotRecoveryTimer)
    this.snapshotRecoveryTimer = null
    this.snapshotRecoveryCycle = null
    this.snapshotRecoveryRequired = false
    this.snapshotRecoveryBackoffRequired = false
    this.socket = null
    this.catchUpAbort?.abort()
    this.catchUpAbort = null
    this.eventGate?.dispose()
    this.syncLogCursor?.dispose()
    this.syncLogCursor = null
  }

  private async bootstrapWorkspace(_isReconnect: boolean, forceFull = false): Promise<BootstrapOutcome> {
    if (!this.isAccountCurrent()) return { status: "cancelled" }
    if (_isReconnect && !forceFull && this.eventGate) {
      return this.slimReconnectBootstrap()
    }

    const { workspaceId, syncStatus, queryClient, workspaceService, streamService } = this.deps

    syncStatus.set(`workspace:${workspaceId}`, "syncing")

    const visibleStreamIds = Array.from(
      new Set([...this.getVisibleServerStreamIds(), ...(_isReconnect ? [] : this.coldSweepClaims.keys())])
    )
    if (!_isReconnect) this.coldSweepStreamIds = new Set(visibleStreamIds)
    const sweep: FullSweep = {
      generation: this.recoveryGeneration,
      controllers: new Map(visibleStreamIds.map((streamId) => [streamId, new AbortController()])),
    }
    this.fullSweep = sweep
    let sweptStreamIds: ReadonlySet<string> = new Set()
    let landedBootstrap: WorkspaceBootstrap | null = null
    for (const streamId of visibleStreamIds) {
      syncStatus.set(`stream:${streamId}`, "syncing")
      syncStatus.setError(`stream:${streamId}`, null)
    }

    try {
      if (this.socket) {
        const stopJoin = getPerfCapture().time("bootstrap.wsJoin")
        await joinRoomBestEffort(this.socket, `ws:${workspaceId}`, "SyncEngine")
        stopJoin()
      }

      const stopWorkspaceRead = _isReconnect ? null : getPerfCapture().time("bootstrap.workspaceRead")
      const cachedWorkspace = _isReconnect ? undefined : await db.workspaces.get(workspaceId)
      stopWorkspaceRead?.()
      const localCursor = _isReconnect ? null : (this.syncLogCursor?.get() ?? null)
      const fresh = _isReconnect ? forceFull : forceFull || localCursor !== null || cachedWorkspace !== undefined

      const fetchStartedAt = Date.now()
      let bootstrap: WorkspaceBootstrap

      if (visibleStreamIds.length > 0) {
        const catchupCursors = new Map<string, string | null>()
        const stopStreamJoins = getPerfCapture().time("bootstrap.streamJoins")
        await Promise.all(
          visibleStreamIds.map(async (streamId) => {
            const controller = sweep.controllers.get(streamId)!
            try {
              if (!this.fullSweepRootNeeded(streamId, sweep)) return
              catchupCursors.set(streamId, await awaitRecovery(this.joinStreamForCatchUp(streamId), controller.signal))
            } catch (error) {
              if (!controller.signal.aborted) throw error
            }
          })
        )
        stopStreamJoins()

        const stopFetch = getPerfCapture().time("bootstrap.fetch")
        const [workspaceBootstrap, streamResults] = await Promise.all([
          workspaceService.bootstrap(workspaceId, { fresh }),
          mapBounded(visibleStreamIds, async (streamId) => {
            const controller = sweep.controllers.get(streamId)!
            if (!this.fullSweepRootNeeded(streamId, sweep)) return { streamId, cancelled: true }
            try {
              const cursor = catchupCursors.get(streamId) ?? null
              const after =
                _isReconnect || queryClient.getQueryData(streamKeys.bootstrap(workspaceId, streamId)) ? cursor : null
              const params = { ...(after ? { after } : {}), signal: controller.signal }
              const bootstrap = await awaitRecovery(
                streamService.bootstrap(workspaceId, streamId, params),
                controller.signal
              )
              return { streamId, bootstrap }
            } catch (error) {
              if (controller.signal.aborted) return { streamId, cancelled: true }
              return { streamId, error }
            }
          }),
        ])
        stopFetch()
        if (!this.isAccountCurrent()) return { status: "cancelled" }
        this.assertSnapshotHeadAboveCursor(_isReconnect, localCursor, workspaceBootstrap)
        if (!_isReconnect) await this.holdWriteForCachedReveal(cachedWorkspace)
        if (!this.isAccountCurrent()) return { status: "cancelled" }

        const successfulStreamBootstraps = new Map<string, import("@threahq/types").StreamBootstrap>()
        const staleStreamIds = new Set<string>()
        const terminalStreamIds = new Set<string>()
        const cancelledStreamIds = new Set<string>()
        for (const result of streamResults) {
          if ("cancelled" in result || sweep.controllers.get(result.streamId)!.signal.aborted) {
            cancelledStreamIds.add(result.streamId)
            staleStreamIds.add(result.streamId)
          } else if ("bootstrap" in result && result.bootstrap) {
            successfulStreamBootstraps.set(result.streamId, result.bootstrap)
          } else {
            if (ApiError.isApiError(result.error) && (result.error.status === 403 || result.error.status === 404)) {
              terminalStreamIds.add(result.streamId)
            } else {
              staleStreamIds.add(result.streamId)
            }
            this.applyReconnectStreamError(result.streamId, result.error)
          }
        }

        const workspaceStreamIds = new Set(workspaceBootstrap.streams.map((stream) => stream.id))
        for (const streamId of visibleStreamIds) {
          if (successfulStreamBootstraps.has(streamId) || workspaceStreamIds.has(streamId)) continue
          if (staleStreamIds.has(streamId)) continue
          terminalStreamIds.add(streamId)
          if (!this.deps.syncStatus.getError(`stream:${streamId}`)) {
            this.deps.syncStatus.setError(`stream:${streamId}`, {
              status: 404,
              error: new ApiError(404, "STREAM_NOT_FOUND", "Stream not found"),
            })
          }
        }

        beginApplyWindow()
        try {
          const { workspaceBootstrap: appliedWorkspaceBootstrap, streamBootstraps: appliedStreamBootstraps } =
            await applyReconnectBootstrapBatch(
              workspaceId,
              workspaceBootstrap,
              successfulStreamBootstraps,
              staleStreamIds,
              terminalStreamIds,
              fetchStartedAt,
              { generation: this.accountGeneration, database: this.accountDatabase }
            )
          if (!this.isAccountCurrent()) return { status: "cancelled" }
          bootstrap = appliedWorkspaceBootstrap
          sweptStreamIds = new Set([...appliedStreamBootstraps.keys(), ...terminalStreamIds])

          queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), bootstrap)
          for (const [streamId, streamBootstrap] of appliedStreamBootstraps) {
            const cached = toCachedStreamBootstrap(
              streamBootstrap,
              queryClient.getQueryData<CachedStreamBootstrap>(streamKeys.bootstrap(workspaceId, streamId)),
              { incrementWindowVersionOnReplace: streamBootstrap.syncMode === "replace" }
            )
            queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), cached)
            this.coldSweepClaims.get(streamId)?.resolve(cached)
            syncStatus.setError(`stream:${streamId}`, null)
            syncStatus.set(`stream:${streamId}`, "synced")
          }
          for (const result of streamResults) {
            if ("error" in result && !cancelledStreamIds.has(result.streamId))
              this.coldSweepClaims.get(result.streamId)?.reject(result.error)
          }
          for (const streamId of [...staleStreamIds, ...terminalStreamIds]) {
            if (cancelledStreamIds.has(streamId) && syncStatus.get(`stream:${streamId}`) !== "syncing") continue
            const status = syncStatus.getError(`stream:${streamId}`) ? "error" : "stale"
            syncStatus.set(`stream:${streamId}`, status)
          }
          await whenReadsSettled()
        } finally {
          endApplyWindow()
        }
      } else {
        const stopFetch = getPerfCapture().time("bootstrap.fetch")
        bootstrap = await workspaceService.bootstrap(workspaceId, { fresh })
        stopFetch()
        if (!this.isAccountCurrent()) return { status: "cancelled" }
        this.assertSnapshotHeadAboveCursor(_isReconnect, localCursor, bootstrap)

        if (!_isReconnect) await this.holdWriteForCachedReveal(cachedWorkspace)
        if (!this.isAccountCurrent()) return { status: "cancelled" }

        beginApplyWindow()
        try {
          const applied = await applyWorkspaceBootstrap(workspaceId, bootstrap, fetchStartedAt, {
            generation: this.accountGeneration,
            database: this.accountDatabase,
          })
          if (!this.isAccountCurrent()) return { status: "cancelled" }
          bootstrap = applied.bootstrap

          const stopPublish = getPerfCapture().time("bootstrap.publish")
          const next = bootstrap
          let replaced = false
          queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), (prev?: WorkspaceBootstrap) => {
            if (!applied.anyChanged && prev && bootstrapNonRowFieldsEqual(prev, next)) return prev
            replaced = true
            return next
          })
          stopPublish()
          if (replaced) getPerfCapture().mark("bootstrap.cachePublish", 1)
        } finally {
          endApplyWindow()
        }
      }

      if (!_isReconnect && this.eventGate && bootstrap.syncHead && !this.snapshotRecoveryRequired) {
        this.syncLogCursor?.advance(bootstrap.syncHead)
        this.noteSeenHead(bootstrap.syncHead)
      }
      if (!_isReconnect) this.coldSnapshotSettled = true
      landedBootstrap = bootstrap

      this.lastWorkspaceError = null
      syncStatus.set(`workspace:${workspaceId}`, "synced")

      await this.subscribeMemberStreams(bootstrap.streamMemberships.map((sm) => sm.streamId))
      if (!this.isAccountCurrent()) return { status: "cancelled" }
      return { status: "success" }
    } catch (error) {
      for (const controller of sweep.controllers.values()) controller.abort()
      if (!this.isAccountCurrent()) return { status: "cancelled" }
      this.lastWorkspaceError = error
      console.error("Workspace bootstrap failed", { workspaceId, isReconnect: _isReconnect, forceFull, error })
      if (!_isReconnect) this.coldSnapshotSettled = true
      try {
        const hasCachedData = (await this.accountDatabase.workspaces.get(workspaceId)) !== undefined
        if (!this.isAccountCurrent()) return { status: "cancelled" }
        syncStatus.set(`workspace:${workspaceId}`, hasCachedData ? "stale" : "error")
        for (const streamId of visibleStreamIds) {
          if (syncStatus.get(`stream:${streamId}`) === "syncing") syncStatus.set(`stream:${streamId}`, "stale")
        }

        if (hasCachedData) {
          await this.subscribeMemberStreams(await this.cachedMemberStreamIds())
        } else {
          queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), undefined)
        }
      } catch (fallbackError) {
        if (!this.isAccountCurrent()) return { status: "cancelled" }
        this.lastWorkspaceError = fallbackError
        syncStatus.set(`workspace:${workspaceId}`, "stale")
        return { status: "error", error: fallbackError }
      }
      return !this.isAccountCurrent() ? { status: "cancelled" } : { status: "error", error }
    } finally {
      if (this.fullSweep === sweep) this.fullSweep = null
      if (!_isReconnect) this.settleColdSweep(sweptStreamIds, landedBootstrap)
    }
  }

  private assertSnapshotHeadAboveCursor(
    isReconnect: boolean,
    localCursor: string | null,
    bootstrap: WorkspaceBootstrap
  ): void {
    if (
      !isReconnect &&
      localCursor !== null &&
      bootstrap.syncHead &&
      BigInt(bootstrap.syncHead) < BigInt(localCursor)
    ) {
      throw new Error(`Bootstrap snapshot head ${bootstrap.syncHead} is below the local sync cursor ${localCursor}`)
    }
  }

  private async holdWriteForCachedReveal(cachedWorkspace: unknown): Promise<void> {
    const { workspaceId } = this.deps
    const [unreadState, metadata, sidebarConfig] = await Promise.all([
      db.unreadState.get(workspaceId),
      db.workspaceMetadata.get(workspaceId),
      db.sidebarConfigs.get(workspaceId),
    ])
    const canRevealFromCache = !!cachedWorkspace && !!unreadState && !!metadata && !!sidebarConfig
    if (canRevealFromCache) await waitForInitialReveal(workspaceId)
  }

  private async slimReconnectBootstrap(): Promise<BootstrapOutcome> {
    const generation = this.recoveryGeneration
    const signal = this.recoveryAbort.signal
    const current = () => this.isAccountCurrent() && generation === this.recoveryGeneration
    const { workspaceId, syncStatus } = this.deps
    syncStatus.set(`workspace:${workspaceId}`, "syncing")

    try {
      if (this.socket?.connected) {
        await awaitRecovery(joinRoomBestEffort(this.socket, `ws:${workspaceId}`, "SyncEngine"), signal)
      }
      if (!current()) return { status: "cancelled" }

      if (this.socket?.connected) {
        await this.syncBoardStreams(this.getVisibleServerStreamIds(), { refreshPersisted: true })
      } else {
        await mapBounded(
          this.getVisibleServerStreamIds().filter((id) => this.isForegroundStream(id)),
          async (streamId) => {
            if (current()) await this.refreshStreamAfterNavigation(streamId)
          }
        )
      }
      if (!current()) return { status: "cancelled" }

      if (this.socket?.connected) await this.subscribeMemberStreams(await this.cachedMemberStreamIds())
      if (!current()) return { status: "cancelled" }

      this.lastWorkspaceError = null
      syncStatus.set(`workspace:${workspaceId}`, "synced")
      return { status: "success" }
    } catch (error) {
      if (!current()) return { status: "cancelled" }
      this.lastWorkspaceError = error
      syncStatus.set(`workspace:${workspaceId}`, "stale")
      return { status: "error", error }
    }
  }

  private runBootstrap(isReconnect: boolean, opts?: { forceFull?: boolean }): Promise<BootstrapOutcome> {
    const forceFull = opts?.forceFull ?? false
    if (this.activeBootstrap) {
      if (isReconnect) {
        if (forceFull) this.queuedReconnectForceFull = true
        if (!this.queuedReconnectBootstrap) {
          const chained = this.activeBootstrap.then(() => {
            const queuedForceFull = this.queuedReconnectForceFull
            this.queuedReconnectBootstrap = null
            this.queuedReconnectForceFull = false
            return this.runBootstrap(true, { forceFull: queuedForceFull })
          })
          this.queuedReconnectBootstrap = chained
        }
      } else if (!this.coldSweepSettled) {
        return this.activeBootstrap.finally(() => this.settleColdSweep())
      }
      return this.queuedReconnectBootstrap ?? this.activeBootstrap
    }

    const bootstrapPromise = this.bootstrapWorkspace(isReconnect, forceFull).finally(() => {
      if (this.activeBootstrap === bootstrapPromise) {
        this.activeBootstrap = null
      }
    })

    this.activeBootstrap = bootstrapPromise
    return bootstrapPromise
  }

  private isForegroundStream(streamId: string): boolean {
    return this.currentStreamId === streamId || this.visibleStreamIds.includes(streamId)
  }

  private getVisibleServerStreamIds(): string[] {
    const streamIds = [
      ...(this.currentStreamId ? [this.currentStreamId] : []),
      ...this.visibleStreamIds,
      ...this.boardStreamIds,
      ...this.panelStreamIds,
    ]
    return Array.from(new Set(streamIds.filter(isServerStreamId)))
  }

  private async subscribeMemberStreams(streamIds: string[]): Promise<void> {
    await Promise.all(streamIds.map((streamId) => this.ensureStreamSubscription(streamId, { awaitJoin: true })))
  }

  private syncBoardStreams(streamIds: string[], options?: { refreshPersisted?: boolean }): Promise<string[]> {
    const generation = this.recoveryGeneration
    const signal = this.recoveryAbort.signal
    const drain = this.boardDrain.then(async () => {
      try {
        return await awaitRecovery(this.performBoardSync(streamIds, generation, options), signal)
      } catch (error) {
        if (signal.aborted && error === signal.reason) return []
        throw error
      }
    })
    this.boardDrain = drain.catch(() => undefined)
    return drain
  }

  private async performBoardSync(
    streamIds: string[],
    generation: number,
    options?: { refreshPersisted?: boolean }
  ): Promise<string[]> {
    const current = () => this.isAccountCurrent() && generation === this.recoveryGeneration && !!this.socket?.connected
    const declared = (id: string) => this.getVisibleServerStreamIds().includes(id)
    const missed: string[] = []
    await mapBounded(streamIds, async (streamId) => {
      if (!current() || !declared(streamId)) return
      if (
        !options?.refreshPersisted &&
        this.subscribedStreams.has(streamId) &&
        (await getLatestPersistedSequence(this.workspaceId, streamId)) !== null
      )
        return
      if (!current() || !declared(streamId)) return
      if (!(await this.refreshStreamAfterNavigation(streamId, generation))) missed.push(streamId)
    })
    return missed
  }

  private async cachedMemberStreamIds(): Promise<string[]> {
    const memberships = await db.streamMemberships.where("workspaceId").equals(this.deps.workspaceId).toArray()
    return memberships.map((membership) => membership.streamId)
  }

  private async joinStreamForCatchUp(streamId: string): Promise<string | null> {
    const capture = getPerfCapture()
    const stopSettle = capture.time("stream.catchupSettle")
    await this.liveCommitBatch.settle(streamId)
    stopSettle()
    const stopCursorRead = capture.time("stream.cursorRead")
    const after = await getLatestPersistedSequence(this.workspaceId, streamId)
    stopCursorRead()
    const stopJoin = capture.time("stream.roomJoin")
    await this.ensureStreamSubscription(streamId, { awaitJoin: true })
    stopJoin()
    return after
  }

  private async ensureStreamSubscription(streamId: string, options?: { awaitJoin?: boolean }): Promise<void> {
    if (!this.socket || this.isDestroyed) return

    if (!this.subscribedStreams.has(streamId)) {
      this.subscribedStreams.add(streamId)
      const cleanup = registerStreamSocketHandlers(
        this.liveEventSource(this.socket),
        this.deps.workspaceId,
        streamId,
        this.deps.queryClient,
        {
          onSequenceGap: ({ streamId: gapStreamId, afterSequence }) =>
            void this.backfillStreamGap(gapStreamId, afterSequence),
          liveWrites: this.liveCommitBatch,
        }
      )
      this.streamHandlerCleanups.set(streamId, cleanup)
      getPerfCapture().mark("stream.subscriptions", this.streamHandlerCleanups.size)
    }

    const room = `ws:${this.deps.workspaceId}:stream:${streamId}`
    if (options?.awaitJoin) {
      await joinRoomBestEffort(this.socket, room, "SyncEngine")
      return
    }

    joinRoomFireAndForget(this.socket, room, new AbortController().signal, "SyncEngine")
  }

  private refreshStreamAfterNavigation(streamId: string, recoveryGeneration?: number): Promise<boolean> {
    if (this.isDestroyed || !isServerStreamId(streamId)) return Promise.resolve(false)
    if (!this.coldSweepSettled && (this.coldSweepStreamIds === null || this.coldSweepStreamIds.has(streamId))) {
      this.refreshesDeferredBySweep.add(streamId)
      return Promise.resolve(false)
    }

    if (!this.socket || !this.socket.connected) {
      return this.warmStreamOverHttp(streamId).then(() => false)
    }

    const existing = this.activeStreamRefreshes.get(streamId)
    if (existing) {
      if (existing.startedGeneration !== this.recoveryGeneration) {
        return existing.promise.then(() => {
          if (
            !this.isAccountCurrent() ||
            !this.socket?.connected ||
            (recoveryGeneration === undefined
              ? !this.isForegroundStream(streamId)
              : !this.getVisibleServerStreamIds().includes(streamId)) ||
            (recoveryGeneration !== undefined && recoveryGeneration !== this.recoveryGeneration)
          )
            return false
          return this.refreshStreamAfterNavigation(streamId, recoveryGeneration)
        })
      }
      return recoveryGeneration === undefined
        ? existing.promise
        : this.joinStreamForCatchUp(streamId).then(() => existing.promise)
    }

    const refresh: StreamRefresh = {
      promise: Promise.resolve(false),
      controller: new AbortController(),
      generation: this.isForegroundStream(streamId) ? undefined : recoveryGeneration,
      startedGeneration: this.recoveryGeneration,
    }
    refresh.promise = this.performStreamRefresh(streamId, refresh).finally(() => {
      if (this.activeStreamRefreshes.get(streamId) === refresh) {
        this.activeStreamRefreshes.delete(streamId)
      }
    })
    this.activeStreamRefreshes.set(streamId, refresh)
    return refresh.promise
  }

  private async performStreamRefresh(streamId: string, refresh: StreamRefresh): Promise<boolean> {
    const { workspaceId, syncStatus, streamService, queryClient } = this.deps
    const key = `stream:${streamId}`

    syncStatus.set(key, "syncing")
    syncStatus.setError(key, null)

    try {
      const queryKey = streamKeys.bootstrap(workspaceId, streamId)
      const previousBootstrap = queryClient.getQueryData<CachedStreamBootstrap>(queryKey)
      const cursor = await awaitRecovery(this.joinStreamForCatchUp(streamId), refresh.controller.signal)
      if (!this.isAccountCurrent() || refresh.controller.signal.aborted) return false
      if (
        refresh.generation !== undefined &&
        (refresh.generation !== this.recoveryGeneration ||
          !this.socket?.connected ||
          !this.getVisibleServerStreamIds().includes(streamId))
      )
        return false
      const after = previousBootstrap ? cursor : null

      const fetchStartedAt = Date.now()
      const cursorParams = after ? { after } : undefined
      const params =
        refresh.generation === undefined ? cursorParams : { ...cursorParams, signal: refresh.controller.signal }
      const bootstrap = await awaitRecovery(
        streamService.bootstrap(workspaceId, streamId, params),
        refresh.controller.signal
      )
      if (!this.isAccountCurrent() || refresh.controller.signal.aborted) return false
      await applyStreamBootstrap(workspaceId, streamId, bootstrap, { fetchStartedAt, queryClient })
      if (!this.isAccountCurrent() || refresh.controller.signal.aborted) return false

      queryClient.setQueryData<CachedStreamBootstrap>(queryKey, (currentBootstrap) =>
        toCachedStreamBootstrap(bootstrap, currentBootstrap ?? previousBootstrap, {
          incrementWindowVersionOnReplace: bootstrap.syncMode === "replace",
        })
      )
      syncStatus.set(key, "synced")
      return true
    } catch (error) {
      if (!this.isAccountCurrent() || refresh.controller.signal.aborted) return false
      this.applyReconnectStreamError(streamId, error)
      syncStatus.set(key, syncStatus.getError(key) ? "error" : "stale")
      return false
    } finally {
      if (this.activeStreamRefreshes.get(streamId) === refresh && syncStatus.get(key) === "syncing") {
        syncStatus.set(key, "stale")
      }
    }
  }

  private warmStreamOverHttp(streamId: string): Promise<void> {
    if (!this.isAccountCurrent() || !isServerStreamId(streamId)) {
      return Promise.resolve()
    }

    const existing = this.activeWarmFetches.get(streamId)
    if (existing) return existing

    const warm = this.performHttpWarmFetch(streamId).finally(() => {
      if (this.activeWarmFetches.get(streamId) === warm) {
        this.activeWarmFetches.delete(streamId)
      }
    })
    this.activeWarmFetches.set(streamId, warm)
    return warm
  }

  private async performHttpWarmFetch(streamId: string): Promise<void> {
    const { workspaceId, streamService, queryClient } = this.deps

    try {
      const after = await getLatestPersistedSequence(this.workspaceId, streamId, this.accountDatabase)
      if (after === null || !this.isAccountCurrent()) return

      const fetchStartedAt = Date.now()
      const bootstrap = await streamService.bootstrap(workspaceId, streamId, { after })
      if (!this.isAccountCurrent()) return
      await applyStreamBootstrap(workspaceId, streamId, bootstrap, { fetchStartedAt, queryClient })
      if (!this.isAccountCurrent()) return

      const queryKey = streamKeys.bootstrap(workspaceId, streamId)
      queryClient.setQueryData<CachedStreamBootstrap>(queryKey, (currentBootstrap) =>
        currentBootstrap
          ? toCachedStreamBootstrap(bootstrap, currentBootstrap, {
              incrementWindowVersionOnReplace: bootstrap.syncMode === "replace",
            })
          : currentBootstrap
      )
    } catch {}
  }

  private applyReconnectStreamError(streamId: string, error: unknown): void {
    const key = `stream:${streamId}`
    if (ApiError.isApiError(error) && (error.status === 403 || error.status === 404)) {
      this.deps.syncStatus.setError(key, { status: error.status, error })
      return
    }

    this.deps.syncStatus.setError(key, null)
  }

  private liveEventSource(socket: Socket): SyncEventSource {
    return this.eventGate ?? socket
  }

  private trackHeartbeat(socket: Socket): void {
    this.cleanupHeartbeatTracking()
    const listener = (payload: { workspaceId?: unknown; head?: unknown } | undefined) => {
      this.handleHeartbeat(payload)
    }
    socket.on("sync:heartbeat", listener)
    this.heartbeatCleanup = () => socket.off("sync:heartbeat", listener)
  }

  private handleHeartbeat(payload: { workspaceId?: unknown; head?: unknown } | undefined): void {
    if (this.isDestroyed) return
    if (!payload || payload.workspaceId !== this.workspaceId || typeof payload.head !== "string") return
    const head = parseHeartbeatHead(payload.head)
    if (head === null) return
    const position = this.heartbeatPosition()
    if (position === null || head <= position) return

    if (this.pendingHeartbeatHead === null || head > this.pendingHeartbeatHead) {
      this.pendingHeartbeatHead = head
    }
    this.heartbeatGraceTimer ??= setTimeout(() => {
      this.heartbeatGraceTimer = null
      const pending = this.pendingHeartbeatHead
      this.pendingHeartbeatHead = null
      if (pending === null || this.isDestroyed) return
      const current = this.heartbeatPosition()
      if (current !== null && pending <= current) return
      this.beginCatchUpCycle()
      void this.runCatchUp("heartbeat")
    }, HEARTBEAT_GRACE_MS)
  }

  private heartbeatPosition(): bigint | null {
    const cursor = this.syncLogCursor?.get()
    if (cursor == null) return null
    const cursorValue = BigInt(cursor)
    return this.lastSeenHead !== null && this.lastSeenHead > cursorValue ? this.lastSeenHead : cursorValue
  }

  private noteSeenHead(head: string): void {
    const value = parseHeartbeatHead(head)
    if (value === null) return
    if (this.lastSeenHead === null || value > this.lastSeenHead) {
      this.lastSeenHead = value
    }
  }

  private cleanupHeartbeatTracking(): void {
    if (this.heartbeatCleanup) {
      this.heartbeatCleanup()
      this.heartbeatCleanup = null
    }
    if (this.heartbeatGraceTimer) {
      clearTimeout(this.heartbeatGraceTimer)
      this.heartbeatGraceTimer = null
    }
    this.pendingHeartbeatHead = null
  }

  private isAccountCurrent(): boolean {
    if (this.isDestroyed) return false
    if (getAccountGeneration() === this.accountGeneration) return true
    this.destroy()
    return false
  }

  private beginCatchUpCycle(): void {
    if (!this.eventGate) return
    this.eventGate.pause()
    this.catchUpCycle += 1
  }

  private scheduleSnapshotRecovery(cycle: number, delay?: number): void {
    if (!this.isAccountCurrent() || cycle !== this.catchUpCycle || !this.snapshotRecoveryRequired) return
    if (this.snapshotRecoveryTimer) {
      if (this.snapshotRecoveryCycle === cycle) return
      clearTimeout(this.snapshotRecoveryTimer)
    }
    const retryDelay = delay ?? Math.min(5_000, 250 * 2 ** this.snapshotRecoveryAttempts)
    if (delay === undefined) this.snapshotRecoveryAttempts += 1
    this.snapshotRecoveryCycle = cycle
    this.snapshotRecoveryTimer = setTimeout(() => {
      this.snapshotRecoveryTimer = null
      this.snapshotRecoveryCycle = null
      if (!this.isAccountCurrent() || cycle !== this.catchUpCycle || !this.snapshotRecoveryRequired) return
      this.snapshotRecoveryBackoffRequired = false
      void this.runCatchUp("snapshot-retry")
    }, retryDelay)
  }

  private async initializeActiveCursor(): Promise<void> {
    const cursorStore = (this.syncLogCursor ??= new SyncLogCursor(this.workspaceId))
    try {
      await cursorStore.load()
      if (cursorStore.get() !== null || this.isDestroyed) return
      if (!this.coldSnapshotSettled) return
      const abort = (this.catchUpAbort ??= new AbortController())
      const { head } = await this.deps.syncService!.catchUp(this.workspaceId, { after: "0", limit: 1 }, abort.signal)
      if (this.isDestroyed) return
      cursorStore.advance(head)
      this.noteSeenHead(head)
      console.info("Sync cursor seeded from head", { workspaceId: this.workspaceId, head })
    } catch (error) {
      if (this.isDestroyed) return
      console.error("Sync cursor initialization failed", { workspaceId: this.workspaceId, error })
    }
  }

  private runCatchUp(trigger: string): Promise<void> {
    if (!this.eventGate || this.isDestroyed) return Promise.resolve()
    if (this.activeCatchUp) {
      if (this.activeCatchUpCycle === this.catchUpCycle) return this.activeCatchUp
      this.queuedCatchUp ??= this.activeCatchUp
        .catch(() => {})
        .then(() => {
          this.queuedCatchUp = null
          return this.runCatchUp(trigger)
        })
      return this.queuedCatchUp
    }

    const cycle = this.catchUpCycle
    this.activeCatchUpCycle = cycle
    const abort = new AbortController()
    this.catchUpAbort = abort
    const promise = this.performActiveCatchUp(trigger, abort.signal, cycle)
      .catch((error) => {
        if (this.isDestroyed) return
        if (this.snapshotRecoveryRequired && cycle === this.catchUpCycle) {
          this.snapshotRecoveryBackoffRequired = true
        }
        console.error("Sync catch-up failed", {
          workspaceId: this.workspaceId,
          trigger,
          error,
        })
      })
      .finally(() => {
        if (this.activeCatchUp === promise) this.activeCatchUp = null
        if (this.catchUpAbort === abort) this.catchUpAbort = null
        if (
          this.snapshotRecoveryRequired &&
          this.isAccountCurrent() &&
          cycle === this.catchUpCycle &&
          !this.activeCatchUp
        ) {
          this.scheduleSnapshotRecovery(cycle, this.snapshotRecoveryBackoffRequired ? undefined : 0)
        }
      })
    this.activeCatchUp = promise
    return promise
  }

  private async refetchReplayHealedQueries(): Promise<void> {
    const { queryClient } = this.deps
    const keys = replayHealedQueryKeys(this.workspaceId)
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, refetchType: "none" })))

    const activeQueries = () =>
      keys.flatMap((queryKey) => queryClient.getQueryCache().findAll({ queryKey, type: "active" }))
    const awaitWithoutPausedFetch = async (operation: () => Promise<void>): Promise<void> => {
      let rejectPaused: ((error: Error) => void) | undefined
      const paused = new Promise<never>((_resolve, reject) => {
        rejectPaused = reject
      })
      const failIfPaused = () => {
        if (activeQueries().some((query) => query.state.fetchStatus === "paused")) {
          rejectPaused?.(new Error("Recovery query paused before completing a post-head fetch"))
        }
      }
      const unsubscribe = queryClient.getQueryCache().subscribe(failIfPaused)
      try {
        failIfPaused()
        return await Promise.race([operation(), paused])
      } finally {
        unsubscribe()
      }
    }

    await awaitWithoutPausedFetch(async () => {
      await Promise.all(activeQueries().flatMap((query) => (query.promise ? [query.promise] : [])))
    })
    if (!this.isAccountCurrent()) throw new Error("Account changed during recovery query refresh")
    await awaitWithoutPausedFetch(async () => {
      await Promise.all(
        keys.map((queryKey) =>
          queryClient.refetchQueries({ queryKey, type: "active" }, { cancelRefetch: false, throwOnError: true })
        )
      )
    })
    if (!this.isAccountCurrent()) throw new Error("Account changed during recovery query refresh")
  }

  private async healGapWithSnapshot(head: string, cycle: number): Promise<bigint | null> {
    this.snapshotRecoveryRequired = true
    const [outcome] = await Promise.all([
      this.runBootstrap(true, { forceFull: true }),
      this.refetchReplayHealedQueries(),
    ]).catch((error) => [{ status: "error", error } as BootstrapOutcome])
    if (!this.isAccountCurrent() || outcome.status === "cancelled") return null
    if (outcome.status === "error") {
      this.deps.syncStatus.set(`workspace:${this.workspaceId}`, "stale")
      throw new Error("Forced bootstrap did not land; cursor left at the last applied entry", {
        cause: outcome.error,
      })
    }
    if (cycle !== this.catchUpCycle) return null
    this.syncLogCursor?.advance(head)
    this.noteSeenHead(head)
    this.snapshotRecoveryRequired = false
    this.snapshotRecoveryBackoffRequired = false
    this.snapshotRecoveryAttempts = 0
    return BigInt(head)
  }

  private async performActiveCatchUp(trigger: string, signal: AbortSignal, cycle: number): Promise<void> {
    const syncService = this.deps.syncService!
    const gate = this.eventGate!
    const cursorStore = (this.syncLogCursor ??= new SyncLogCursor(this.workspaceId))
    let appliedThrough: bigint | null = null

    try {
      await this.liveCommitBatch.flush()
    } catch (error) {
      console.error("Live commit batch pre-catch-up flush failed", { workspaceId: this.workspaceId, error })
    }

    const catchUpBatch = new CatchUpBatch(this.deps.queryClient, this.workspaceId)
    this.activeCatchUpBatch = catchUpBatch

    const capture = getPerfCapture()
    const stopReplay = capture.time("catchup.replay")
    let fetched = 0

    let holdingApplyWindow = false
    const holdApplyWindow = () => {
      if (holdingApplyWindow) return
      holdingApplyWindow = true
      beginApplyWindow()
    }
    const releaseApplyWindow = () => {
      if (!holdingApplyWindow) return
      holdingApplyWindow = false
      endApplyWindow()
    }
    try {
      await cursorStore.load()
      const cursorBefore = cursorStore.get()
      if (cursorBefore === null) {
        if (this.snapshotRecoveryRequired && cycle === this.catchUpCycle) {
          if (!this.coldSnapshotSettled) {
            this.snapshotRecoveryBackoffRequired = true
            return
          }
          const response = await syncService.catchUp(this.workspaceId, { after: "0", limit: 1 }, signal)
          if (!this.isAccountCurrent()) return
          appliedThrough = await this.healGapWithSnapshot(response.head, cycle)
          return
        }
        await this.initializeActiveCursor()
        return
      }

      let cursor = cursorBefore
      appliedThrough = BigInt(cursorBefore)
      let head = cursorBefore
      let pages = 0
      const byEventType: Record<string, number> = {}

      while (pages < MAX_CATCHUP_PAGES) {
        const response = await syncService.catchUp(
          this.workspaceId,
          { after: cursor, limit: CATCHUP_PAGE_LIMIT },
          signal
        )
        if (!this.isAccountCurrent()) return
        head = response.head
        if (this.snapshotRecoveryRequired && cycle === this.catchUpCycle) {
          appliedThrough = await this.healGapWithSnapshot(response.head, cycle)
          return
        }
        if (response.requiresBootstrap) {
          console.info("Sync catch-up below retention floor; re-bootstrapping", {
            workspaceId: this.workspaceId,
            trigger,
            cursorBefore,
            head: response.head,
          })
          appliedThrough = await this.healGapWithSnapshot(response.head, cycle)
          return
        }
        if (response.entries.length === 0) {
          this.noteSeenHead(response.head)
          break
        }

        if (pages === 0 && response.entries.length >= CATCHUP_COLLAPSE_THRESHOLD) {
          capture.mark("catchup.collapse", response.entries.length)
          console.info("Sync catch-up gap large; collapsing to a full bootstrap", {
            workspaceId: this.workspaceId,
            trigger,
            cursorBefore,
            head: response.head,
            firstPageEntries: response.entries.length,
          })
          appliedThrough = await this.healGapWithSnapshot(response.head, cycle)
          return
        }

        if (pages === 0) capture.mark("catchup.serialReplay", response.entries.length)
        pages += 1
        fetched += response.entries.length
        holdApplyWindow()
        for (const entry of response.entries) {
          if (this.isDestroyed) return
          byEventType[entry.eventType] = (byEventType[entry.eventType] ?? 0) + 1
          const payload =
            typeof entry.payload === "object" && entry.payload !== null
              ? { ...entry.payload, syncId: entry.syncId }
              : entry.payload
          const stopEntry = capture.time("catchup.entryApply")
          try {
            await gate.dispatch(entry.eventType, payload)
          } catch (error) {
            if (this.failedEntrySyncId !== entry.syncId) {
              this.failedEntrySyncId = entry.syncId
              throw error
            }
            console.error("Sync catch-up entry failed twice; healing with a snapshot", {
              workspaceId: this.workspaceId,
              trigger,
              syncId: entry.syncId,
              eventType: entry.eventType,
              error,
            })
            releaseApplyWindow()
            appliedThrough = await this.healGapWithSnapshot(head, cycle)
            return
          } finally {
            stopEntry()
          }
          this.failedEntrySyncId = null
          cursorStore.advance(entry.syncId)
          appliedThrough = BigInt(entry.syncId)
          cursor = entry.syncId
        }
        if (response.entries.length < CATCHUP_PAGE_LIMIT) break
      }

      if (fetched > 0 || trigger !== "connect") {
        console.info("Sync active catch-up", {
          workspaceId: this.workspaceId,
          trigger,
          cursorBefore,
          cursorAfter: cursor,
          head,
          fetched,
          pages,
          byEventType,
          truncated: pages >= MAX_CATCHUP_PAGES,
        })
      }
    } catch (error) {
      capture.mark("catchup.abandoned", fetched)
      throw error
    } finally {
      if (this.activeCatchUpBatch === catchUpBatch) this.activeCatchUpBatch = null
      if (this.isAccountCurrent()) {
        try {
          await catchUpBatch.flush()
        } catch (error) {
          console.error("Sync catch-up batch flush failed", { workspaceId: this.workspaceId, error })
          void this.runBootstrap(true, { forceFull: true })
        }
      }

      try {
        if (!this.snapshotRecoveryRequired && !this.isDestroyed && this.catchUpCycle === cycle) {
          if (gate.hasBuffered()) holdApplyWindow()
          const through = appliedThrough
          await gate.resume((_eventType, syncId) => through === null || syncId > through)
        }
      } finally {
        if (holdingApplyWindow) {
          await whenReadsSettled()
          endApplyWindow()
        }
        stopReplay()
      }
    }
  }

  private cleanupWorkspaceHandlers(): void {
    if (this.workspaceHandlerCleanup) {
      this.workspaceHandlerCleanup()
      this.workspaceHandlerCleanup = null
    }
  }

  private cleanupStreamHandlers(): void {
    for (const cleanup of this.streamHandlerCleanups.values()) cleanup()
    this.streamHandlerCleanups.clear()
    getPerfCapture().mark("stream.subscriptions", this.streamHandlerCleanups.size)
    this.subscribedStreams.clear()
  }

  private cleanupAllHandlers(): void {
    this.cleanupWorkspaceHandlers()
    this.cleanupStreamHandlers()
    this.cleanupHeartbeatTracking()
  }
}

function parseHeartbeatHead(value: string): bigint | null {
  try {
    return BigInt(value)
  } catch {
    console.warn("Sync: ignoring malformed heartbeat head", { value })
    return null
  }
}

interface BootstrapClaim<T> {
  promise: Promise<T | null>
  resolve: (bootstrap: T | null) => void
  reject: (error: unknown) => void
}

function createBootstrapClaim<T>(): BootstrapClaim<T> {
  let resolve: BootstrapClaim<T>["resolve"] = () => {}
  let reject: BootstrapClaim<T>["reject"] = () => {}
  const promise = new Promise<T | null>((res, rej) => {
    resolve = res
    reject = rej
  })
  promise.catch(() => {})
  return { promise, resolve, reject }
}

export const SyncEngineContext = createContext<SyncEngine | null>(null)

export function useSyncEngine(): SyncEngine {
  const engine = useContext(SyncEngineContext)
  if (!engine) throw new Error("useSyncEngine must be used within a SyncEngineContext provider")
  return engine
}

export function useOptionalSyncEngine(): SyncEngine | null {
  return useContext(SyncEngineContext)
}
