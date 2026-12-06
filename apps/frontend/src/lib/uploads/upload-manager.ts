/**
 * App-level background upload manager.
 *
 * Uploads are workspace-scoped jobs owned by this module, NOT by any composer:
 * a job's lifetime is independent of component mount, composer clear, and
 * navigation. The flow per job:
 *
 *   1. reserve — POST /attachments/reservations returns a real `attach_…` id
 *      before any byte moves, so a message can bind the id immediately
 *      (send-while-uploading).
 *   2. persist — the file bytes + metadata land in IDB (`uploadJobs`), so a
 *      reload or PWA reopen resumes the transfer (`resumeWorkspaceUploads`).
 *      Multipart uploads persist metadata only; their parts go straight to
 *      storage and the server reports which parts already landed.
 *   3. upload — XHR streams the bytes with real progress, retrying transient
 *      failures with backoff and pausing while offline.
 *   4. settle — success deletes the IDB row; terminal failure marks the job
 *      failed locally AND reports it to the server so every viewer of a
 *      message that bound the id sees "Upload failed" instead of a forever
 *      spinner.
 *
 * Composers hold job references (`useAttachments`); releasing them never
 * aborts the transfer — only an explicit cancel does.
 *
 * E2E: bytes are encrypted before anything leaves the page; IDB holds only
 * ciphertext, and the key/iv ride the existing memory-only ref bridge
 * (`rememberAttachmentRef`) exactly as before.
 */

import { attachmentsApi } from "@/api"
import type { AttachmentMultipartPlan, SignedUploadPartsBody } from "@/api/attachments"
import { ATTACHMENT_SINGLE_REQUEST_MAX_BYTES, AuthErrorCodes } from "@threahq/types"
import { API_BASE, ApiError, isAccountMismatchError } from "@/api/client"
import { reportAccountMismatch } from "@/api/account-assertion"
import { liveQuery, type Subscription } from "dexie"
import { db, type CachedUploadJob } from "@/db"
import type { UploadFileFingerprint } from "@/db/database"
import { formatSizeLimit } from "@/lib/file-size"
import { encryptAttachmentBytes, rememberAttachmentRef } from "@/lib/crypto/attachment-crypto"
import { uploadGalleryType } from "@/components/gallery/upload-preview"
// Namespace import so tests can spy the transport seam (INV-48).
import * as xhrTransport from "./xhr-upload"
import { fileHandleFor, fileHandlePermission } from "./file-handles"
import { XhrNetworkError, type XhrUploadResponse } from "./xhr-upload"

/** The placeholder name/mime the server forces for E2E ciphertext uploads. */
const E2E_CIPHERTEXT_FILENAME = "encrypted"
const E2E_CIPHERTEXT_MIME = "application/octet-stream"

/** Backoff for transient (network / 5xx) failures before going terminal. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000]

/**
 * Backoff for 429s, on the reservation and the byte stream alike. The server's
 * upload window is per-minute and each file costs two requests (reserve +
 * content), so a big batch legitimately overruns it — waiting out the window
 * is normal pacing, not a failure, and it gets a schedule long enough to
 * actually reach the next window instead of burning the network budget in 22s.
 */
const RATE_LIMIT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 60_000]

const MULTIPART_PART_CONCURRENCY = 4
/**
 * Part URLs expire an hour after signing, so each batch is signed just before
 * it is sent and kept small enough for a slow link to finish in time, and
 * never larger than one sign request accepts.
 */
const MULTIPART_PARTS_PER_SIGN = 2 * MULTIPART_PART_CONCURRENCY
/** Re-upload rounds after complete reports missing parts, before giving up. */
const MULTIPART_MISSING_PART_ROUNDS = 2

/** Above this a device copy costs more disk than re-picking the file costs the user. */
const DEVICE_COPY_MAX_BYTES = 1024 * 1024 * 1024
/** Leaves most of the origin's free quota to the app's own caches. */
const DEVICE_COPY_FREE_SPACE_SHARE = 0.25

/**
 * At most this many byte streams in flight; the rest queue FIFO. Reservations
 * stay unqueued — one cheap request each, and the id must land immediately for
 * send-while-uploading. The cap keeps a batch from opening every transfer at
 * once (the `Promise.all` burst that ate the whole rate window in one second).
 */
const MAX_CONCURRENT_TRANSFERS = 3
let activeTransfers = 0
const transferQueue: Array<() => void> = []
/**
 * Bumped by resetUploadManager. A slot release carries the generation it was
 * acquired under; a release from before a reset is ignored — the reset already
 * zeroed the gate, and letting the stale decrement through would grant a
 * fourth stream to a batch started after the reset.
 */
let transferGateGeneration = 0

function acquireTransferSlot(signal: AbortSignal): Promise<number> {
  if (activeTransfers < MAX_CONCURRENT_TRANSFERS) {
    activeTransfers++
    return Promise.resolve(transferGateGeneration)
  }
  return new Promise((resolve, reject) => {
    const grant = () => {
      signal.removeEventListener("abort", onAbort)
      activeTransfers++
      resolve(transferGateGeneration)
    }
    const onAbort = () => {
      const index = transferQueue.indexOf(grant)
      if (index !== -1) transferQueue.splice(index, 1)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    transferQueue.push(grant)
  })
}

function releaseTransferSlot(generation: number): void {
  if (generation !== transferGateGeneration) return
  activeTransfers = Math.max(0, activeTransfers - 1)
  transferQueue.shift()?.()
}

/** `needs_file`: a multipart upload outlived the page that held its File; picking the same file resumes it. */
export type UploadJobStatus = "reserving" | "uploading" | "uploaded" | "error" | "needs_file"

export interface UploadJob {
  /**
   * Stable job key, `temp_…`-shaped so it can double as the chip id until the
   * reservation lands (send paths already exclude `temp_` ids).
   */
  jobId: string
  workspaceId: string
  /** Real `attach_…` id once the reservation lands. */
  attachmentId: string | null
  filename: string
  mimeType: string
  sizeBytes: number
  e2e: boolean
  status: UploadJobStatus
  /** Bytes-on-the-wire fraction, 0..1. */
  progress: number
  error?: string
  /** Local object URL for previewable files; revoked when the job is freed. */
  previewUrl?: string
  /**
   * No composer holds this job anymore (sent, or the draft was cleared).
   * Released jobs free their resources when they settle successfully; failed
   * ones stay so the timeline chip can offer a retry with the local bytes.
   */
  released: boolean
  /**
   * The failure was network-class (connection drop / 5xx / 429 exhausted) —
   * the bytes are fine and a retry can succeed. Drives the auto-heal on the
   * `online` event; 4xx rejections and blocked verdicts stay terminal.
   */
  retryable?: boolean
  /** Set when the server asked for the bytes in parts straight to storage. */
  multipart?: AttachmentMultipartPlan
  /** A `needs_file` job whose stored file handle may resume it after a permission prompt. */
  hasFileHandle?: boolean
}

interface ManagerState {
  jobs: Map<string, UploadJob>
  version: number
}

const state: ManagerState = { jobs: new Map(), version: 0 }
const listeners = new Set<() => void>()
/** attachmentId → jobId, for chip/timeline lookups after the id flip. */
const jobIdByAttachmentId = new Map<string, string>()
const controllers = new Map<string, AbortController>()
/** The upload payload (original file, or ciphertext for E2E) kept for retries. */
const blobs = new Map<string, Blob>()

let jobCounter = 0
function newJobId(): string {
  return `temp_${Date.now()}_${(++jobCounter).toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function emit(): void {
  state.version++
  for (const listener of listeners) listener()
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getUploadsVersion(): number {
  return state.version
}

export function getUploadJob(jobId: string): UploadJob | undefined {
  return state.jobs.get(jobId)
}

export function getUploadJobByAttachmentId(attachmentId: string): UploadJob | undefined {
  const jobId = jobIdByAttachmentId.get(attachmentId)
  return jobId ? state.jobs.get(jobId) : undefined
}

/** Resolve either key kind (jobId or attachmentId) to the job. */
export function findUploadJob(id: string): UploadJob | undefined {
  return state.jobs.get(id) ?? getUploadJobByAttachmentId(id)
}

function patchJob(jobId: string, patch: Partial<UploadJob>): UploadJob | undefined {
  const job = state.jobs.get(jobId)
  if (!job) return undefined
  const next = { ...job, ...patch }
  state.jobs.set(jobId, next)
  emit()
  return next
}

function createPreviewUrl(blob: Blob, facts: { filename: string; mimeType: string }): string | undefined {
  if (!uploadGalleryType({ mimeType: facts.mimeType, filename: facts.filename, sizeBytes: blob.size })) return undefined
  try {
    return URL.createObjectURL(blob)
  } catch {
    return undefined
  }
}

function revokePreviewUrl(url: string | undefined): void {
  if (!url) return
  try {
    URL.revokeObjectURL(url)
  } catch {
    // no-op — jsdom
  }
}

/** Drop a job and everything it pins (preview URL, blob, abort controller). */
function freeJob(jobId: string): void {
  const job = state.jobs.get(jobId)
  if (!job) return
  revokePreviewUrl(job.previewUrl)
  blobs.delete(jobId)
  controllers.get(jobId)?.abort()
  controllers.delete(jobId)
  if (job.attachmentId) jobIdByAttachmentId.delete(job.attachmentId)
  state.jobs.delete(jobId)
  emit()
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

/** Resolve when the browser reports connectivity (immediately when online). */
function waitForOnline(signal: AbortSignal): Promise<void> {
  if (typeof navigator === "undefined" || navigator.onLine !== false) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onOnline = () => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }
    const onAbort = () => {
      window.removeEventListener("online", onOnline)
      reject(new DOMException("Aborted", "AbortError"))
    }
    window.addEventListener("online", onOnline, { once: true })
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError"
}

/**
 * Auto-heal: when connectivity returns, network-failed jobs retry themselves
 * — a tunnel or dead radio shouldn't require a manual tap once the device is
 * back online. Registered lazily on first use; 4xx/blocked failures are not
 * retryable and stay terminal.
 */
let onlineListenerRegistered = false
function ensureOnlineAutoRetry(): void {
  if (onlineListenerRegistered || typeof window === "undefined") return
  onlineListenerRegistered = true
  window.addEventListener("online", () => {
    for (const job of state.jobs.values()) {
      if (job.status === "error" && job.retryable && job.attachmentId) {
        void retryUpload(job.attachmentId)
      }
    }
  })
}

/**
 * Serialize the transfer per attachment id across tabs: `uploadJobs` is a
 * shared per-origin IDB table, so two tabs resuming the same persisted job
 * would otherwise stream the same bytes concurrently (the server tolerates
 * it, but the loser's chip would misreport). The Web Lock queues the second
 * tab; when it acquires, the settled-probe below turns its run into a no-op.
 */
function withUploadLock<T>(attachmentId: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn()
  return navigator.locks.request(uploadLockName(attachmentId), fn) as Promise<T>
}

function uploadLockName(attachmentId: string): string {
  return `threa-upload-${attachmentId}`
}

/** Another tab is running this upload right now. */
async function isUploadHeldElsewhere(attachmentId: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.locks) return false
  return navigator.locks.request(uploadLockName(attachmentId), { ifAvailable: true }, (lock) => lock === null)
}

/**
 * Did the upload already settle server-side (another tab/device won a
 * duplicate completion)? A shareable attachment resolves a download URL;
 * a pending/failed one is 403/404.
 */
async function probeSettled(workspaceId: string, attachmentId: string): Promise<boolean> {
  return (await probeUpload(workspaceId, attachmentId)) === "settled"
}

/** "gone": the server has no such attachment. "unknown": not shareable yet, or the server did not answer. */
async function probeUpload(workspaceId: string, attachmentId: string): Promise<"settled" | "gone" | "unknown"> {
  try {
    await attachmentsApi.getDownloadUrl(workspaceId, attachmentId)
    return "settled"
  } catch (err) {
    return ApiError.isApiError(err) && err.status === 404 ? "gone" : "unknown"
  }
}

/** Blob → bytes, with a FileReader fallback for jsdom (no Blob.arrayBuffer). */
async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"))
    reader.readAsArrayBuffer(blob)
  })
}

export interface StartUploadOptions {
  e2e?: boolean
}

/**
 * Start a new upload job for a picked/pasted file. Returns the job in its
 * initial `reserving` state synchronously; the id becomes real once the
 * reservation lands (await {@link waitForReservation}).
 */
export function startUpload(workspaceId: string, file: File, options?: StartUploadOptions): UploadJob {
  ensureOnlineAutoRetry()
  const jobId = newJobId()
  const controller = new AbortController()
  controllers.set(jobId, controller)

  const job: UploadJob = {
    jobId,
    workspaceId,
    attachmentId: null,
    filename: file.name,
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
    e2e: options?.e2e === true,
    status: "reserving",
    progress: 0,
    previewUrl: createPreviewUrl(file, { filename: file.name, mimeType: file.type }),
    released: false,
  }
  state.jobs.set(jobId, job)
  emit()

  void runReserveAndUpload(jobId, file, controller.signal)
  return job
}

/** Resolves when the job leaves `reserving` (id available, or reserve failed). */
export function waitForReservation(jobId: string): Promise<UploadJob> {
  const settled = (job: UploadJob | undefined) => job && job.status !== "reserving"
  const current = state.jobs.get(jobId)
  if (!current) return Promise.reject(new Error(`Unknown upload job ${jobId}`))
  if (settled(current)) return Promise.resolve(current)
  return new Promise((resolve) => {
    const unsubscribe = subscribeUploads(() => {
      const job = state.jobs.get(jobId)
      // A cancelled job disappears from the map — surface it as an error
      // result rather than hanging the caller forever.
      if (!job) {
        unsubscribe()
        resolve({ ...current, status: "error", error: "Cancelled" })
        return
      }
      if (settled(job)) {
        unsubscribe()
        resolve(job)
      }
    })
  })
}

async function runReserveAndUpload(jobId: string, file: File, signal: AbortSignal): Promise<void> {
  try {
    const job = state.jobs.get(jobId)
    if (!job) return

    // E2E: encrypt before ANY byte leaves the page. The reservation declares
    // the ciphertext size (that's what will stream), and IDB persists only
    // ciphertext. Real facts stay on the job for the composer chip.
    let uploadBlob: Blob = file
    let e2eKeyMaterial: { key: string; iv: string } | null = null
    if (job.e2e) {
      // Encryption reads the whole file into memory, and E2E uploads never go
      // multipart, so an oversized one is refused before any byte is read.
      if (file.size > ATTACHMENT_SINGLE_REQUEST_MAX_BYTES) {
        patchJob(jobId, {
          status: "error",
          error: overLimitError(ATTACHMENT_SINGLE_REQUEST_MAX_BYTES),
          retryable: false,
        })
        return
      }
      const plaintext = await blobBytes(file)
      const { ciphertext, key, iv } = await encryptAttachmentBytes(plaintext)
      uploadBlob = new Blob([ciphertext as BlobPart], { type: E2E_CIPHERTEXT_MIME })
      e2eKeyMaterial = { key, iv }
    }
    if (signal.aborted) return

    const reserveInput = {
      filename: job.e2e ? E2E_CIPHERTEXT_FILENAME : job.filename,
      mimeType: job.e2e ? E2E_CIPHERTEXT_MIME : job.mimeType,
      sizeBytes: uploadBlob.size,
      ...(job.e2e && { e2e: true }),
    }
    // A rate-limited reservation waits out the window in place (the job stays
    // `reserving`); failing it terminally would strand the file with no id and
    // therefore no retry affordance at all.
    let reservation: Awaited<ReturnType<typeof attachmentsApi.reserve>>
    for (let attempt = 0; ; attempt++) {
      try {
        reservation = await attachmentsApi.reserve(job.workspaceId, reserveInput, { signal })
        break
      } catch (err) {
        const rateLimited = ApiError.isApiError(err) && err.status === 429
        if (!rateLimited || attempt >= RATE_LIMIT_RETRY_DELAYS_MS.length) throw err
        await sleep(RATE_LIMIT_RETRY_DELAYS_MS[attempt], signal)
      }
    }
    const attachmentId = reservation.attachment?.id
    if (!attachmentId) throw new Error("Invalid response: missing attachment data")
    const multipart = reservation.multipart ?? undefined

    if (e2eKeyMaterial) {
      rememberAttachmentRef({
        attachmentId,
        key: e2eKeyMaterial.key,
        iv: e2eKeyMaterial.iv,
        filename: job.filename,
        mimeType: job.mimeType,
        sizeBytes: file.size,
      })
    }

    jobIdByAttachmentId.set(attachmentId, jobId)
    blobs.set(jobId, uploadBlob)
    // Durable from this point: a reload resumes the transfer from IDB. A
    // persist failure orphans nothing — the reservation is released so the
    // server isn't left holding a row no client can ever complete.
    try {
      const fingerprint = multipart ? await fingerprintFile(file, multipart) : undefined
      const handle = multipart ? await fileHandleFor(file) : null
      const row: CachedUploadJob = {
        attachmentId,
        workspaceId: job.workspaceId,
        filename: job.filename,
        mimeType: job.mimeType,
        sizeBytes: job.sizeBytes,
        e2e: job.e2e,
        ...(multipart ? { multipart, fingerprint } : { blob: uploadBlob }),
        status: "pending",
        createdAt: Date.now(),
      }
      const handleStored = handle
        ? await db.uploadJobs.put({ ...row, handle }).then(
            () => true,
            () => false
          )
        : false
      if (!handleStored) await db.uploadJobs.put(row)
      if (multipart) copyFileToDevice(attachmentId, file)
    } catch (err) {
      jobIdByAttachmentId.delete(attachmentId)
      blobs.delete(jobId)
      attachmentsApi.delete(job.workspaceId, attachmentId).catch(() => {})
      throw err
    }

    // Cancelled while the reservation/persist was in flight: removeUpload
    // couldn't clean up the durable bits (the job carried no attachmentId
    // yet), so undo them here — otherwise the orphaned IDB row would silently
    // resurrect a cancelled upload on the next resume.
    if (signal.aborted || !state.jobs.has(jobId)) {
      jobIdByAttachmentId.delete(attachmentId)
      blobs.delete(jobId)
      void db.uploadJobs.delete(attachmentId).catch(() => {})
      attachmentsApi.delete(job.workspaceId, attachmentId).catch(() => {})
      return
    }
    patchJob(jobId, { attachmentId, status: "uploading", multipart })

    await uploadBytes(jobId, signal)
  } catch (err) {
    if (isAbortError(err) || signal.aborted) return
    // Refused because the active account moved. The file belongs to the account
    // that picked it — the switch tears the in-memory state down and its bytes
    // stay in that account's database, so don't mark it failed.
    if (isAccountMismatchError(err)) return
    const maxSizeBytes = ApiError.isApiError(err) && err.status === 400 ? err.details?.maxSizeBytes : undefined
    if (typeof maxSizeBytes === "number") {
      patchJob(jobId, { status: "error", error: overLimitError(maxSizeBytes), retryable: false })
      return
    }
    patchJob(jobId, { status: "error", error: err instanceof Error ? err.message : "Upload failed" })
  }
}

function overLimitError(maxSizeBytes: number): string {
  return `Over the ${formatSizeLimit(maxSizeBytes)} limit`
}

/**
 * Keep the bytes of a handle-less multipart upload in its row so a reload resumes it without a
 * re-pick. Detached from the transfer; `update` (never `put`) so a row deleted meanwhile stays gone.
 */
function copyFileToDevice(attachmentId: string, file: File): void {
  void (async () => {
    if (file.size > DEVICE_COPY_MAX_BYTES) return
    const { quota, usage } = await navigator.storage.estimate()
    if (quota === undefined || usage === undefined) return
    if (file.size > DEVICE_COPY_FREE_SPACE_SHARE * (quota - usage)) return
    await db.uploadJobs.update(attachmentId, (row) => {
      if (row.status !== "failed" || row.retryable !== false) row.blob = file
    })
  })().catch((err: unknown) => console.debug("Upload device copy skipped", err))
}

async function fingerprintFile(file: File, plan: AttachmentMultipartPlan): Promise<UploadFileFingerprint> {
  const head = await blobBytes(file.slice(0, Math.min(plan.partSizeBytes, file.size)))
  const digest = await crypto.subtle.digest("SHA-256", head as BufferSource)
  const headSha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
  return { sizeBytes: file.size, lastModified: file.lastModified, headSha256 }
}

/**
 * Stream the job's bytes to its reserved content endpoint, retrying transient
 * failures with backoff and holding while offline. Terminal failure marks the
 * job failed in memory + IDB and best-effort reports it to the server.
 */
async function uploadBytes(jobId: string, signal: AbortSignal): Promise<void> {
  const job = state.jobs.get(jobId)
  if (!job?.attachmentId) return
  const { workspaceId, attachmentId } = job
  // Lock before slot: waiting out another tab's transfer must not hold one of this tab's slots.
  await withUploadLock(attachmentId, async () => {
    let slotGeneration: number
    try {
      slotGeneration = await acquireTransferSlot(signal)
    } catch (err) {
      if (isAbortError(err)) return
      throw err
    }
    try {
      await uploadBytesLocked(jobId, workspaceId, attachmentId, signal)
    } finally {
      releaseTransferSlot(slotGeneration)
    }
  })
}

/** Settle the job locally as successfully uploaded. */
async function settleJobUploaded(jobId: string, attachmentId: string): Promise<void> {
  await db.uploadJobs.delete(attachmentId).catch(() => {})
  blobs.delete(jobId)
  controllers.delete(jobId)
  const settled = patchJob(jobId, { status: "uploaded", progress: 1 })
  // Nothing references a settled, released job — the timeline renders
  // from server state (socket patch / bootstrap overlay) from here on.
  if (settled?.released) freeJob(jobId)
}

function reportProgress(jobId: string, fraction: number): void {
  const current = state.jobs.get(jobId)
  if (current && (fraction - current.progress >= 0.01 || fraction === 1)) {
    patchJob(jobId, { progress: fraction })
  }
}

/**
 * One transfer attempt's result. `response` is a server answer for the shared
 * interpretation in `uploadBytesLocked`; `retry` spends the network backoff
 * budget; `failed` is terminal.
 */
type TransferOutcome =
  | { kind: "response"; response: XhrUploadResponse }
  | { kind: "retry" }
  | { kind: "failed"; error: string; retryable: boolean }

function partRange(plan: AttachmentMultipartPlan, sizeBytes: number, partNumber: number): [number, number] {
  const start = (partNumber - 1) * plan.partSizeBytes
  return [start, Math.min(start + plan.partSizeBytes, sizeBytes)]
}

interface PartTransfer {
  jobId: string
  plan: AttachmentMultipartPlan
  blob: Blob
  workspaceId: string
  attachmentId: string
  signal: AbortSignal
  onPartLanded: () => void
}

/**
 * One multipart attempt: learn which parts storage holds, upload the rest,
 * complete. Parts the server reports as uploaded are skipped, so a retry
 * resumes where the last attempt stopped.
 */
async function transferParts(transfer: PartTransfer): Promise<TransferOutcome> {
  const { plan, workspaceId, attachmentId, signal } = transfer
  const listed = await attachmentsApi.signUploadParts(workspaceId, attachmentId, [], { signal })
  if (listed.status !== 200) return { kind: "response", response: listed }
  const landed = new Set((listed.body as SignedUploadPartsBody).uploaded.map((part) => part.partNumber))
  let missing = Array.from({ length: plan.partCount }, (_, i) => i + 1).filter((n) => !landed.has(n))

  for (let round = 0; ; round++) {
    const failure = await uploadParts(transfer, missing)
    if (failure) return failure
    const response = await attachmentsApi.completeMultipartUpload(workspaceId, attachmentId, { signal })
    const body = response.body as { code?: string; missingPartNumbers?: number[] } | null
    if (response.status !== 409 || body?.code !== "parts_missing" || !body.missingPartNumbers) {
      return { kind: "response", response }
    }
    if (round >= MULTIPART_MISSING_PART_ROUNDS) {
      return { kind: "failed", error: "Upload is missing parts", retryable: true }
    }
    missing = body.missingPartNumbers
  }
}

/** Upload `partNumbers`, signing them batch by batch; resolves null when all landed. */
async function uploadParts(
  { jobId, plan, blob, workspaceId, attachmentId, signal, onPartLanded }: PartTransfer,
  partNumbers: number[]
): Promise<TransferOutcome | null> {
  const pending = partNumbers.reduce((sum, n) => {
    const [start, end] = partRange(plan, blob.size, n)
    return sum + (end - start)
  }, 0)
  let doneBytes = blob.size - pending
  const inFlightBytes = new Map<number, number>()
  const progress = () => {
    let bytes = doneBytes
    for (const value of inFlightBytes.values()) bytes += value
    reportProgress(jobId, bytes / blob.size)
  }
  progress()

  // A terminal part failure aborts its siblings; the job signal aborts them all.
  const partsController = new AbortController()
  const onJobAbort = () => partsController.abort()
  signal.addEventListener("abort", onJobAbort, { once: true })
  try {
    for (let offset = 0; offset < partNumbers.length; offset += MULTIPART_PARTS_PER_SIGN) {
      const batch = partNumbers.slice(offset, offset + MULTIPART_PARTS_PER_SIGN)
      const signed = await attachmentsApi.signUploadParts(workspaceId, attachmentId, batch, { signal })
      if (signed.status !== 200) return { kind: "response", response: signed }
      const urls = new Map((signed.body as SignedUploadPartsBody).parts.map((part) => [part.partNumber, part.url]))

      let failure = null as TransferOutcome | null
      let next = 0
      const worker = async () => {
        while (!failure && next < batch.length) {
          const partNumber = batch[next++]
          const [start, end] = partRange(plan, blob.size, partNumber)
          let response: XhrUploadResponse
          try {
            response = await xhrTransport.xhrPut({
              url: urls.get(partNumber)!,
              blob: blob.slice(start, end),
              signal: partsController.signal,
              onProgress: (fraction) => {
                inFlightBytes.set(partNumber, fraction * (end - start))
                progress()
              },
            })
          } catch (err) {
            inFlightBytes.delete(partNumber)
            if (isAbortError(err) && !signal.aborted && failure) return
            if (!(err instanceof XhrNetworkError)) {
              partsController.abort()
              throw err
            }
            failure ??= { kind: "retry" }
            continue
          }
          inFlightBytes.delete(partNumber)
          if (response.status >= 200 && response.status < 300) {
            doneBytes += end - start
            onPartLanded()
            progress()
          } else {
            // A presigned PUT has no 4xx a fresh URL makes worse: 403 is an
            // expired signature, 400/408 is S3's RequestTimeout on a stalled body.
            failure ??= { kind: "retry" }
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(MULTIPART_PART_CONCURRENCY, batch.length) }, worker))
      if (failure) return failure
    }
    return null
  } finally {
    signal.removeEventListener("abort", onJobAbort)
  }
}

async function uploadBytesLocked(
  jobId: string,
  workspaceId: string,
  attachmentId: string,
  signal: AbortSignal
): Promise<void> {
  const job = state.jobs.get(jobId)
  const blob = blobs.get(jobId)
  if (!job || !blob || signal.aborted) return

  let terminalError = "Upload failed"
  // Network-class failures (connection drops, 5xx, 429 exhaustion) leave the
  // bytes retryable; a 4xx rejection or non-network throw is terminal.
  let terminalRetryable = true
  // Separate budgets: a 429 is the server pacing us, not the link failing, so
  // waiting out the rate window must not consume the (much shorter) network
  // retry schedule.
  let networkAttempt = 0
  let rateLimitAttempt = 0
  while (true) {
    let retryDelay: number | null = null
    try {
      await waitForOnline(signal)
      const outcome: TransferOutcome = job.multipart
        ? await transferParts({
            jobId,
            plan: job.multipart,
            blob,
            workspaceId,
            attachmentId,
            signal,
            // An hour-long upload outlives many transient hiccups: only
            // consecutive attempts that land nothing spend the budgets, which
            // are read between attempts only.
            onPartLanded: () => {
              networkAttempt = 0
              rateLimitAttempt = 0
            },
          })
        : {
            kind: "response",
            response: await xhrTransport.xhrUpload({
              url: `${API_BASE}/api/workspaces/${workspaceId}/attachments/${attachmentId}/content`,
              blob,
              filename: job.e2e ? E2E_CIPHERTEXT_FILENAME : job.filename,
              ...(job.e2e && { fields: { e2e: "true" } }),
              signal,
              onProgress: (fraction) => reportProgress(jobId, fraction),
            }),
          }
      if (outcome.kind === "failed") {
        terminalError = outcome.error
        terminalRetryable = outcome.retryable
        break
      }
      if (outcome.kind === "retry") throw new XhrNetworkError()
      const { response } = outcome

      if (response.status === 201) {
        await settleJobUploaded(jobId, attachmentId)
        return
      }

      const body = response.body as { error?: string; code?: string } | null
      if (response.status === 429) {
        if (rateLimitAttempt >= RATE_LIMIT_RETRY_DELAYS_MS.length) {
          terminalError = body?.error ?? "Rate limit exceeded"
          break
        }
        retryDelay = RATE_LIMIT_RETRY_DELAYS_MS[rateLimitAttempt]
        rateLimitAttempt += 1
      } else if (response.status >= 400 && response.status < 500) {
        // The transfer outlived its account: stop without touching the durable
        // row or reporting a failure. It resumes from IDB when that account is
        // active again.
        if (body?.code === AuthErrorCodes.ACCOUNT_MISMATCH) {
          reportAccountMismatch()
          return
        }
        terminalRetryable = false
        // A duplicate completion race (another tab/device already settled this
        // upload) surfaces as 404/409 here — that's a success, not a failure.
        if ((response.status === 404 || response.status === 409) && (await probeSettled(workspaceId, attachmentId))) {
          await settleJobUploaded(jobId, attachmentId)
          return
        }
        // Quarantined by the malware scan: the verdict is server-side and
        // final — retrying the same bytes would just be quarantined again.
        // Drop the local job entirely so the chip falls through to the
        // summary state ("Blocked by malware scan"), identical to what every
        // other viewer sees, instead of a retryable-looking "Upload failed".
        if (body?.code === "attachment_blocked") {
          await db.uploadJobs.delete(attachmentId).catch(() => {})
          freeJob(jobId)
          return
        }
        terminalError = body?.error ?? `Upload rejected (${response.status})`
        break
      } else {
        terminalError = body?.error ?? `Upload failed (${response.status})`
      }
    } catch (err) {
      if (isAbortError(err) || signal.aborted) return
      if (!(err instanceof XhrNetworkError)) {
        terminalError = err instanceof Error ? err.message : "Upload failed"
        terminalRetryable = false
        break
      }
      terminalError = "Network error during upload"
      // A file deleted or changed on disk fails its send the way a dropped connection does.
      if (!(await isReadable(blob))) {
        if (job.multipart) return pauseForFile(jobId, attachmentId)
        terminalError = "This file can no longer be read"
        terminalRetryable = false
        break
      }
    }

    if (retryDelay === null) {
      if (networkAttempt >= RETRY_DELAYS_MS.length) break
      retryDelay = RETRY_DELAYS_MS[networkAttempt]
      networkAttempt += 1
    }
    try {
      await sleep(retryDelay, signal)
    } catch {
      return // aborted while waiting
    }
  }

  patchJob(jobId, { status: "error", error: terminalError, retryable: terminalRetryable })
  try {
    await db.uploadJobs.update(attachmentId, {
      status: "failed",
      error: terminalError,
      retryable: terminalRetryable,
      ...(job.multipart && !terminalRetryable && { blob: undefined, handle: undefined }),
    })
  } catch {
    // IDB failure only costs resume-after-reload; the in-memory job is authoritative.
  }
  // Tell the server so viewers of an already-sent message see the failure
  // instead of an eternal "Uploading…" chip. Best-effort — the staleness
  // sweep is the backstop.
  attachmentsApi.reportUploadFailure(workspaceId, attachmentId, terminalError).catch(() => {})
}

async function isReadable(blob: Blob): Promise<boolean> {
  try {
    await blobBytes(blob.slice(0, 1))
    return true
  } catch {
    return false
  }
}

/** The job's bytes are gone from this device; picking the same file again continues it. */
async function pauseForFile(jobId: string, attachmentId: string): Promise<void> {
  blobs.delete(jobId)
  controllers.delete(jobId)
  patchJob(jobId, { status: "needs_file", hasFileHandle: false, progress: 0 })
  await db.uploadJobs.update(attachmentId, { blob: undefined, handle: undefined }).catch(() => {})
}

/** A terminal rejection (4xx, swept reservation) fails identically on every retry; only network-class failures can. */
export function canRetryUpload(job: UploadJob): boolean {
  return job.status === "error" && !!job.attachmentId && job.retryable !== false
}

/**
 * Retry a failed job from its locally-held bytes (memory, falling back to the
 * IDB copy). No-op unless the job is in `error`.
 */
export async function retryUpload(id: string): Promise<void> {
  const job = findUploadJob(id)
  // A job whose RESERVATION failed has nothing durable to retry against —
  // the chip's only affordance is remove-and-repick, same as before.
  if (!job?.attachmentId || job.status !== "error") return

  if (!blobs.has(job.jobId)) {
    const row = await db.uploadJobs.get(job.attachmentId)
    if (!row?.blob) return
    blobs.set(job.jobId, row.blob)
  }
  const controller = new AbortController()
  controllers.set(job.jobId, controller)
  patchJob(job.jobId, { status: "uploading", progress: 0, error: undefined })
  await db.uploadJobs.update(job.attachmentId, { status: "pending", error: undefined }).catch(() => {})
  void uploadBytes(job.jobId, controller.signal)
}

const pendingFileResumes = new Map<string, Promise<"resumed" | "mismatch">>()

/**
 * Continue a `needs_file` upload with a re-picked file. Only the same file
 * (size, lastModified and first-part hash) resumes; anything else changes
 * nothing. A call while another is still checking shares its result.
 */
export function resumeUploadWithFile(attachmentId: string, file: File): Promise<"resumed" | "mismatch"> {
  const pending = pendingFileResumes.get(attachmentId)
  if (pending) return pending
  const run = resumeWithFile(attachmentId, file).finally(() => pendingFileResumes.delete(attachmentId))
  pendingFileResumes.set(attachmentId, run)
  return run
}

async function resumeWithFile(attachmentId: string, file: File): Promise<"resumed" | "mismatch"> {
  const job = getUploadJobByAttachmentId(attachmentId)
  if (job?.status !== "needs_file" || !job.multipart) return "mismatch"
  const row = await db.uploadJobs.get(attachmentId)
  if (!row) return (await settleEndedElsewhere(job.jobId, job.workspaceId, attachmentId)) ? "resumed" : "mismatch"
  if (!(await matchesFingerprint(file, row, job.multipart))) return "mismatch"
  if (!continueWithFile(job.jobId, file, "needs_file")) return "mismatch"
  copyFileToDevice(attachmentId, file)
  return "resumed"
}

/**
 * A paused job whose row vanished: another tab finished the upload or removed it. The row held the
 * fingerprint a resume is checked against, so a removed upload cannot continue here. Resolves true
 * once the job is no longer paused.
 */
async function settleEndedElsewhere(jobId: string, workspaceId: string, attachmentId: string): Promise<boolean> {
  const held = await probeUpload(workspaceId, attachmentId)
  if (state.jobs.get(jobId)?.status !== "needs_file") return true
  if (held === "settled") await settleJobUploaded(jobId, attachmentId)
  else if (held === "gone") patchJob(jobId, { status: "error", error: "This upload was removed", retryable: false })
  return held !== "unknown"
}

let storedRowWatch: Subscription | undefined

/**
 * Every tab of this browser reads the same `uploadJobs` table, and a tab that finishes or removes
 * an upload deletes its row. Dexie reports that delete to the other tabs, so a job paused here
 * settles without a click.
 */
function ensureEndedElsewhereWatch(): void {
  storedRowWatch ??= liveQuery(() => db.uploadJobs.toCollection().primaryKeys()).subscribe((attachmentIds) => {
    const stored = new Set(attachmentIds)
    for (const job of state.jobs.values()) {
      if (job.status === "needs_file" && job.attachmentId && !stored.has(job.attachmentId)) {
        void settleEndedElsewhere(job.jobId, job.workspaceId, job.attachmentId)
      }
    }
  })
}

async function matchesFingerprint(file: File, row: CachedUploadJob, plan: AttachmentMultipartPlan): Promise<boolean> {
  const stored = row.fingerprint
  if (!stored || file.size !== stored.sizeBytes || file.lastModified !== stored.lastModified) return false
  return (await fingerprintFile(file, plan)).headSha256 === stored.headSha256
}

/** Start the transfer from `file` if the job is still in `expected`; false when it moved on. */
function continueWithFile(jobId: string, file: File, expected: UploadJobStatus): boolean {
  const current = state.jobs.get(jobId)
  if (current?.status !== expected || !current.attachmentId) return false
  blobs.set(jobId, file)
  const controller = new AbortController()
  controllers.set(jobId, controller)
  patchJob(jobId, {
    status: "uploading",
    progress: 0,
    hasFileHandle: undefined,
    previewUrl: current.previewUrl ?? createPreviewUrl(file, current),
  })
  void db.uploadJobs.update(current.attachmentId, { status: "pending", error: undefined }).catch(() => {})
  void uploadBytes(jobId, controller.signal)
  return true
}

/** The file behind a stored handle, if permission (queried, or requested in a user gesture) allows and it is unchanged. */
async function fileFromHandle(
  row: CachedUploadJob,
  plan: AttachmentMultipartPlan,
  request: boolean
): Promise<{ file: File } | { file: null; permission: PermissionState }> {
  if (!row.handle) return { file: null, permission: "denied" }
  const permission = await fileHandlePermission(row.handle, request)
  if (permission !== "granted") return { file: null, permission }
  try {
    const file = await row.handle.getFile()
    if (await matchesFingerprint(file, row, plan)) return { file }
  } catch {
    // Gone or unreadable: the same as a changed file.
  }
  return { file: null, permission: "denied" }
}

async function resumeFromStoredHandle(
  jobId: string,
  row: CachedUploadJob,
  plan: AttachmentMultipartPlan
): Promise<void> {
  const result = await fileFromHandle(row, plan, false)
  if (result.file && continueWithFile(jobId, result.file, "uploading")) return
  if (state.jobs.get(jobId)?.status !== "uploading") return
  const prompt = !result.file && result.permission === "prompt"
  patchJob(jobId, { status: "needs_file", hasFileHandle: prompt })
  if (!prompt) forgetStoredHandle(row.attachmentId)
}

/** A handle that is denied, gone or points at a changed file never works again; later reloads skip it. */
function forgetStoredHandle(attachmentId: string): void {
  void db.uploadJobs.update(attachmentId, { handle: undefined }).catch(() => {})
}

/**
 * Continue a `needs_file` upload from its stored file handle, asking the browser for read
 * permission — call it from a click. "unavailable" (no handle, denied, gone, changed) drops the
 * handle from the job so the next attempt goes to the picker.
 */
export async function resumeUploadFromHandle(attachmentId: string): Promise<"resumed" | "unavailable"> {
  const job = getUploadJobByAttachmentId(attachmentId)
  if (job?.status !== "needs_file" || !job.multipart || !job.hasFileHandle) return "unavailable"
  const row = await db.uploadJobs.get(attachmentId).catch(() => undefined)
  if (!row && (await settleEndedElsewhere(job.jobId, job.workspaceId, attachmentId))) return "resumed"
  const result = row ? await fileFromHandle(row, job.multipart, true) : null
  if (result?.file && continueWithFile(job.jobId, result.file, "needs_file")) return "resumed"
  if (state.jobs.get(job.jobId)?.status !== "needs_file") return "unavailable"
  patchJob(job.jobId, { hasFileHandle: false })
  if (result && !result.file && result.permission !== "prompt") forgetStoredHandle(attachmentId)
  return "unavailable"
}

/**
 * Cancel/remove an upload: abort any in-flight transfer, best-effort delete
 * the server-side reservation (also removes its tracking row), and free the
 * job. Used by the composer chip's × in every phase.
 */
export function removeUpload(id: string): void {
  const job = findUploadJob(id)
  if (!job) return
  const { attachmentId, workspaceId } = job
  freeJob(job.jobId)
  if (attachmentId) {
    void db.uploadJobs.delete(attachmentId).catch(() => {})
    attachmentsApi.delete(workspaceId, attachmentId).catch(() => {
      // Bound or already-deleted rows can't be deleted — the sweep reaps strays.
    })
  }
}

/**
 * A composer no longer holds these jobs (message sent, or draft discarded
 * without its attachments — sent is the overwhelmingly common case, and a
 * discarded draft's attachments are removed explicitly, not released).
 * Transfers keep running; settled jobs free their resources now, in-flight
 * ones when they settle, failed ones stay for the timeline retry affordance.
 */
export function releaseUploads(ids: string[]): void {
  for (const id of ids) {
    const job = findUploadJob(id)
    if (!job) continue
    if (job.status === "uploaded") {
      freeJob(job.jobId)
    } else {
      patchJob(job.jobId, { released: true })
    }
  }
}

/** Re-claim a released job (a draft restore re-attached it to a composer). */
export function claimUpload(id: string): UploadJob | undefined {
  const job = findUploadJob(id)
  if (!job) return undefined
  return job.released ? patchJob(job.jobId, { released: false }) : job
}

const resumedWorkspaces = new Set<string>()
/** Bumped by resetUploadManager so an in-flight resume can't seed stale jobs. */
let resumeEpoch = 0

/**
 * Resume this workspace's persisted upload jobs after a reload/app reopen:
 * pending and retryably-failed rows restart their transfer immediately;
 * terminally-failed rows surface as failed; multipart rows (no bytes in IDB)
 * continue from their stored file handle when read permission holds, else
 * wait in `needs_file` for the user to pick the file again. Idempotent per workspace per
 * session; jobs already live in memory are skipped. A row another tab is uploading gets no job
 * here until that tab lets go: it finished (row gone) or died (taken over as above).
 */
export async function resumeWorkspaceUploads(workspaceId: string): Promise<void> {
  ensureOnlineAutoRetry()
  ensureEndedElsewhereWatch()
  if (resumedWorkspaces.has(workspaceId)) return
  resumedWorkspaces.add(workspaceId)
  const epoch = resumeEpoch

  let rows: CachedUploadJob[]
  try {
    rows = await db.uploadJobs.where("workspaceId").equals(workspaceId).toArray()
  } catch {
    // Transient IDB failure must not permanently mark the workspace resumed —
    // the next workspace connect gets another shot.
    resumedWorkspaces.delete(workspaceId)
    return
  }
  const heldElsewhere = await Promise.all(rows.map((row) => isUploadHeldElsewhere(row.attachmentId)))
  // A free lock can mean another tab finished the upload after the rows were read: only a row
  // that is still stored is adopted.
  const stored = await Promise.all(
    rows.map((row, i) => (heldElsewhere[i] ? undefined : db.uploadJobs.get(row.attachmentId).catch(() => undefined)))
  )
  // An account switch/reset happened while the reads were in flight: these rows
  // belong to state that was just torn down.
  if (epoch !== resumeEpoch) return

  rows.forEach((row, i) => {
    if (heldElsewhere[i]) void adoptWhenReleased(row.attachmentId, epoch)
    else if (stored[i]) adoptRow(stored[i])
  })
  if (rows.length > 0) emit()
}

async function adoptWhenReleased(attachmentId: string, epoch: number): Promise<void> {
  await navigator.locks.request(uploadLockName(attachmentId), () => undefined)
  const row = await db.uploadJobs.get(attachmentId).catch(() => undefined)
  if (epoch !== resumeEpoch || !row) return
  if (await isUploadHeldElsewhere(attachmentId)) return adoptWhenReleased(attachmentId, epoch)
  if (epoch !== resumeEpoch) return
  adoptRow(row)
  emit()
}

function adoptRow(row: CachedUploadJob): void {
  if (jobIdByAttachmentId.has(row.attachmentId)) return
  const jobId = newJobId()
  jobIdByAttachmentId.set(row.attachmentId, jobId)
  if (row.blob) blobs.set(jobId, row.blob)
  // A retryable failure (network-class) restarts alongside the pending rows:
  // reopening the app IS the connectivity-restored moment for a transfer that
  // died with the page, and the `online` auto-heal never fires for it — the
  // browser wasn't open to see the transition. Only terminal rejections
  // surface as dead.
  const failed = row.status === "failed" && row.retryable === false
  const handlePlan = !failed && !row.blob && row.handle ? row.multipart : undefined
  let status: UploadJobStatus = row.blob || handlePlan ? "uploading" : "needs_file"
  if (failed) status = "error"
  state.jobs.set(jobId, {
    jobId,
    workspaceId: row.workspaceId,
    attachmentId: row.attachmentId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    e2e: row.e2e,
    status,
    progress: 0,
    error: failed ? row.error : undefined,
    retryable: failed ? false : undefined,
    multipart: row.multipart,
    // E2E rows hold ciphertext — nothing previewable locally.
    previewUrl: row.blob && !row.e2e ? createPreviewUrl(row.blob, row) : undefined,
    // Resumed jobs start unheld; a draft restore may claim them.
    released: true,
  })
  if (handlePlan) {
    void resumeFromStoredHandle(jobId, row, handlePlan)
  } else if (status === "uploading") {
    const controller = new AbortController()
    controllers.set(jobId, controller)
    void uploadBytes(jobId, controller.signal)
  }
}

/**
 * Account switch/logout: abort live transfers and drop all in-memory state.
 * IDB rows survive (mirroring pendingMessages) so a re-login resumes them.
 */
export function resetUploadManager(): void {
  resumeEpoch++
  storedRowWatch?.unsubscribe()
  storedRowWatch = undefined
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
  // Nothing holds a transfer slot after a teardown; queued acquires were
  // rejected by their aborted signals above, and the generation bump makes
  // any still-unwinding transfer's eventual release a no-op.
  transferGateGeneration++
  transferQueue.length = 0
  activeTransfers = 0
  for (const job of state.jobs.values()) revokePreviewUrl(job.previewUrl)
  state.jobs.clear()
  blobs.clear()
  jobIdByAttachmentId.clear()
  resumedWorkspaces.clear()
  emit()
}
