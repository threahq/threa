import { z } from "zod"
import { Pool, type PoolClient } from "pg"
import { withTransaction, type Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { AttachmentRepository, type Attachment } from "./repository"
import {
  MULTIPART_PART_SIZE_BYTES,
  MULTIPART_URL_EXPIRES_SECONDS,
  multipartPartCount,
  multipartPartLength,
  shouldOfferMultipart,
} from "./multipart"
import { AttachmentUploadRepository, type AttachmentUpload } from "./upload-repository"
import { AttachmentReferenceRepository } from "./reference-repository"
import { AttachmentExtractionRepository } from "./extraction-repository"
import { VideoStoryboardRepository } from "./storyboard"
import type { ObjectContent, StorageProvider, UploadedPart } from "../../lib/storage/s3-client"
import {
  AttachmentSafetyStatuses,
  AttachmentUploadStatuses,
  ProcessingStatuses,
  type AttachmentSafetyStatus,
  type AttachmentUploadStatus,
} from "@threahq/types"
import {
  isAttachmentSafeForSharing,
  safetyStatusBlockReason,
  storedContentType,
  type MalwareScanner,
} from "./upload-safety-policy"
import { attachmentUploadId, extractionId } from "../../lib/id"
import { logger } from "../../lib/logger"

/**
 * Builds a Content-Disposition header value with both ASCII fallback and
 * RFC 5987 filename* parameter for non-ASCII filenames.
 */
export function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, '\\"')
  // RFC 5987 filename* parameter, percent-encoded per UTF-8.
  const encoded = encodeURIComponent(filename).replace(/'/g, "%27")
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`
}

const STALE_PENDING_SCAN_THRESHOLD_MS = 5 * 60 * 1000
const STALE_PENDING_SCAN_BATCH_SIZE = 200

export interface CreateAttachmentParams {
  id: string
  workspaceId: string
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
  /** Binds the file to a stream before any message references it (sandbox output). */
  streamId?: string
  /**
   * The bytes in S3 are client-side ciphertext. Skips the malware scan (it can't
   * read ciphertext) and emits no processor work; the row is marked
   * `e2e_unscanned` + `skipped`. Caller passes placeholder filename/mime.
   */
  e2e?: boolean
}

/** Server-forced metadata for E2E uploads — the real values ride encrypted. */
export const E2E_PLACEHOLDER_FILENAME = "encrypted"
export const E2E_PLACEHOLDER_MIME_TYPE = "application/octet-stream"

/** The raw facts an upload entry point knows after multer streams a file to S3. */
export interface UploadedFileFacts {
  id: string
  workspaceId: string
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
}

/**
 * Derive the create params from an uploaded file and the caller's E2E intent —
 * the single chokepoint every upload entry point (first-party + public API)
 * routes through, so the threat-model rule "E2E ⇒ the server keeps no real
 * filename/mime" can't drift between them. For E2E we overwrite the client's
 * metadata with placeholders by construction; the real values ride encrypted in
 * the message's attachmentRefs.
 */
export function buildUploadParams(file: UploadedFileFacts, e2e: boolean): CreateAttachmentParams {
  return {
    ...file,
    filename: e2e ? E2E_PLACEHOLDER_FILENAME : file.filename,
    mimeType: e2e ? E2E_PLACEHOLDER_MIME_TYPE : file.mimeType,
    e2e,
  }
}

/**
 * Parse the multipart `e2e` flag. Form fields arrive as the string `"true"`;
 * JSON callers may send a real boolean. Anything else (absent/other) is false.
 */
const e2eUploadFlagSchema = z
  .object({ e2e: z.union([z.literal("true"), z.boolean()]).optional() })
  .transform((body) => body.e2e === "true" || body.e2e === true)

export function parseE2eUploadFlag(body: unknown): boolean {
  const parsed = e2eUploadFlagSchema.safeParse(body)
  return parsed.success ? parsed.data : false
}

export type CreateAttachmentForUploadResult =
  | { status: "created"; attachment: Attachment }
  | { status: "blocked"; reason: string }
  | { status: "cleanup_failed"; attachmentId: string }

export interface ReserveAttachmentParams {
  id: string
  workspaceId: string
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  e2e: boolean
  largeUploadsEnabled: boolean
}

export interface ReserveAttachmentResult {
  attachment: Attachment
  multipart: { partSizeBytes: number; partCount: number } | null
}

export type CompleteReservedUploadResult =
  | { status: "created"; attachment: Attachment }
  | { status: "blocked"; reason: string }
  | { status: "size_mismatch"; expectedSizeBytes: number; receivedSizeBytes: number }
  | { status: "conflict"; reason: string }

export type CompleteMultipartUploadResult =
  | CompleteReservedUploadResult
  | { status: "parts_missing"; missingPartNumbers: number[] }

export type SignUploadPartsResult =
  | {
      status: "signed"
      parts: { partNumber: number; url: string; sizeBytes: number }[]
      uploaded: { partNumber: number; sizeBytes: number }[]
      expiresIn: number
    }
  | { status: "invalid_part_numbers"; invalidPartNumbers: number[] }

export type ClaimReservedUploadResult =
  | { status: "claimed"; attachment: Attachment; upload: AttachmentUpload }
  | ClaimRefusal

export type ClaimRefusal =
  | { status: "reservation_not_found" }
  | { status: "attachment_not_found" }
  | { status: "forbidden" }
  | { status: "not_multipart" }
  | { status: "already_complete" }

export type CopyOutcome = "clean" | "quarantined" | "failed"

export type ReportUploadFailureResult = "reported" | "already_settled" | "not_found" | "forbidden"

/** Reserved/uploading rows idle this long flip to `failed` (dead client). */
const STALE_UPLOAD_FAIL_AFTER_MS = 4 * 60 * 60 * 1000
/** Failed rows idle this long flip to `abandoned`; unbound ones are deleted. */
const STALE_UPLOAD_ABANDON_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const STALE_UPLOAD_SWEEP_BATCH_SIZE = 200
/** The scan window is an 8 KB read, a HEAD and one transaction: about a second. */
const SCAN_WINDOW_WAIT_MS = 10_000
const SCAN_WINDOW_POLL_MS = 250

function requireMultipartPartSize(upload: AttachmentUpload): number {
  if (upload.multipartPartSizeBytes === null) {
    throw new Error(`Upload reservation for attachment ${upload.attachmentId} is not multipart`)
  }
  return upload.multipartPartSizeBytes
}

export class AttachmentService {
  constructor(
    private pool: Pool,
    private storage: StorageProvider,
    private malwareScanner: MalwareScanner
  ) {}

  /**
   * Create the attachment row BEFORE its bytes exist so the id can bind to a
   * message while the upload continues (send-while-uploading). The row is
   * `pending_upload` — bindable by its uploader, never downloadable — and an
   * `attachment_uploads` tracking row (INV-57) carries the transient workflow
   * state until the upload settles.
   */
  async reserve(params: ReserveAttachmentParams): Promise<ReserveAttachmentResult> {
    const filename = params.e2e ? E2E_PLACEHOLDER_FILENAME : params.filename
    const storagePath = `${params.workspaceId}/${params.id}/${filename}`
    const multipart = shouldOfferMultipart({
      sizeBytes: params.sizeBytes,
      e2e: params.e2e,
      flagOn: params.largeUploadsEnabled,
    })
      ? {
          partSizeBytes: MULTIPART_PART_SIZE_BYTES,
          partCount: multipartPartCount(params.sizeBytes, MULTIPART_PART_SIZE_BYTES),
        }
      : null
    return withTransaction(this.pool, async (client) => {
      const attachment = await AttachmentRepository.insert(client, {
        id: params.id,
        workspaceId: params.workspaceId,
        uploadedBy: params.uploadedBy,
        filename,
        mimeType: params.e2e ? E2E_PLACEHOLDER_MIME_TYPE : params.mimeType,
        sizeBytes: params.sizeBytes,
        storagePath,
        safetyStatus: AttachmentSafetyStatuses.PENDING_UPLOAD,
        e2eOnly: params.e2e,
      })
      await AttachmentUploadRepository.insert(client, {
        id: attachmentUploadId(),
        workspaceId: params.workspaceId,
        attachmentId: params.id,
        uploadedBy: params.uploadedBy,
        expectedSizeBytes: params.sizeBytes,
        multipartPartSizeBytes: multipart?.partSizeBytes ?? null,
      })
      return { attachment, multipart }
    })
  }

  /**
   * Settle a reserved upload after multer streamed the bytes to the reserved
   * storage path. Runs the malware scan (E2E ciphertext skips it), flips
   * `safety_status` off `pending_upload`, deletes the tracking row on success,
   * and — when the attachment is already bound to a message — emits
   * `attachment:upload_status_changed` so every viewer's chip settles.
   *
   * The route's validation middleware already checked ownership/state before
   * any byte reached S3; reaching here without a tracking row means either a
   * wiring bug or a concurrent duplicate completion (two tabs resuming the
   * same persisted job) whose winner already settled — the latter is treated
   * as idempotent success.
   */
  async completeReservedUpload(params: { attachment: Attachment }): Promise<CompleteReservedUploadResult> {
    const { attachment } = params
    const upload = await AttachmentUploadRepository.findByAttachmentId(this.pool, attachment.workspaceId, attachment.id)
    if (!upload) {
      const settled = await this.settledDuplicate(attachment.workspaceId, attachment.id)
      if (settled) return settled
      // Deleted while the bytes were landing: the delete ran before the object existed, and
      // nothing else removes an object that has no row.
      if (!(await AttachmentRepository.findById(this.pool, attachment.workspaceId, attachment.id))) {
        await this.storage.delete(attachment.storagePath)
      }
      throw new Error(`No upload reservation found for attachment ${attachment.id}`)
    }

    // What actually landed, from a HeadObject on the stored object. Multer's
    // reported size can NOT be trusted here: for bodies large enough that
    // lib-storage goes multipart (>5MB) it reports 0 (`total` is never emitted
    // for streams), which would fail every large upload. The stat's ETag also
    // anchors the settle-time write-race check below.
    const storedStat = await this.storage.getObjectStat(attachment.storagePath)

    // The reservation declared its byte count. A mismatch means a truncated
    // transfer or a caller lying about size — mark failed (retryable, the
    // next attempt overwrites the same key).
    if (storedStat.sizeBytes !== upload.expectedSizeBytes) {
      await withTransaction(this.pool, async (client) => {
        const failed = await AttachmentUploadRepository.markFailed(client, attachment.workspaceId, attachment.id, {
          code: "size_mismatch",
          message: `Expected ${upload.expectedSizeBytes} bytes, received ${storedStat.sizeBytes}`,
        })
        if (failed) {
          const row = await AttachmentRepository.findById(client, attachment.workspaceId, attachment.id)
          if (row) await this.publishUploadStatusChanged(client, row, AttachmentUploadStatuses.FAILED)
        }
      })
      return {
        status: "size_mismatch",
        expectedSizeBytes: upload.expectedSizeBytes,
        receivedSizeBytes: storedStat.sizeBytes,
      }
    }

    if (attachment.e2eOnly) {
      const settled = await withTransaction(this.pool, async (client) => {
        // Lock the row so this settle serializes with a concurrent
        // send binding the id — whichever commits second sees the other.
        const current = await AttachmentRepository.findByIdForUpdate(client, attachment.workspaceId, attachment.id)
        if (!current) throw new Error(`Attachment row missing for reservation ${attachment.id}`)
        const marked = await AttachmentUploadRepository.markUploaded(client, attachment.workspaceId, attachment.id)
        if (!marked) return null // concurrent duplicate — resolved below
        await this.transitionReservedSafety(client, current, AttachmentSafetyStatuses.E2E_UNSCANNED)
        await AttachmentRepository.updateProcessingStatus(
          client,
          attachment.workspaceId,
          attachment.id,
          ProcessingStatuses.SKIPPED
        )
        await AttachmentUploadRepository.deleteByAttachmentId(client, attachment.workspaceId, attachment.id)
        const updated = await AttachmentRepository.findById(client, attachment.workspaceId, attachment.id)
        if (!updated) throw new Error(`Attachment not found after upload completion: ${attachment.id}`)
        await this.publishUploadStatusChanged(client, updated, AttachmentUploadStatuses.UPLOADED)
        return updated
      })
      if (!settled) {
        const duplicate = await this.settledDuplicate(attachment.workspaceId, attachment.id)
        if (duplicate) return duplicate
        throw new Error(`Attachment upload ${attachment.id} is not in a completable state`)
      }
      return { status: "created", attachment: settled }
    }

    // Bytes exist now — enter the scan window. Scan runs outside any
    // transaction (INV-41), then the settle transaction applies the verdict.
    const enteredScan = await withTransaction(this.pool, async (client) => {
      const current = await AttachmentRepository.findByIdForUpdate(client, attachment.workspaceId, attachment.id)
      if (!current) throw new Error(`Attachment row missing for reservation ${attachment.id}`)
      const marked = await AttachmentUploadRepository.markUploaded(client, attachment.workspaceId, attachment.id)
      if (!marked) return false // concurrent duplicate — resolved below
      await this.transitionReservedSafety(client, current, AttachmentSafetyStatuses.PENDING_SCAN)
      return true
    })
    if (!enteredScan) {
      const duplicate = await this.settledDuplicate(attachment.workspaceId, attachment.id)
      if (duplicate) return duplicate
      throw new Error(`Attachment upload ${attachment.id} is not in a completable state`)
    }

    const scanResult = await this.malwareScanner.scan({
      storagePath: attachment.storagePath,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
    })

    // The scan read bytes at a PATH; verify the object is still the exact
    // version this request validated (the entry stat's ETag) before blessing
    // the verdict — a concurrent POST to the same reservation could otherwise
    // land different bytes between the scan read and the verdict commit. The
    // HEAD runs BEFORE the settle transaction (INV-41: no network I/O while
    // holding a connection + row lock); the residual HEAD→commit window is a
    // few milliseconds, versus the whole scan duration without the check.
    const settleStat = await this.storage.getObjectStat(attachment.storagePath)
    if (settleStat.etag !== storedStat.etag) {
      await withTransaction(this.pool, async (client) => {
        const failed = await AttachmentUploadRepository.markFailed(client, attachment.workspaceId, attachment.id, {
          code: "concurrent_overwrite",
          message: "Stored bytes changed while the scan ran",
        })
        if (failed) {
          const row = await AttachmentRepository.findById(client, attachment.workspaceId, attachment.id)
          if (row) await this.publishUploadStatusChanged(client, row, AttachmentUploadStatuses.FAILED)
        }
      })
      return { status: "conflict", reason: "Stored bytes changed while the scan ran; retry the upload" }
    }

    const settled = await withTransaction(this.pool, async (client) => {
      const current = await AttachmentRepository.findByIdForUpdate(client, attachment.workspaceId, attachment.id)
      if (!current) throw new Error(`Attachment ${attachment.id} was deleted before safety status could be updated`)

      await this.transitionReservedSafety(client, current, scanResult.status)

      if (scanResult.status === AttachmentSafetyStatuses.CLEAN) {
        // Same worker trigger the synchronous upload path emits — caption,
        // thumbnail, extraction, and transcode dispatch from this event.
        await OutboxRepository.insert(client, "attachment:uploaded", {
          workspaceId: attachment.workspaceId,
          attachmentId: attachment.id,
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          sizeBytes: storedStat.sizeBytes,
          storagePath: attachment.storagePath,
        })
      } else {
        await AttachmentRepository.updateProcessingStatus(
          client,
          attachment.workspaceId,
          attachment.id,
          ProcessingStatuses.SKIPPED
        )
        logger.warn(
          { attachmentId: attachment.id, reason: scanResult.reason ?? "unknown" },
          "Reserved attachment upload quarantined by malware scanner"
        )
      }

      await AttachmentUploadRepository.deleteByAttachmentId(client, attachment.workspaceId, attachment.id)
      const updated = await AttachmentRepository.findById(client, attachment.workspaceId, attachment.id)
      if (!updated) throw new Error(`Attachment not found after safety update: ${attachment.id}`)
      await this.publishUploadStatusChanged(client, updated, AttachmentUploadStatuses.UPLOADED)
      return updated
    })

    const blockReason = this.getSharingBlockReason(settled)
    if (!blockReason) return { status: "created", attachment: settled }

    // Quarantined: never keep the bytes. An unbound row is deleted outright
    // (mirrors createForUpload); a bound one stays as a blocked tombstone the
    // message renders, minus its S3 object.
    if (!settled.messageId) {
      try {
        await this.delete(attachment.workspaceId, settled.id)
      } catch (err) {
        logger.error({ err, attachmentId: settled.id }, "Failed to clean up quarantined reserved upload")
      }
    } else {
      try {
        await this.storage.delete(settled.storagePath)
      } catch (err) {
        logger.error({ err, attachmentId: settled.id }, "Failed to delete quarantined reserved upload bytes")
      }
    }
    return { status: "blocked", reason: blockReason }
  }

  /**
   * Ownership/state gate for every route that writes a reservation's bytes.
   * Marks the tracking row `uploading` (also what lets a retry restart a
   * failed or swept-abandoned transfer and keeps a long upload from being
   * swept as idle), and rejects settled uploads.
   */
  async claimReservedUpload(params: {
    workspaceId: string
    attachmentId: string
    uploadedBy: string
    multipart: boolean
  }): Promise<ClaimReservedUploadResult> {
    const { workspaceId, attachmentId, uploadedBy } = params
    const upload = await AttachmentUploadRepository.findByAttachmentId(this.pool, workspaceId, attachmentId)
    if (!upload) return { status: "reservation_not_found" }
    if (upload.uploadedBy !== uploadedBy) return { status: "forbidden" }
    const attachment = await AttachmentRepository.findById(this.pool, workspaceId, attachmentId)
    if (!attachment) return { status: "attachment_not_found" }
    if (params.multipart && upload.multipartPartSizeBytes === null) return { status: "not_multipart" }
    const marked = await AttachmentUploadRepository.markUploading(this.pool, workspaceId, attachmentId)
    if (marked) return { status: "claimed", attachment, upload: marked }
    // The upload is in its scan window. A retry whose first answer was lost lands here, so it
    // waits for the settle and gets what a call after the window gets.
    const settled = await this.waitForScanWindow(workspaceId, attachmentId)
    return { status: settled ? "reservation_not_found" : "already_complete" }
  }

  private async waitForScanWindow(workspaceId: string, attachmentId: string): Promise<boolean> {
    const deadline = Date.now() + SCAN_WINDOW_WAIT_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, SCAN_WINDOW_POLL_MS))
      const upload = await AttachmentUploadRepository.findByAttachmentId(this.pool, workspaceId, attachmentId)
      if (!upload) return true
    }
    return false
  }

  /**
   * Presign the requested parts of a multipart reservation, creating the S3
   * multipart upload on first use. Also reports the parts S3 already holds so
   * a resuming client skips them.
   */
  async signUploadParts(params: {
    attachment: Attachment
    upload: AttachmentUpload
    partNumbers: number[]
  }): Promise<SignUploadPartsResult> {
    const { attachment, upload, partNumbers } = params
    const partSizeBytes = requireMultipartPartSize(upload)
    const partCount = multipartPartCount(upload.expectedSizeBytes, partSizeBytes)
    const invalidPartNumbers = partNumbers.filter((n) => n < 1 || n > partCount)
    if (invalidPartNumbers.length > 0) return { status: "invalid_part_numbers", invalidPartNumbers }

    const expectedPart = (partNumber: number) => ({
      partNumber,
      sizeBytes: multipartPartLength(upload.expectedSizeBytes, partSizeBytes, partNumber),
    })
    const ensured = await this.ensureMultipartUpload(attachment, upload)
    if (ensured === "assembled") {
      return {
        status: "signed",
        parts: [],
        uploaded: Array.from({ length: partCount }, (_, i) => expectedPart(i + 1)),
        expiresIn: MULTIPART_URL_EXPIRES_SECONDS,
      }
    }
    const { uploadId, parts: uploaded } = ensured
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => {
        const { sizeBytes } = expectedPart(partNumber)
        const url = await this.storage.getSignedUploadPartUrl(
          attachment.storagePath,
          uploadId,
          partNumber,
          sizeBytes,
          MULTIPART_URL_EXPIRES_SECONDS
        )
        return { partNumber, url, sizeBytes }
      })
    )
    return {
      status: "signed",
      parts,
      // A wrong-size part fails completion, so it must be re-uploaded, not skipped.
      uploaded: uploaded
        .filter((p) => p.sizeBytes === expectedPart(p.partNumber).sizeBytes)
        .map(({ partNumber, sizeBytes }) => ({ partNumber, sizeBytes })),
      expiresIn: MULTIPART_URL_EXPIRES_SECONDS,
    }
  }

  /**
   * Assemble the uploaded parts into the reserved object, then settle it
   * through `completeReservedUpload`. An upload S3 no longer knows falls
   * through to the settle: a retry after a successful assemble finds the
   * object already in place.
   */
  async completeMultipartUpload(params: {
    attachment: Attachment
    upload: AttachmentUpload
  }): Promise<CompleteMultipartUploadResult> {
    const { attachment, upload } = params
    const partSizeBytes = requireMultipartPartSize(upload)
    const partCount = multipartPartCount(upload.expectedSizeBytes, partSizeBytes)
    const expected = Array.from({ length: partCount }, (_, i) => ({
      partNumber: i + 1,
      sizeBytes: multipartPartLength(upload.expectedSizeBytes, partSizeBytes, i + 1),
    }))
    if (!upload.multipartUploadId) {
      return { status: "parts_missing", missingPartNumbers: expected.map((p) => p.partNumber) }
    }

    const listed = await this.storage.listUploadedParts(attachment.storagePath, upload.multipartUploadId)
    let uploadGone = listed === null
    if (listed) {
      const byNumber = new Map(listed.map((part) => [part.partNumber, part]))
      const missingPartNumbers = expected
        .filter((p) => byNumber.get(p.partNumber)?.sizeBytes !== p.sizeBytes)
        .map((p) => p.partNumber)
      if (missingPartNumbers.length > 0) return { status: "parts_missing", missingPartNumbers }
      uploadGone = !(await this.storage.completeMultipartUpload(
        attachment.storagePath,
        upload.multipartUploadId,
        expected.map((p) => byNumber.get(p.partNumber)!)
      ))
    }
    // Gone with no object: aborted out from under us (lifecycle rule, sweep).
    // Forget it so the next sign starts a fresh upload.
    if (uploadGone && !(await this.storage.objectExists(attachment.storagePath))) {
      await AttachmentUploadRepository.clearMultipartUploadId(
        this.pool,
        attachment.workspaceId,
        attachment.id,
        upload.multipartUploadId
      )
      return { status: "parts_missing", missingPartNumbers: expected.map((p) => p.partNumber) }
    }
    return this.completeReservedUpload({ attachment })
  }

  /**
   * Claim and complete a multipart reservation for its uploader. A repeated
   * completion finds no tracking row and resolves to the first one's result.
   */
  async completeMultipartReservation(params: {
    workspaceId: string
    attachmentId: string
    uploadedBy: string
  }): Promise<ClaimRefusal | CompleteMultipartUploadResult> {
    const claim = await this.claimReservedUpload({ ...params, multipart: true })
    if (claim.status === "claimed") return this.completeMultipartUpload(claim)
    if (claim.status !== "reservation_not_found") return claim
    const attachment = await AttachmentRepository.findById(this.pool, params.workspaceId, params.attachmentId)
    if (!attachment) return { status: "attachment_not_found" }
    if (attachment.uploadedBy !== params.uploadedBy) return { status: "forbidden" }
    return this.completeReservedUpload({ attachment })
  }

  private async ensureMultipartUpload(
    attachment: Attachment,
    upload: AttachmentUpload
  ): Promise<{ uploadId: string; parts: UploadedPart[] } | "assembled"> {
    const { workspaceId, id, storagePath } = attachment
    if (upload.multipartUploadId) {
      const parts = await this.storage.listUploadedParts(storagePath, upload.multipartUploadId)
      if (parts) return { uploadId: upload.multipartUploadId, parts }
      // Storage forgets an upload once it is assembled. The object is then what completion
      // settles, and a fresh upload would make the client send every part again.
      if (await this.storage.objectExists(storagePath)) return "assembled"
      await AttachmentUploadRepository.clearMultipartUploadId(this.pool, workspaceId, id, upload.multipartUploadId)
    }

    const created = await this.storage.createMultipartUpload(storagePath, storedContentType(attachment.mimeType))
    const stored = await AttachmentUploadRepository.setMultipartUploadId(this.pool, workspaceId, id, created)
    if (stored === created) return { uploadId: created, parts: [] }

    await this.storage.abortMultipartUpload(storagePath, created)
    if (!stored) throw new Error(`Upload reservation for attachment ${id} disappeared while starting multipart`)
    return { uploadId: stored, parts: (await this.storage.listUploadedParts(storagePath, stored)) ?? [] }
  }

  /**
   * Client-reported terminal upload failure (retries exhausted, tab closing).
   * Without this, a dead upload keeps every viewer's chip on "Uploading…"
   * until the staleness sweep catches it hours later.
   */
  async reportUploadFailure(params: {
    workspaceId: string
    attachmentId: string
    userId: string
    errorMessage?: string
  }): Promise<ReportUploadFailureResult> {
    const upload = await AttachmentUploadRepository.findByAttachmentId(
      this.pool,
      params.workspaceId,
      params.attachmentId
    )
    if (!upload) return "not_found"
    if (upload.uploadedBy !== params.userId) return "forbidden"

    return withTransaction(this.pool, async (client) => {
      const failed = await AttachmentUploadRepository.markFailed(client, params.workspaceId, params.attachmentId, {
        code: "client_reported",
        message: params.errorMessage?.slice(0, 500) ?? null,
      })
      // CAS miss: already failed (idempotent re-report) or already settled —
      // a late report must not clobber an upload that actually completed.
      if (!failed) return upload.status === AttachmentUploadStatuses.FAILED ? "reported" : "already_settled"
      const row = await AttachmentRepository.findById(client, params.workspaceId, params.attachmentId)
      if (row) await this.publishUploadStatusChanged(client, row, AttachmentUploadStatuses.FAILED)
      return "reported"
    })
  }

  /**
   * Settles a shared channel's copy of a host attachment: its bytes landed
   * (`clean`), the host blocked it (`quarantined`), or the copy gave up
   * (`failed`). A copy never emits `attachment:uploaded`: the host already
   * scanned it, and nothing in the partner reads host files. Idempotent: a row
   * that is no longer awaiting its copy is left as it is.
   */
  async settleCopy(workspaceId: string, attachmentId: string, outcome: CopyOutcome): Promise<void> {
    await withTransaction(this.pool, (client) =>
      this.settleCopyInTransaction(client, workspaceId, attachmentId, outcome)
    )
  }

  /** `settleCopy` inside a caller's open transaction, such as a queue's dead-letter move. */
  async settleCopyInTransaction(
    client: Querier,
    workspaceId: string,
    attachmentId: string,
    outcome: CopyOutcome
  ): Promise<void> {
    const current = await AttachmentRepository.findByIdForUpdate(client, workspaceId, attachmentId)
    if (current?.safetyStatus !== AttachmentSafetyStatuses.PENDING_UPLOAD) return

    if (outcome === "failed") {
      const failed = await AttachmentUploadRepository.markFailed(client, workspaceId, attachmentId, {
        code: "copy_failed",
      })
      if (failed) await this.publishUploadStatusChanged(client, current, AttachmentUploadStatuses.FAILED)
      return
    }

    await this.transitionReservedSafety(
      client,
      current,
      outcome === "clean" ? AttachmentSafetyStatuses.CLEAN : AttachmentSafetyStatuses.QUARANTINED
    )
    await AttachmentUploadRepository.deleteByAttachmentId(client, workspaceId, attachmentId)
    const settled = await AttachmentRepository.findById(client, workspaceId, attachmentId)
    if (!settled) throw new Error(`Attachment not found after settling its copy: ${attachmentId}`)
    await this.publishUploadStatusChanged(client, settled, AttachmentUploadStatuses.UPLOADED)
  }

  /**
   * Cron sweep for uploads whose client died without reporting: idle
   * reserved/uploading rows flip to `failed` (viewers see it), long-failed
   * rows flip to `abandoned` — deleting never-bound zombie attachment rows and
   * their S3 objects — and orphaned scan-window rows are dropped.
   */
  async sweepStaleUploads(options?: {
    failAfterMs?: number
    abandonAfterMs?: number
    batchSize?: number
  }): Promise<{ failed: number; abandoned: number; deleted: number }> {
    const failAfterMs = options?.failAfterMs ?? STALE_UPLOAD_FAIL_AFTER_MS
    const abandonAfterMs = options?.abandonAfterMs ?? STALE_UPLOAD_ABANDON_AFTER_MS
    const batchSize = options?.batchSize ?? STALE_UPLOAD_SWEEP_BATCH_SIZE

    const { failed, abandoned, orphanStoragePaths, abandonedMultipartUploads } = await withTransaction(
      this.pool,
      async (client) => {
        const failed = await AttachmentUploadRepository.failStale(client, {
          olderThan: new Date(Date.now() - failAfterMs),
          limit: batchSize,
        })
        const abandoned = await AttachmentUploadRepository.abandonStaleFailed(client, {
          olderThan: new Date(Date.now() - abandonAfterMs),
          limit: batchSize,
        })

        // Scan-window orphans (settle crashed after markUploaded): drop the
        // tracking row and quarantine any attachment still stuck pending_scan —
        // the boot-time stale-scan recovery deliberately skips rows this sweep
        // owns, so nothing else would ever settle them.
        const scanOrphans = await AttachmentUploadRepository.deleteStaleUploaded(client, {
          olderThan: new Date(Date.now() - failAfterMs),
          limit: batchSize,
        })
        const quarantined = await AttachmentRepository.quarantineStuckPendingScans(client, scanOrphans)
        const scanOrphanEvents = scanOrphans
          .filter(
            (u) =>
              u.messageId &&
              u.streamId &&
              quarantined.some((q) => q.workspaceId === u.workspaceId && q.attachmentId === u.attachmentId)
          )
          .map((u) => ({
            eventType: "attachment:upload_status_changed" as const,
            payload: {
              workspaceId: u.workspaceId,
              attachmentId: u.attachmentId,
              uploadStatus: AttachmentUploadStatuses.FAILED,
              safetyStatus: AttachmentSafetyStatuses.QUARANTINED,
              streamId: u.streamId!,
              messageId: u.messageId!,
            },
          }))
        if (scanOrphanEvents.length > 0) {
          await OutboxRepository.insertMany(client, scanOrphanEvents)
        }

        const bound = [...failed, ...abandoned].filter((u) => u.messageId && u.streamId)
        if (bound.length > 0) {
          await OutboxRepository.insertMany(
            client,
            bound.map((u) => ({
              eventType: "attachment:upload_status_changed" as const,
              payload: {
                workspaceId: u.workspaceId,
                attachmentId: u.attachmentId,
                uploadStatus: u.status,
                safetyStatus: AttachmentSafetyStatuses.PENDING_UPLOAD,
                streamId: u.streamId!,
                messageId: u.messageId!,
              },
            }))
          )
        }

        // Abandoned and never bound: nothing references the row — delete it (and
        // its tracking row) so zombies don't accumulate; S3 objects go after
        // commit (partial uploads may have left bytes at the reserved key).
        const orphans = abandoned.filter((u) => !u.messageId)
        if (orphans.length > 0) {
          const orphanIdsByWorkspace = new Map<string, string[]>()
          for (const u of orphans) {
            orphanIdsByWorkspace.set(u.workspaceId, [
              ...(orphanIdsByWorkspace.get(u.workspaceId) ?? []),
              u.attachmentId,
            ])
          }
          for (const [workspaceId, orphanIds] of orphanIdsByWorkspace) {
            await AttachmentRepository.deleteUnattachedByIds(client, workspaceId, orphanIds)
            await AttachmentUploadRepository.deleteByAttachmentIds(client, workspaceId, orphanIds)
          }
        }

        return {
          failed: failed.length,
          abandoned: abandoned.length,
          orphanStoragePaths: orphans.flatMap((u) => (u.storagePath ? [u.storagePath] : [])),
          abandonedMultipartUploads: abandoned.flatMap((u) =>
            u.storagePath && u.multipartUploadId ? [{ storagePath: u.storagePath, uploadId: u.multipartUploadId }] : []
          ),
        }
      }
    )

    for (const storagePath of orphanStoragePaths) {
      try {
        await this.storage.delete(storagePath)
      } catch (err) {
        logger.warn({ err, storagePath }, "Failed to delete abandoned upload bytes")
      }
    }
    for (const { storagePath, uploadId } of abandonedMultipartUploads) {
      try {
        await this.storage.abortMultipartUpload(storagePath, uploadId)
      } catch (err) {
        logger.warn({ err, storagePath }, "Failed to abort abandoned multipart upload")
      }
    }

    if (failed > 0 || orphanStoragePaths.length > 0) {
      logger.info({ failed, abandoned, deleted: orphanStoragePaths.length }, "Stale attachment upload sweep")
    }
    return { failed, abandoned, deleted: orphanStoragePaths.length }
  }

  /**
   * A duplicate completion lost its CAS (or found no tracking row) because a
   * concurrent request already settled the upload — two tabs resuming the same
   * persisted job both stream the same bytes, so the loser gets the winner's
   * result. Returns null when the state is genuinely wrong.
   */
  private async settledDuplicate(
    workspaceId: string,
    attachmentId: string
  ): Promise<CompleteReservedUploadResult | null> {
    const current = await AttachmentRepository.findById(this.pool, workspaceId, attachmentId)
    if (!current) return null
    if (isAttachmentSafeForSharing(current.safetyStatus)) return { status: "created", attachment: current }
    if (current.safetyStatus === AttachmentSafetyStatuses.QUARANTINED) {
      return { status: "blocked", reason: safetyStatusBlockReason(current.safetyStatus) }
    }
    return null
  }

  /**
   * CAS the safety status off its expected reserved-flow predecessor,
   * tolerating an idempotent replay (already at the target) but failing loudly
   * on any other divergence.
   */
  private async transitionReservedSafety(
    client: Querier,
    current: Attachment,
    to: AttachmentSafetyStatus
  ): Promise<void> {
    if (current.safetyStatus === to) return
    const updated = await AttachmentRepository.updateSafetyStatus(client, current.workspaceId, current.id, to, {
      onlyIfStatusIn: [AttachmentSafetyStatuses.PENDING_UPLOAD, AttachmentSafetyStatuses.PENDING_SCAN],
    })
    if (!updated) {
      throw new Error(
        `Attachment ${current.id} safety status transition rejected from ${current.safetyStatus} to ${to}`
      )
    }
  }

  /**
   * Viewers only render upload state for attachments bound to a message —
   * unbound reservations live in the uploader's own composer, which tracks
   * them locally. Callers pass the row as read inside their transaction, so
   * the bound-ness check serializes with a concurrent send (both take the
   * row lock).
   */
  private async publishUploadStatusChanged(
    client: Querier,
    attachment: Attachment,
    uploadStatus: AttachmentUploadStatus
  ): Promise<void> {
    if (!attachment.messageId || !attachment.streamId) return
    await OutboxRepository.insert(client, "attachment:upload_status_changed", {
      workspaceId: attachment.workspaceId,
      attachmentId: attachment.id,
      uploadStatus,
      safetyStatus: attachment.safetyStatus,
      streamId: attachment.streamId,
      messageId: attachment.messageId,
    })
  }

  /**
   * Records attachment metadata after file has been uploaded to S3.
   * The upload itself is handled by multer-s3 middleware (streaming, no temp files).
   * File is uploaded to workspace-level; streamId is set when attached to a message.
   * Malware scan runs before attachment processing workers are dispatched.
   */
  async create(params: CreateAttachmentParams): Promise<Attachment> {
    const sizeBytes =
      Number.isFinite(params.sizeBytes) && params.sizeBytes > 0
        ? params.sizeBytes
        : await this.storage.getObjectSize(params.storagePath)

    // E2E: the bytes are ciphertext the scanner can't read and processors can't
    // parse. Insert as unscanned + skipped and emit no `attachment:uploaded`
    // event — no caption/extract/transcode/embedding work is dispatched.
    if (params.e2e) {
      return withTransaction(this.pool, async (client) =>
        AttachmentRepository.insert(client, {
          id: params.id,
          workspaceId: params.workspaceId,
          uploadedBy: params.uploadedBy,
          // Force placeholders at the persistence boundary too, not only in
          // buildUploadParams — the threat-model rule "server keeps no real
          // filename/mime for E2E" then holds even for a caller that reaches
          // create() without going through that helper.
          filename: E2E_PLACEHOLDER_FILENAME,
          mimeType: E2E_PLACEHOLDER_MIME_TYPE,
          sizeBytes,
          storagePath: params.storagePath,
          safetyStatus: AttachmentSafetyStatuses.E2E_UNSCANNED,
          processingStatus: ProcessingStatuses.SKIPPED,
          e2eOnly: true,
        })
      )
    }

    const attachment = await withTransaction(this.pool, async (client) => {
      return AttachmentRepository.insert(client, {
        id: params.id,
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        uploadedBy: params.uploadedBy,
        filename: params.filename,
        mimeType: params.mimeType,
        sizeBytes,
        storagePath: params.storagePath,
        safetyStatus: AttachmentSafetyStatuses.PENDING_SCAN,
      })
    })

    const scanResult = await this.malwareScanner.scan({
      storagePath: params.storagePath,
      filename: params.filename,
      mimeType: params.mimeType,
    })

    return withTransaction(this.pool, async (client) => {
      const safetyUpdated = await AttachmentRepository.updateSafetyStatus(
        client,
        params.workspaceId,
        params.id,
        scanResult.status,
        {
          onlyIfStatus: AttachmentSafetyStatuses.PENDING_SCAN,
        }
      )
      if (!safetyUpdated) {
        const current = await AttachmentRepository.findById(client, params.workspaceId, params.id)
        if (!current) {
          throw new Error(`Attachment ${params.id} was deleted before safety status could be updated`)
        }
        throw new Error(
          `Attachment ${params.id} safety status transition rejected from ${current.safetyStatus} to ${scanResult.status}`
        )
      }

      if (scanResult.status === AttachmentSafetyStatuses.CLEAN) {
        // Emit outbox event for workers only after malware scan is clean.
        await OutboxRepository.insert(client, "attachment:uploaded", {
          workspaceId: params.workspaceId,
          attachmentId: params.id,
          filename: params.filename,
          mimeType: params.mimeType,
          sizeBytes,
          storagePath: params.storagePath,
        })
      } else {
        await AttachmentRepository.updateProcessingStatus(
          client,
          params.workspaceId,
          params.id,
          ProcessingStatuses.SKIPPED
        )
        logger.warn(
          {
            attachmentId: params.id,
            filename: params.filename,
            mimeType: params.mimeType,
            reason: scanResult.reason ?? "unknown",
          },
          "Attachment quarantined by malware scanner"
        )
      }

      const updated = await AttachmentRepository.findById(client, params.workspaceId, attachment.id)
      if (!updated) {
        throw new Error(`Attachment not found after safety update: ${attachment.id}`)
      }
      return updated
    })
  }

  /**
   * Creates an attachment for upload response flows.
   * Unsafe attachments are cleaned up immediately and return a blocked result.
   */
  async createForUpload(params: CreateAttachmentParams): Promise<CreateAttachmentForUploadResult> {
    const attachment = await this.create(params)
    const blockReason = this.getSharingBlockReason(attachment)

    if (!blockReason) {
      return { status: "created", attachment }
    }

    try {
      const deleted = await this.delete(params.workspaceId, attachment.id)
      if (!deleted) {
        logger.error({ attachmentId: attachment.id }, "Quarantined attachment cleanup did not delete attachment")
        return { status: "cleanup_failed", attachmentId: attachment.id }
      }
    } catch (err) {
      logger.error({ err, attachmentId: attachment.id }, "Failed to clean up quarantined upload")
      return { status: "cleanup_failed", attachmentId: attachment.id }
    }

    return { status: "blocked", reason: blockReason }
  }

  /**
   * Copy an existing CLEAN attachment's bytes + extraction into a fresh
   * uploader-owned, message-unbound row (persona knowledge-by-reference,
   * copy-on-attach). The result is an INDEPENDENT copy the persona owns
   * outright: a server-side S3 copy of the object (and its thumbnail when
   * present — persona-eligible mimes never carry one, but honour it), an
   * `attachments` row with `stream_id`/`message_id` NULL and `safety_status`
   * CLEAN, and either a copied `attachment_extractions` row — carrying
   * `summary_embedding` natively, no re-embed — or, when the source has no
   * extraction yet (still processing / failed), an `attachment:uploaded` outbox
   * event so the normal pipeline extracts the copy (INV-4, same transaction).
   *
   * `pdf_page_extractions` are deliberately NOT copied: the persona knowledge
   * path reads only `attachment_extractions`, and `read_attachment` (the only
   * per-page reader) is message-scoped, so a persona copy can never surface a
   * per-page read.
   *
   * The S3 copy runs BEFORE the row insert so an `attachments` row never points
   * at bytes that failed to land; a best-effort object cleanup runs if the
   * insert transaction throws so a copied object is never orphaned. Eligibility
   * (CLEAN / not e2e / mime / size) is the caller's gate — this assumes a
   * validated source.
   */
  async copyForPersona(params: { source: Attachment; newId: string; uploadedBy: string }): Promise<Attachment> {
    const { source, newId, uploadedBy } = params
    const newStoragePath = `${source.workspaceId}/${newId}/${source.filename}`
    let newThumbnailStoragePath: string | null = null

    // The cleanup guard starts BEFORE the first copy: a thumbnail copy that
    // rejects after the primary landed must still reap the primary object.
    try {
      await this.storage.copyObject(source.storagePath, newStoragePath)

      if (source.thumbnailStoragePath) {
        newThumbnailStoragePath = `${source.workspaceId}/${newId}/thumbnail.webp`
        await this.storage.copyObject(source.thumbnailStoragePath, newThumbnailStoragePath)
      }

      return await withTransaction(this.pool, async (client) => {
        const attachment = await AttachmentRepository.insert(client, {
          id: newId,
          workspaceId: source.workspaceId,
          uploadedBy,
          filename: source.filename,
          mimeType: source.mimeType,
          sizeBytes: source.sizeBytes,
          storagePath: newStoragePath,
          safetyStatus: AttachmentSafetyStatuses.CLEAN,
          processingStatus: source.processingStatus,
        })
        if (newThumbnailStoragePath && source.width != null && source.height != null) {
          await AttachmentRepository.updateImageVariant(client, source.workspaceId, newId, {
            thumbnailStoragePath: newThumbnailStoragePath,
            width: source.width,
            height: source.height,
          })
        }

        const extractionCopied = await AttachmentExtractionRepository.copyForAttachment(client, {
          id: extractionId(),
          sourceAttachmentId: source.id,
          attachmentId: newId,
          workspaceId: source.workspaceId,
        })
        if (!extractionCopied) {
          // No extraction on the source yet — kick the normal pipeline for the
          // copy in the same transaction (INV-4), mirroring create()'s emit.
          await OutboxRepository.insert(client, "attachment:uploaded", {
            workspaceId: source.workspaceId,
            attachmentId: newId,
            filename: source.filename,
            mimeType: source.mimeType,
            sizeBytes: source.sizeBytes,
            storagePath: newStoragePath,
          })
        }

        return attachment
      })
    } catch (err) {
      // Never leave a copied object without its row. Best-effort — the caller
      // surfaces the original error.
      await this.storage.delete(newStoragePath).catch((cleanupErr) => {
        logger.error({ cleanupErr, storagePath: newStoragePath }, "Failed to clean up persona copy object after error")
      })
      if (newThumbnailStoragePath) {
        await this.storage.delete(newThumbnailStoragePath).catch((cleanupErr) => {
          logger.error(
            { cleanupErr, storagePath: newThumbnailStoragePath },
            "Failed to clean up persona copy thumbnail after error"
          )
        })
      }
      throw err
    }
  }

  getSharingBlockReason(attachment: Attachment): string | null {
    if (isAttachmentSafeForSharing(attachment.safetyStatus)) {
      return null
    }
    return safetyStatusBlockReason(attachment.safetyStatus)
  }

  /** A file the other side of a shared channel sent stops loading once the share ends; its bytes stay for a reconnect. */
  async isFromEndedShare(attachment: Pick<Attachment, "id" | "workspaceId" | "streamId">): Promise<boolean> {
    if (!attachment.streamId) return false
    return (await AttachmentRepository.listFromEndedShare(this.pool, attachment.workspaceId, [attachment.id])).size > 0
  }

  async getById(workspaceId: string, id: string): Promise<Attachment | null> {
    return AttachmentRepository.findById(this.pool, workspaceId, id)
  }

  /**
   * Fetch an attachment and enforce workspace, stream-access, and sharing-safety
   * boundaries in one call. Returns null when any check fails so callers never
   * need to replicate the access-control logic inline.
   *
   * Stream-access check is satisfied either by the attachment's owning stream
   * being in `accessibleStreamIds`, or by an `attachment_references` row that
   * points at any accessible stream — keeping this consistent with the
   * `getDownloadUrl` chain so agent tools and public-api handlers honour
   * resends/Ariadne re-surfacings.
   */
  async getAccessible(
    id: string,
    scope: { workspaceId: string; accessibleStreamIds: string[] }
  ): Promise<Attachment | null> {
    return (await this.getAccessibleVia(id, scope))?.attachment ?? null
  }

  /** `getAccessible`, plus the accessible streams that grant the access. */
  async getAccessibleVia(
    id: string,
    { workspaceId, accessibleStreamIds }: { workspaceId: string; accessibleStreamIds: string[] }
  ): Promise<{ attachment: Attachment; viaStreamIds: string[] } | null> {
    const attachment = await AttachmentRepository.findById(this.pool, workspaceId, id)
    if (!attachment) {
      return null
    }
    const accessibleSet = new Set(accessibleStreamIds)
    let viaStreamIds = attachment.streamId && accessibleSet.has(attachment.streamId) ? [attachment.streamId] : []
    if (viaStreamIds.length === 0) {
      const refStreamIds = await AttachmentReferenceRepository.findReferencingStreamIds(this.pool, workspaceId, id)
      viaStreamIds = refStreamIds.filter((streamId) => accessibleSet.has(streamId))
    }
    if (viaStreamIds.length === 0) {
      return null
    }
    if (this.getSharingBlockReason(attachment) || (await this.isFromEndedShare(attachment))) {
      return null
    }
    return { attachment, viaStreamIds }
  }

  async getByIds(workspaceId: string, ids: string[]): Promise<Attachment[]> {
    return AttachmentRepository.findByIds(this.pool, workspaceId, ids)
  }

  async getByMessageId(workspaceId: string, messageId: string): Promise<Attachment[]> {
    return AttachmentRepository.findByMessageId(this.pool, workspaceId, messageId)
  }

  async getByMessageIds(workspaceId: string, messageIds: string[]): Promise<Map<string, Attachment[]>> {
    return AttachmentRepository.findByMessageIds(this.pool, workspaceId, messageIds)
  }

  getContent(attachment: Attachment): Promise<ObjectContent> {
    return this.storage.getObjectContent(attachment.storagePath)
  }

  async getDownloadUrl(attachment: Attachment, options?: { download?: boolean }): Promise<string> {
    const responseContentDisposition = options?.download ? buildContentDisposition(attachment.filename) : undefined
    return this.storage.getSignedDownloadUrl(attachment.storagePath, { responseContentDisposition })
  }

  /**
   * No FKs (INV-1): whoever deletes the attachments row owns the cascade to its
   * child rows — extraction, upload tracking, and any persona context-attachment
   * binding (else a dangling row eats a persona cap slot forever). One helper for
   * every row-delete path so a new child table can't get cascaded in one deleter
   * but not the other. Returns the deleted tracking row's multipart upload id
   * for the caller to abort after commit.
   */
  private async cascadeChildRows(client: PoolClient, workspaceId: string, id: string): Promise<string | null> {
    await AttachmentExtractionRepository.deleteByAttachmentId(client, workspaceId, id)
    const multipartUploadId = await AttachmentUploadRepository.deleteByAttachmentId(client, workspaceId, id)
    await AttachmentRepository.deletePersonaBindings(client, workspaceId, id)
    await VideoStoryboardRepository.deleteByAttachmentId(client, workspaceId, id)
    return multipartUploadId
  }

  private async deleteStoredBytes(storagePath: string, multipartUploadId: string | null): Promise<void> {
    const results = await Promise.allSettled([
      this.storage.delete(storagePath),
      multipartUploadId ? this.storage.abortMultipartUpload(storagePath, multipartUploadId) : undefined,
    ])
    const failure = results.find((r) => r.status === "rejected")
    if (failure) throw failure.reason
  }

  async delete(workspaceId: string, id: string): Promise<boolean> {
    const removed = await withTransaction(this.pool, async (client) => {
      const attachment = await AttachmentRepository.findByIdForUpdate(client, workspaceId, id)
      if (!attachment) {
        return null
      }

      const multipartUploadId = await this.cascadeChildRows(client, workspaceId, id)
      const deleted = await AttachmentRepository.delete(client, workspaceId, id)
      if (!deleted) {
        throw new Error(`Attachment ${id} could not be deleted after row lock`)
      }

      return { storagePath: attachment.storagePath, multipartUploadId }
    })

    if (!removed) {
      return false
    }

    await this.deleteStoredBytes(removed.storagePath, removed.multipartUploadId)
    return true
  }

  /**
   * Hard-delete an attachment ONLY while it is still free-floating (unbound to a
   * message and a stream), race-safe against a concurrent `attachToMessage` or
   * `attachToStream` (INV-20 — the predicate rides the DELETE). Used by the
   * persona context-attachment paths, where the file must never be destroyed
   * once a message or a doc has claimed it. Returns `{ deleted }`: `false` (extraction/upload
   * rows and the S3 object left intact) when the row was already claimed or gone.
   */
  async deleteIfUnbound(workspaceId: string, id: string): Promise<{ deleted: boolean }> {
    const removed = await withTransaction(this.pool, async (client) => {
      const storagePath = await AttachmentRepository.deleteIfUnbound(client, workspaceId, id)
      if (storagePath == null) {
        return null
      }
      const multipartUploadId = await this.cascadeChildRows(client, workspaceId, id)
      return { storagePath, multipartUploadId }
    })

    if (removed == null) {
      return { deleted: false }
    }

    await this.deleteStoredBytes(removed.storagePath, removed.multipartUploadId)
    return { deleted: true }
  }

  async recoverStalePendingScans(options?: { staleThresholdMs?: number; batchSize?: number }): Promise<number> {
    const staleThresholdMs = options?.staleThresholdMs ?? STALE_PENDING_SCAN_THRESHOLD_MS
    const batchSize = options?.batchSize ?? STALE_PENDING_SCAN_BATCH_SIZE

    if (staleThresholdMs <= 0) {
      throw new Error(`staleThresholdMs must be positive, got ${staleThresholdMs}`)
    }

    if (batchSize <= 0) {
      throw new Error(`batchSize must be positive, got ${batchSize}`)
    }

    const olderThan = new Date(Date.now() - staleThresholdMs)
    const recoveredIds = await withTransaction(this.pool, (client) =>
      AttachmentRepository.quarantineStalePendingScans(client, {
        olderThan,
        limit: batchSize,
      })
    )

    if (recoveredIds.length > 0) {
      logger.warn(
        {
          count: recoveredIds.length,
          attachmentIds: recoveredIds,
          staleThresholdMs,
        },
        "Recovered stale pending malware scans by quarantining attachments"
      )
    }

    return recoveredIds.length
  }
}
