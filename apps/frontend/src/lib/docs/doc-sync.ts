import * as Y from "yjs"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import type { DocUpdatedPayload } from "@threahq/types"
import { ApiError, isPermanentApiError } from "@/api/client"
import { docsApi } from "@/api/docs"
import { getActiveDb } from "@/db"
import { enqueueDocUpdate } from "@/sync/operation-queue"
import { applyServerUpdate } from "./block-rescue"
import { rowsAfter } from "./doc-delivery"
import { dexieDocLocalCopies, docLockName, type DocLocalCopies } from "./doc-local-copy"

export const REMOTE_ORIGIN = Symbol("doc-sync-remote")
const LEADER_ORIGIN = Symbol("doc-sync-leader")
const TAB_ORIGIN = Symbol("doc-sync-tab")

export const FLUSH_CAP_MS = 2500
export const LOCAL_COPY_SAVE_MS = 1000
const MAX_BACKOFF_MS = 10_000
const BOUNDARY_TEXT = /[\s\p{P}]$/u

export type DocSyncStatus = { phase: "loading" } | { phase: "ready" } | { phase: "error"; error: unknown }

export type DocsApi = Pick<typeof docsApi, "get" | "listUpdates" | "postUpdate">

type TabMessage =
  | { kind: "hello" }
  | { kind: "edit"; update: Uint8Array }
  | { kind: "retry" }
  | { kind: "state"; update: Uint8Array }
  | { kind: "update"; update: Uint8Array }
  | { kind: "status"; phase: DocSyncStatus["phase"] }
  | { kind: "saved" }
  | { kind: "rejected"; status: number; code: string; message: string }
  | { kind: "base"; state: Uint8Array; seq: number }

function tabsName(scope: string, workspaceId: string, docId: string): string {
  return `threa-doc-tabs:${scope}:${workspaceId}:${docId}`
}

function backoffMs(failures: number): number {
  return Math.min(1000 * 2 ** (failures - 1), MAX_BACKOFF_MS)
}

function isBoundary(update: Uint8Array): boolean {
  const { structs, ds } = Y.decodeUpdate(update)
  if (ds.clients.size > 0) return true
  return structs.some((struct) => {
    if (!(struct instanceof Y.Item)) return false
    const { content } = struct
    if (content instanceof Y.ContentString) return BOUNDARY_TEXT.test(content.str)
    return content instanceof Y.ContentType || content instanceof Y.ContentFormat || content instanceof Y.ContentDeleted
  })
}

function isRefusal(error: unknown): error is ApiError {
  return isPermanentApiError(error) && error.status !== 401
}

function isAccessGone(error: unknown): boolean {
  return ApiError.isApiError(error) && (error.status === 403 || error.status === 404)
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index])
}

function unsentSince(doc: Y.Doc, base: Y.Doc): Uint8Array | null {
  if (Y.equalSnapshots(Y.snapshot(doc), Y.snapshot(base))) return null
  return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(base))
}

function sameStatus(a: DocSyncStatus, b: DocSyncStatus): boolean {
  if (a.phase !== b.phase) return false
  if (a.phase === "error" && b.phase === "error") return a.error === b.error
  return true
}

export class DocSync {
  private readonly workspaceId: string
  private readonly docId: string
  private readonly ydoc: Y.Doc
  private readonly serverDoc = new Y.Doc()
  private readonly api: DocsApi
  private readonly localCopies: DocLocalCopies
  private readonly onRejected?: (refusal: ApiError) => void
  private readonly onLost?: (error: unknown) => void
  private readonly onSaved?: () => void
  private readonly kickOperationQueue: () => void
  private readonly listeners = new Set<() => void>()
  private status: DocSyncStatus = { phase: "loading" }
  private seq: number | null = null
  private highestSeen = 0
  private unacked: Uint8Array[] = []
  private capTimer: ReturnType<typeof setTimeout> | null = null
  private flushRun: Promise<void> | null = null
  private flushAgain = false
  private catchUpTimer: ReturnType<typeof setTimeout> | null = null
  private catchUpFailures = 0
  private catchUpRun: Promise<void> | null = null
  private catchUpAgain = false
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private keepLocalCopy = true
  private restoredQueueIds: string[] = []
  private refused = false
  private releaseDocLock: () => void = () => {}
  private stopped = false
  private readonly tabScope: string
  private role: "electing" | "leader" | "follower" = "electing"
  private sending = false
  private tabs: BroadcastChannel | null = null
  private leaderDoc: Y.Doc | null = null
  private relayed: Uint8Array[] = []
  private leaderBase: { state: Uint8Array; seq: number } | null = null
  private postedBaseSeq: number | null = null
  private readonly stopLeading = new AbortController()

  constructor(params: {
    workspaceId: string
    docId: string
    ydoc: Y.Doc
    api?: DocsApi
    localCopies?: DocLocalCopies
    onRejected?: (refusal: ApiError) => void
    onLost?: (error: unknown) => void
    onSaved?: () => void
    kickOperationQueue: () => void
    tabScope?: string
  }) {
    this.workspaceId = params.workspaceId
    this.docId = params.docId
    this.ydoc = params.ydoc
    this.api = params.api ?? docsApi
    this.localCopies = params.localCopies ?? dexieDocLocalCopies(getActiveDb())
    this.onRejected = params.onRejected
    this.onLost = params.onLost
    this.onSaved = params.onSaved
    this.kickOperationQueue = params.kickOperationQueue
    this.tabScope = params.tabScope ?? getActiveDb().name
  }

  getStatus = (): DocSyncStatus => this.status

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): Promise<void> {
    this.ydoc.on("update", this.onUpdate)
    return this.holdDocLock().then(() => this.elect())
  }

  retry(): Promise<void> {
    if (this.role !== "leader") {
      this.tell({ kind: "retry" })
      return Promise.resolve()
    }
    return this.load()
  }

  stop(): void {
    if (this.stopped) return
    void this.saveLocalCopy()
    this.stopped = true
    this.ydoc.off("update", this.onUpdate)
    this.clearCapTimer()
    if (this.catchUpTimer) clearTimeout(this.catchUpTimer)
    this.listeners.clear()
    this.handOffUnsent()
    this.sendRelayed()
    this.serverDoc.destroy()
    this.leaderDoc?.destroy()
    this.stopLeading.abort()
    this.tabs?.close()
    this.tabs = null
    this.releaseDocLock()
  }

  private async elect(): Promise<void> {
    if (this.stopped) return
    if (!navigator.locks || typeof BroadcastChannel === "undefined") return this.lead()
    const name = tabsName(this.tabScope, this.workspaceId, this.docId)
    this.tabs = new BroadcastChannel(name)
    this.tabs.onmessage = (event: MessageEvent<TabMessage>) => this.onTabMessage(event.data)
    const leading = new Promise<void>((resolve) => this.stopLeading.signal.addEventListener("abort", () => resolve()))
    const leadsNow = await new Promise<boolean>((resolve) => {
      void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
        resolve(lock !== null)
        return lock ? leading : undefined
      })
    })
    if (this.stopped) return
    if (leadsNow) return this.lead()
    this.role = "follower"
    this.leaderDoc = new Y.Doc()
    this.tell({ kind: "hello" })
    navigator.locks
      .request(name, { signal: this.stopLeading.signal }, () => {
        if (this.stopped || this.refused) return
        void this.takeOver()
        return leading
      })
      .catch(() => {})
  }

  private takeOver(): Promise<void> {
    this.leaderDoc?.destroy()
    this.leaderDoc = null
    this.tell({ kind: "state", update: Y.encodeStateAsUpdate(this.ydoc) })
    this.tell({ kind: "status", phase: this.status.phase })
    return this.lead()
  }

  private async lead(): Promise<void> {
    this.role = "leader"
    try {
      await this.load()
    } finally {
      if (!this.stopped) {
        this.sending = true
        const unsent = unsentSince(this.ydoc, this.serverDoc)
        this.unacked = unsent ? [unsent] : []
        void this.flush()
      }
    }
  }

  private tell(message: TabMessage): void {
    this.tabs?.postMessage(message)
  }

  private onTabMessage(message: TabMessage): void {
    if (this.stopped || this.refused || this.role === "electing") return
    if (this.role === "leader") {
      if (message.kind === "hello") {
        this.tell({ kind: "state", update: Y.encodeStateAsUpdate(this.ydoc) })
        this.tell({ kind: "status", phase: this.status.phase })
        if (this.seq !== null) this.tell({ kind: "base", state: Y.encodeStateAsUpdate(this.serverDoc), seq: this.seq })
      } else if (message.kind === "retry") {
        void this.retry()
      } else if (message.kind === "edit" || message.kind === "update" || message.kind === "state") {
        Y.applyUpdate(this.ydoc, message.update, TAB_ORIGIN)
      }
      return
    }
    if (message.kind === "state" || message.kind === "update") {
      applyServerUpdate(this.ydoc, this.leaderDoc!, message.update, LEADER_ORIGIN, true)
      if (message.kind === "state") {
        this.tell({
          kind: "edit",
          update: Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVectorFromUpdate(message.update)),
        })
      }
    } else if (message.kind === "base") {
      this.leaderBase = { state: message.state, seq: message.seq }
    } else if (message.kind === "status") {
      this.setStatus(
        message.phase === "error"
          ? { phase: "error", error: new Error("The tab leading this doc could not load it") }
          : { phase: message.phase }
      )
    } else if (message.kind === "saved") {
      this.onSaved?.()
    } else if (message.kind === "rejected") {
      this.refused = true
      this.onRejected?.(new ApiError(message.status, message.code, message.message))
    }
  }

  private relay(update: Uint8Array): void {
    if (!this.tabs) return
    this.relayed.push(update)
    if (this.relayed.length === 1) queueMicrotask(() => this.sendRelayed())
  }

  private sendRelayed(): void {
    if (this.relayed.length === 0) return
    this.tell({ kind: "update", update: Y.mergeUpdates(this.relayed) })
    this.relayed = []
  }

  private holdDocLock(): Promise<void> {
    if (!navigator.locks) return Promise.resolve()
    const released = new Promise<void>((release) => (this.releaseDocLock = release))
    return new Promise((granted) => {
      void navigator.locks.request(docLockName(this.workspaceId, this.docId), { mode: "shared" }, () => {
        granted()
        return released
      })
    })
  }

  flush(): Promise<void> {
    if (this.stopped || !this.sending) return Promise.resolve()
    this.clearCapTimer()
    if (this.flushRun) {
      this.flushAgain = true
      return this.flushRun
    }
    if (this.unacked.length === 0) return Promise.resolve()
    this.flushRun = this.runFlush()
    return this.flushRun
  }

  queueUnsent(): void {
    if (this.stopped) return
    void this.saveLocalCopy()
    this.handOffUnsent()
  }

  private handOffUnsent(): void {
    if (this.refused) return
    let unsent: Uint8Array | null
    if (this.role === "follower") unsent = unsentSince(this.ydoc, this.leaderDoc!)
    else if (!this.sending) unsent = unsentSince(this.ydoc, this.serverDoc)
    else unsent = this.unacked.length > 0 ? Y.mergeUpdates(this.unacked) : null
    if (unsent) void this.handOff(unsent)
  }

  receive = (payload: DocUpdatedPayload): void => {
    if (payload.workspaceId !== this.workspaceId || payload.streamId !== this.docId || this.stopped) return
    this.highestSeen = Math.max(this.highestSeen, payload.seq)
    if (this.seq === null || payload.seq <= this.seq) return
    if (payload.seq === this.seq + 1) {
      this.applyRemote(payload.update)
      this.seq = payload.seq
      return
    }
    void this.catchUp()
  }

  catchUp(): Promise<void> {
    if (this.seq === null || this.stopped) return Promise.resolve()
    if (this.catchUpRun) {
      this.catchUpAgain = true
      return this.catchUpRun
    }
    this.catchUpRun = this.runCatchUp()
    return this.catchUpRun
  }

  private get hasLocalEdits(): boolean {
    return this.unacked.length > 0 || !sameBytes(Y.encodeStateVector(this.ydoc), Y.encodeStateVector(this.serverDoc))
  }

  private get hasMissed(): boolean {
    return this.seq !== null && this.highestSeen > this.seq
  }

  private async load(): Promise<void> {
    const restored = this.seq === null && (await this.restoreLocalCopy())
    if (this.stopped) return
    this.setStatus({ phase: restored ? "ready" : "loading" })
    try {
      if (restored) await this.fetchMissed(this.seq!)
      else await this.reload()
    } catch (error) {
      if (this.stopped || (restored && !isPermanentApiError(error))) return
      if (isAccessGone(error)) void this.dropLocalCopy()
      this.setStatus({ phase: "error", error })
      return
    }
    if (this.stopped) return
    this.setStatus({ phase: "ready" })
    this.scheduleSave()
    if (this.hasMissed) void this.catchUp()
  }

  private async restoreLocalCopy(): Promise<boolean> {
    let copy
    try {
      copy = await this.localCopies.read(this.workspaceId, this.docId)
    } catch (error) {
      console.warn("Doc local copy could not be read", { docId: this.docId, error })
      return false
    }
    const base = this.leaderBase
    if (base && (!copy || copy.seq < base.seq)) copy = { unsent: [], queuedIds: [], ...copy, ...base }
    if (!copy || this.stopped || this.seq !== null) return false
    Y.applyUpdate(this.serverDoc, copy.state, REMOTE_ORIGIN)
    Y.applyUpdate(this.ydoc, Y.mergeUpdates([copy.state, ...copy.unsent]), REMOTE_ORIGIN)
    this.unacked.push(...copy.unsent)
    this.restoredQueueIds = copy.queuedIds
    this.seq = copy.seq
    return true
  }

  private async reload(): Promise<void> {
    const stateVector = this.seq === null ? undefined : bytesToBase64(Y.encodeStateVector(this.serverDoc))
    const doc = await this.api.get(this.workspaceId, this.docId, stateVector)
    if (this.stopped) return
    this.applyRemote(doc.state)
    this.seq = Math.max(this.seq ?? 0, doc.seq)
  }

  private async runCatchUp(): Promise<void> {
    if (this.catchUpTimer) clearTimeout(this.catchUpTimer)
    this.catchUpTimer = null
    try {
      do {
        this.catchUpAgain = false
        if (this.seq === null) return
        try {
          await this.fetchMissed(this.seq)
          this.catchUpFailures = 0
        } catch (error) {
          if (this.stopped) return
          if (isPermanentApiError(error)) {
            if (isAccessGone(error)) void this.dropLocalCopy()
            this.setStatus({ phase: "error", error })
            return
          }
          this.catchUpFailures += 1
          this.catchUpTimer = setTimeout(() => void this.catchUp(), backoffMs(this.catchUpFailures))
          return
        }
      } while (this.catchUpAgain && !this.stopped)
    } finally {
      this.catchUpRun = null
    }
  }

  private async fetchMissed(after: number): Promise<void> {
    for await (const row of rowsAfter(this.api, this.workspaceId, this.docId, after)) {
      if (this.stopped) return
      if (row.seq <= (this.seq ?? after)) continue
      this.applyRemote(row.update)
      this.seq = row.seq
    }
  }

  private onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (this.role === "electing") return
    if (this.role === "follower") {
      if (this.refused) return
      if (origin !== LEADER_ORIGIN) this.tell({ kind: "edit", update })
      return
    }
    if (!this.refused) this.relay(update)
    if (this.seq !== null) this.scheduleSave()
    if (origin === REMOTE_ORIGIN) return
    this.unacked.push(update)
    if (isBoundary(update)) {
      void this.flush()
      return
    }
    this.capTimer ??= setTimeout(() => {
      this.capTimer = null
      void this.flush()
    }, FLUSH_CAP_MS)
  }

  private scheduleSave(): void {
    this.saveTimer ??= setTimeout(() => void this.saveLocalCopy(), LOCAL_COPY_SAVE_MS)
  }

  private async saveLocalCopy(): Promise<void> {
    this.clearSaveTimer()
    if (this.stopped || !this.keepLocalCopy || this.seq === null) return
    const copy = {
      state: Y.encodeStateAsUpdate(this.serverDoc),
      seq: this.seq,
      unsent: this.hasLocalEdits ? Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(this.serverDoc)) : null,
    }
    if (copy.seq !== this.postedBaseSeq) {
      this.postedBaseSeq = copy.seq
      this.tell({ kind: "base", state: copy.state, seq: copy.seq })
    }
    try {
      await this.localCopies.write(this.workspaceId, this.docId, copy)
    } catch (error) {
      console.warn("Doc local copy could not be saved", { docId: this.docId, error })
    }
  }

  private async dropLocalCopy(queuedIds?: string[]): Promise<void> {
    this.keepLocalCopy = false
    this.clearSaveTimer()
    try {
      await this.localCopies.remove(this.workspaceId, this.docId, queuedIds)
    } catch (error) {
      console.warn("Doc local copy could not be removed", { docId: this.docId, error })
    }
  }

  private clearSaveTimer(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
  }

  private clearCapTimer(): void {
    if (this.capTimer) clearTimeout(this.capTimer)
    this.capTimer = null
  }

  private async runFlush(): Promise<void> {
    try {
      do {
        this.flushAgain = false
        if (!navigator.onLine) {
          await this.handOff(Y.mergeUpdates(this.unacked))
          continue
        }
        const carried = new Set(this.unacked)
        try {
          await this.post(Y.mergeUpdates([...carried]))
        } catch (error) {
          if (this.stopped) return
          if (isRefusal(error)) await this.discardRefusedEdits(error)
          else await this.handOff(Y.mergeUpdates(this.unacked))
          continue
        }
        this.unacked = this.unacked.filter((update) => !carried.has(update))
      } while (this.flushAgain && !this.stopped && this.unacked.length > 0)
    } finally {
      this.flushRun = null
    }
  }

  private async handOff(update: Uint8Array): Promise<void> {
    try {
      await enqueueDocUpdate(this.workspaceId, this.docId, bytesToBase64(update))
    } catch (error) {
      console.error("Doc edits could not be queued for retry", { docId: this.docId, error })
      if (this.stopped) this.onLost?.(error)
      return
    }
    if (navigator.onLine) this.kickOperationQueue()
  }

  private async post(update: Uint8Array): Promise<void> {
    const before = this.seq
    const result = await this.api.postUpdate(this.workspaceId, this.docId, bytesToBase64(update))
    if (result.applied && before !== null && this.seq === before && result.seq === before + 1) {
      this.seq = result.seq
      Y.applyUpdate(this.serverDoc, update, REMOTE_ORIGIN)
    }
    if (!result.applied) return
    this.scheduleSave()
    this.onSaved?.()
    this.tell({ kind: "saved" })
  }

  private async discardRefusedEdits(error: ApiError): Promise<void> {
    this.refused = true
    this.tell({ kind: "rejected", status: error.status, code: error.code, message: error.message })
    this.unacked = []
    await this.dropLocalCopy(this.restoredQueueIds)
    try {
      await this.reload()
    } catch {
      void this.catchUp()
    }
    if (this.stopped) return
    this.onRejected?.(error)
  }

  private applyRemote(update: string): void {
    const rescue = !this.refused && this.hasLocalEdits
    applyServerUpdate(this.ydoc, this.serverDoc, base64ToBytes(update), REMOTE_ORIGIN, rescue)
  }

  private setStatus(status: DocSyncStatus): void {
    if (sameStatus(status, this.status)) return
    this.status = status
    if (this.role === "leader") this.tell({ kind: "status", phase: status.phase })
    for (const listener of this.listeners) listener()
  }
}
