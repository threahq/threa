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
import * as xhrTransport from "./xhr-upload"
import { fileHandleFor, fileHandlePermission } from "./file-handles"
import { XhrNetworkError, type XhrUploadResponse } from "./xhr-upload"

const E2E_CIPHERTEXT_FILENAME = "encrypted"
const E2E_CIPHERTEXT_MIME = "application/octet-stream"

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000]

const RATE_LIMIT_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 60_000]

const MULTIPART_PART_CONCURRENCY = 4
const MULTIPART_PARTS_PER_SIGN = 2 * MULTIPART_PART_CONCURRENCY
const MULTIPART_MISSING_PART_ROUNDS = 2

const DEVICE_COPY_MAX_BYTES = 1024 * 1024 * 1024
const DEVICE_COPY_FREE_SPACE_SHARE = 0.25

const MAX_CONCURRENT_TRANSFERS = 3
let activeTransfers = 0
const transferQueue: Array<() => void> = []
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

export type UploadJobStatus = "reserving" | "uploading" | "uploaded" | "error" | "needs_file"

export interface UploadJob {
  jobId: string
  workspaceId: string
  attachmentId: string | null
  filename: string
  mimeType: string
  sizeBytes: number
  e2e: boolean
  status: UploadJobStatus
  progress: number
  error?: string
  previewUrl?: string
  released: boolean
  retryable?: boolean
  multipart?: AttachmentMultipartPlan
  hasFileHandle?: boolean
}

interface ManagerState {
  jobs: Map<string, UploadJob>
  version: number
}

const state: ManagerState = { jobs: new Map(), version: 0 }
const listeners = new Set<() => void>()
const jobIdByAttachmentId = new Map<string, string>()
const controllers = new Map<string, AbortController>()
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

export function getUploadJobByAttachmentId(attachmentId: string): UploadJob | undefined {
  const jobId = jobIdByAttachmentId.get(attachmentId)
  return jobId ? state.jobs.get(jobId) : undefined
}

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
  } catch {}
}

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

function withUploadLock<T>(attachmentId: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn()
  return navigator.locks.request(uploadLockName(attachmentId), fn) as Promise<T>
}

function uploadLockName(attachmentId: string): string {
  return `threa-upload-${attachmentId}`
}

async function isUploadHeldElsewhere(attachmentId: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.locks) return false
  return navigator.locks.request(uploadLockName(attachmentId), { ifAvailable: true }, (lock) => lock === null)
}

async function probeSettled(workspaceId: string, attachmentId: string): Promise<boolean> {
  return (await probeUpload(workspaceId, attachmentId)) === "settled"
}

async function probeUpload(workspaceId: string, attachmentId: string): Promise<"settled" | "gone" | "unknown"> {
  try {
    await attachmentsApi.getDownloadUrl(workspaceId, attachmentId)
    return "settled"
  } catch (err) {
    return ApiError.isApiError(err) && err.status === 404 ? "gone" : "unknown"
  }
}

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

export function waitForReservation(jobId: string): Promise<UploadJob> {
  const settled = (job: UploadJob | undefined) => job && job.status !== "reserving"
  const current = state.jobs.get(jobId)
  if (!current) return Promise.reject(new Error(`Unknown upload job ${jobId}`))
  if (settled(current)) return Promise.resolve(current)
  return new Promise((resolve) => {
    const unsubscribe = subscribeUploads(() => {
      const job = state.jobs.get(jobId)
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

    let uploadBlob: Blob = file
    let e2eKeyMaterial: { key: string; iv: string } | null = null
    if (job.e2e) {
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

async function uploadBytes(jobId: string, signal: AbortSignal): Promise<void> {
  const job = state.jobs.get(jobId)
  if (!job?.attachmentId) return
  const { workspaceId, attachmentId } = job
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

async function settleJobUploaded(jobId: string, attachmentId: string): Promise<void> {
  await db.uploadJobs.delete(attachmentId).catch(() => {})
  blobs.delete(jobId)
  controllers.delete(jobId)
  const settled = patchJob(jobId, { status: "uploaded", progress: 1 })
  if (settled?.released) freeJob(jobId)
}

function reportProgress(jobId: string, fraction: number): void {
  const current = state.jobs.get(jobId)
  if (current && (fraction - current.progress >= 0.01 || fraction === 1)) {
    patchJob(jobId, { progress: fraction })
  }
}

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
  let terminalRetryable = true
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
        if (body?.code === AuthErrorCodes.ACCOUNT_MISMATCH) {
          reportAccountMismatch()
          return
        }
        terminalRetryable = false
        if ((response.status === 404 || response.status === 409) && (await probeSettled(workspaceId, attachmentId))) {
          await settleJobUploaded(jobId, attachmentId)
          return
        }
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
      return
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
  } catch {}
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

async function pauseForFile(jobId: string, attachmentId: string): Promise<void> {
  blobs.delete(jobId)
  controllers.delete(jobId)
  patchJob(jobId, { status: "needs_file", hasFileHandle: false, progress: 0 })
  await db.uploadJobs.update(attachmentId, { blob: undefined, handle: undefined }).catch(() => {})
}

export function canRetryUpload(job: UploadJob): boolean {
  return job.status === "error" && !!job.attachmentId && job.retryable !== false
}

export async function retryUpload(id: string): Promise<void> {
  const job = findUploadJob(id)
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

async function settleEndedElsewhere(jobId: string, workspaceId: string, attachmentId: string): Promise<boolean> {
  const held = await probeUpload(workspaceId, attachmentId)
  if (state.jobs.get(jobId)?.status !== "needs_file") return true
  if (held === "settled") await settleJobUploaded(jobId, attachmentId)
  else if (held === "gone") patchJob(jobId, { status: "error", error: "This upload was removed", retryable: false })
  return held !== "unknown"
}

let storedRowWatch: Subscription | undefined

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
  } catch {}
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

function forgetStoredHandle(attachmentId: string): void {
  void db.uploadJobs.update(attachmentId, { handle: undefined }).catch(() => {})
}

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

export function removeUpload(id: string): void {
  const job = findUploadJob(id)
  if (!job) return
  const { attachmentId, workspaceId } = job
  freeJob(job.jobId)
  if (attachmentId) {
    void db.uploadJobs.delete(attachmentId).catch(() => {})
    attachmentsApi.delete(workspaceId, attachmentId).catch(() => {})
  }
}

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

export function claimUpload(id: string): UploadJob | undefined {
  const job = findUploadJob(id)
  if (!job) return undefined
  return job.released ? patchJob(job.jobId, { released: false }) : job
}

const resumedWorkspaces = new Set<string>()
let resumeEpoch = 0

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
    resumedWorkspaces.delete(workspaceId)
    return
  }
  const heldElsewhere = await Promise.all(rows.map((row) => isUploadHeldElsewhere(row.attachmentId)))
  const stored = await Promise.all(
    rows.map((row, i) => (heldElsewhere[i] ? undefined : db.uploadJobs.get(row.attachmentId).catch(() => undefined)))
  )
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
    previewUrl: row.blob && !row.e2e ? createPreviewUrl(row.blob, row) : undefined,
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

export function resetUploadManager(): void {
  resumeEpoch++
  storedRowWatch?.unsubscribe()
  storedRowWatch = undefined
  for (const controller of controllers.values()) controller.abort()
  controllers.clear()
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
