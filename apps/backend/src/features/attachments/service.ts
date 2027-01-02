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

export function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, '\\"')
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
  streamId?: string
  e2e?: boolean
}

export const E2E_PLACEHOLDER_FILENAME = "encrypted"
export const E2E_PLACEHOLDER_MIME_TYPE = "application/octet-stream"

export interface UploadedFileFacts {
  id: string
  workspaceId: string
  uploadedBy: string
  filename: string
  mimeType: string
  sizeBytes: number
  storagePath: string
}

export function buildUploadParams(file: UploadedFileFacts, e2e: boolean): CreateAttachmentParams {
  return {
    ...file,
    filename: e2e ? E2E_PLACEHOLDER_FILENAME : file.filename,
    mimeType: e2e ? E2E_PLACEHOLDER_MIME_TYPE : file.mimeType,
    e2e,
  }
}

export const e2eUploadFlagSchema = z
  .object({ e2e: z.unknown().optional() })
  .catch({ e2e: undefined })
  .transform((body) => body.e2e === "true" || body.e2e === true)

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
  CompleteReservedUploadResult | { status: "parts_missing"; missingPartNumbers: number[] }

export type SignUploadPartsResult =
  | {
      status: "signed"
      parts: { partNumber: number; url: string; sizeBytes: number }[]
      uploaded: { partNumber: number; sizeBytes: number }[]
      expiresIn: number
    }
  | { status: "invalid_part_numbers"; invalidPartNumbers: number[] }

export type ClaimReservedUploadResult =
  { status: "claimed"; attachment: Attachment; upload: AttachmentUpload } | ClaimRefusal

export type ClaimRefusal =
  | { status: "reservation_not_found" }
  | { status: "attachment_not_found" }
  | { status: "forbidden" }
  | { status: "not_multipart" }
  | { status: "already_complete" }

export type CopyOutcome = "clean" | "quarantined" | "failed"

export type ReportUploadFailureResult = "reported" | "already_settled" | "not_found" | "forbidden"

const STALE_UPLOAD_FAIL_AFTER_MS = 4 * 60 * 60 * 1000
const STALE_UPLOAD_ABANDON_AFTER_MS = 7 * 24 * 60 * 60 * 1000
const STALE_UPLOAD_SWEEP_BATCH_SIZE = 200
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

  async reserve(params: ReserveAttachmentParams): Promise<ReserveAttachmentResult> {
    const filename = params.e2e ? E2E_PLACEHOLDER_FILENAME : params.filename
    const storagePath = `${params.workspaceId}/${params.id}/${filename}`
    const multipart = shouldOfferMultipart({ sizeBytes: params.sizeBytes, e2e: params.e2e })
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

  async completeReservedUpload(params: { attachment: Attachment }): Promise<CompleteReservedUploadResult> {
    const { attachment } = params
    const upload = await AttachmentUploadRepository.findByAttachmentId(this.pool, attachment.workspaceId, attachment.id)
    if (!upload) {
      const settled = await this.settledDuplicate(attachment.workspaceId, attachment.id)
      if (settled) return settled
      if (!(await AttachmentRepository.findById(this.pool, attachment.workspaceId, attachment.id))) {
        await this.storage.delete(attachment.storagePath)
      }
      throw new Error(`No upload reservation found for attachment ${attachment.id}`)
    }

    const storedStat = await this.storage.getObjectStat(attachment.storagePath)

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
        const current = await AttachmentRepository.findByIdForUpdate(client, attachment.workspaceId, attachment.id)
        if (!current) throw new Error(`Attachment row missing for reservation ${attachment.id}`)
        const marked = await AttachmentUploadRepository.markUploaded(client, attachment.workspaceId, attachment.id)
        if (!marked) return null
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

    const enteredScan = await withTransaction(this.pool, async (client) => {
      const current = await AttachmentRepository.findByIdForUpdate(client, attachment.workspaceId, attachment.id)
      if (!current) throw new Error(`Attachment row missing for reservation ${attachment.id}`)
      const marked = await AttachmentUploadRepository.markUploaded(client, attachment.workspaceId, attachment.id)
      if (!marked) return false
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
      uploaded: uploaded
        .filter((p) => p.sizeBytes === expectedPart(p.partNumber).sizeBytes)
        .map(({ partNumber, sizeBytes }) => ({ partNumber, sizeBytes })),
      expiresIn: MULTIPART_URL_EXPIRES_SECONDS,
    }
  }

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
      if (!failed) return upload.status === AttachmentUploadStatuses.FAILED ? "reported" : "already_settled"
      const row = await AttachmentRepository.findById(client, params.workspaceId, params.attachmentId)
      if (row) await this.publishUploadStatusChanged(client, row, AttachmentUploadStatuses.FAILED)
      return "reported"
    })
  }

  async settleCopy(workspaceId: string, attachmentId: string, outcome: CopyOutcome): Promise<void> {
    await withTransaction(this.pool, (client) =>
      this.settleCopyInTransaction(client, workspaceId, attachmentId, outcome)
    )
  }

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

  async create(params: CreateAttachmentParams): Promise<Attachment> {
    const sizeBytes =
      Number.isFinite(params.sizeBytes) && params.sizeBytes > 0
        ? params.sizeBytes
        : await this.storage.getObjectSize(params.storagePath)

    if (params.e2e) {
      return withTransaction(this.pool, async (client) =>
        AttachmentRepository.insert(client, {
          id: params.id,
          workspaceId: params.workspaceId,
          uploadedBy: params.uploadedBy,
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

  async copyForPersona(params: { source: Attachment; newId: string; uploadedBy: string }): Promise<Attachment> {
    const { source, newId, uploadedBy } = params
    const newStoragePath = `${source.workspaceId}/${newId}/${source.filename}`
    let newThumbnailStoragePath: string | null = null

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

  async isFromEndedShare(attachment: Pick<Attachment, "id" | "workspaceId" | "streamId">): Promise<boolean> {
    if (!attachment.streamId) return false
    return (await AttachmentRepository.listFromEndedShare(this.pool, attachment.workspaceId, [attachment.id])).size > 0
  }

  async getById(workspaceId: string, id: string): Promise<Attachment | null> {
    return AttachmentRepository.findById(this.pool, workspaceId, id)
  }

  async getAccessible(
    id: string,
    scope: { workspaceId: string; accessibleStreamIds: string[] }
  ): Promise<Attachment | null> {
    return (await this.getAccessibleVia(id, scope))?.attachment ?? null
  }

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
    if (!options?.download) return this.storage.getSignedDownloadUrl(attachment.storagePath)
    return this.storage.getSignedDownloadUrl(attachment.storagePath, {
      responseContentDisposition: buildContentDisposition(attachment.filename),
      responseContentType: storedContentType(attachment.mimeType),
    })
  }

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
