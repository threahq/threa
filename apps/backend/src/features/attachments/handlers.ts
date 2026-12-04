import { createHash } from "node:crypto"
import type { NextFunction, Request, Response } from "express"
import { z } from "zod"
import type { Pool } from "pg"
import {
  buildContentDisposition,
  buildUploadParams,
  parseE2eUploadFlag,
  type AttachmentService,
  type CompleteReservedUploadResult,
} from "./service"
import { MULTIPART_SIGN_BATCH_MAX, maxReservableSizeBytes } from "./multipart"
import { isAttachmentReadableViaShareOrReference, unboundAttachmentBlockedForCaller } from "./access"
import {
  AttachmentRepository,
  type Attachment,
  type AttachmentSearchCursor,
  type AttachmentSearchRow,
} from "./repository"
import { AttachmentUploadRepository, type AttachmentUpload } from "./upload-repository"
import { AttachmentExtractionRepository } from "./extraction-repository"
import type { StreamService } from "../streams"
import type { FeatureFlagService } from "../feature-flags"
import { setAuditSubjects } from "../access-log"
import { VideoTranscodeJobRepository } from "./video"
import { AUDIO_NORMALIZED_EXTENSION, AUDIO_NORMALIZED_MIME_TYPE } from "./audio"
import { isImageAttachment } from "./image-caption"
import { STORYBOARD_MIME_TYPE, type VideoStoryboardService } from "./storyboard"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { attachmentId as generateAttachmentId } from "../../lib/id"
import { HttpError } from "../../lib/errors"
import { setUntrustedContentHeaders } from "../../lib/untrusted-content"
import {
  ATTACHMENT_CATEGORIES,
  ProcessingStatuses,
  StreamConnectionErrorCodes,
  audioMimeType,
  isAudioAttachment,
  type AttachmentCategory,
} from "@threahq/types"

declare module "express" {
  interface Request {
    /** Set by `validateReservedUpload` for the reserved-content route. */
    reservedAttachment?: Attachment
  }
}

interface Dependencies {
  attachmentService: AttachmentService
  videoStoryboardService: VideoStoryboardService
  streamService: StreamService
  storage: StorageProvider
  featureFlagService: FeatureFlagService
  pool: Pool
}

const shareEndedError = () =>
  new HttpError("This file came from a shared channel that has since been disconnected", {
    status: 403,
    code: StreamConnectionErrorCodes.SHARE_ENDED,
  })

const reserveAttachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255).default("application/octet-stream"),
  sizeBytes: z.number().int().positive(),
  e2e: z.boolean().optional(),
})

const reportUploadFailureSchema = z.object({
  errorMessage: z.string().max(500).optional(),
})

const signUploadPartsSchema = z.object({
  partNumbers: z
    .array(z.number().int())
    .max(MULTIPART_SIGN_BATCH_MAX)
    .refine((numbers) => new Set(numbers).size === numbers.length, "Part numbers must be unique"),
})

function sendCompleteReservedUploadResult(res: Response, result: CompleteReservedUploadResult) {
  if (result.status === "size_mismatch") {
    return res.status(400).json({
      error: `Uploaded size ${result.receivedSizeBytes} does not match reserved size ${result.expectedSizeBytes}`,
    })
  }
  if (result.status === "conflict") {
    return res.status(409).json({ error: result.reason })
  }
  if (result.status === "blocked") {
    // Machine-readable code: the uploader's device drops its local job on
    // this so its chip converges with what every other viewer sees
    // ("Blocked by malware scan"), instead of a retryable-looking failure.
    return res.status(400).json({ error: result.reason, code: "attachment_blocked" })
  }
  res.status(201).json({ attachment: result.attachment })
}

export function createAttachmentHandlers({
  attachmentService,
  videoStoryboardService,
  streamService,
  storage,
  featureFlagService,
  pool,
}: Dependencies) {
  /**
   * Loads an attachment the caller may read, or writes the 404/403 response
   * (or throws the share-ended error) and returns null.
   */
  async function loadReadableAttachment(
    req: Request,
    res: Response,
    options: { sharingGate: boolean }
  ): Promise<Attachment | null> {
    const userId = req.user!.id
    const workspaceId = req.workspaceId!
    const { attachmentId } = req.params
    setAuditSubjects(res, [{ type: "attachment", id: attachmentId }])

    const attachment = await attachmentService.getById(workspaceId, attachmentId)
    if (!attachment) {
      res.status(404).json({ error: "Attachment not found" })
      return null
    }

    if (options.sharingGate) {
      const sharingBlockReason = attachmentService.getSharingBlockReason(attachment)
      if (sharingBlockReason) {
        res.status(403).json({ error: sharingBlockReason })
        return null
      }
    }

    // Direct stream access first, then the share-grant + inline-reference
    // fallback; the reusable rule lives in `access.ts`.
    if (attachment.streamId) {
      const accessible = await streamService.tryAccess(attachment.streamId, workspaceId, userId)
      if (!accessible) {
        const granted = await isAttachmentReadableViaShareOrReference(pool, attachment, workspaceId, userId)
        if (!granted) {
          res.status(403).json({ error: "Access denied" })
          return null
        }
      }
    } else if (unboundAttachmentBlockedForCaller(attachment, userId)) {
      res.status(403).json({ error: "Access denied" })
      return null
    }
    if (await attachmentService.isFromEndedShare(attachment)) {
      throw shareEndedError()
    }
    return attachment
  }

  /**
   * Streams a stored object. `ready` bytes never change for their URL, so they
   * are served immutable with a path-derived ETag; fall-through bytes get
   * `no-store` and no validator so a 304 never extends their life.
   */
  async function sendStoredObject(
    req: Request,
    res: Response,
    object: { storagePath: string; contentType: string; ready: boolean }
  ): Promise<void> {
    const etag = `"${createHash("sha256").update(object.storagePath).digest("hex")}"`
    res.set("Cache-Control", object.ready ? "private, max-age=31536000, immutable" : "private, no-store")
    setUntrustedContentHeaders(res)
    if (object.ready) res.set("ETag", etag)

    if (object.ready && req.headers["if-none-match"] === etag) {
      res.status(304).end()
      return
    }

    const range = typeof req.headers.range === "string" ? req.headers.range : undefined
    const content = await storage.getObjectContent(object.storagePath, { range })

    res.set("Content-Type", object.contentType)
    res.set("Accept-Ranges", "bytes")
    if (content.contentLength !== undefined) res.set("Content-Length", String(content.contentLength))
    if (content.contentRange) {
      res.status(206)
      res.set("Content-Range", content.contentRange)
    }

    content.stream.on("error", (err) => {
      if (!res.headersSent) {
        res.status(500).end()
      } else {
        // Headers (including Content-Length) are already on the wire — abort
        // the socket so the client sees a failed transfer instead of a
        // cleanly-terminated truncated 200 it would treat as complete.
        res.destroy(err)
      }
    })
    res.on("close", () => content.stream.destroy())
    content.stream.pipe(res)
  }

  /**
   * Ownership/state gate for every route that writes a reservation's bytes.
   * Marks the tracking row `uploading` (also what lets a retry restart a
   * failed or swept-abandoned transfer and keeps a long upload from being
   * swept as idle), and rejects settled uploads. With `allowSettled`, a
   * missing tracking row yields `upload: null` for the caller's own
   * attachment so a repeated completion can resolve idempotently.
   */
  async function claimReservedUpload(
    req: Request,
    res: Response,
    options: { multipart: boolean; allowSettled: true }
  ): Promise<{ attachment: Attachment; upload: AttachmentUpload | null } | null>
  async function claimReservedUpload(
    req: Request,
    res: Response,
    options: { multipart: boolean }
  ): Promise<{ attachment: Attachment; upload: AttachmentUpload } | null>
  async function claimReservedUpload(
    req: Request,
    res: Response,
    options: { multipart: boolean; allowSettled?: boolean }
  ): Promise<{ attachment: Attachment; upload: AttachmentUpload | null } | null> {
    const workspaceId = req.workspaceId!
    const userId = req.user!.id
    const { attachmentId } = req.params

    const upload = await AttachmentUploadRepository.findByAttachmentId(pool, workspaceId, attachmentId)
    if (!upload && !options.allowSettled) {
      res.status(404).json({ error: "Attachment upload reservation not found" })
      return null
    }
    if (upload && upload.uploadedBy !== userId) {
      res.status(403).json({ error: "Attachment upload reservation belongs to another user" })
      return null
    }
    const attachment = await AttachmentRepository.findById(pool, workspaceId, attachmentId)
    if (!attachment) {
      res.status(404).json({ error: "Attachment not found" })
      return null
    }
    if (!upload) {
      if (attachment.uploadedBy !== userId) {
        res.status(403).json({ error: "Attachment upload reservation belongs to another user" })
        return null
      }
      return { attachment, upload: null }
    }
    if (options.multipart && upload.multipartPartSizeBytes === null) {
      res.status(409).json({ error: "Attachment upload reservation is not multipart", code: "not_multipart" })
      return null
    }
    const marked = await AttachmentUploadRepository.markUploading(pool, workspaceId, attachmentId)
    if (!marked) {
      res.status(409).json({ error: "Attachment upload is already complete" })
      return null
    }
    return { attachment, upload: marked }
  }

  return {
    /**
     * Reserve an attachment id before its bytes exist. The returned id is
     * immediately usable in a message send (send-while-uploading); bytes
     * follow via POST .../attachments/:attachmentId/content.
     */
    async reserve(req: Request, res: Response) {
      const parsed = reserveAttachmentSchema.safeParse(req.body)
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid request body", details: parsed.error.format() })
      }
      const workspaceId = req.workspaceId!
      const id = generateAttachmentId()
      const largeUploads = await featureFlagService.getFlag(workspaceId, req.user!.workosUserId, "largeUploads")
      const maxSizeBytes = maxReservableSizeBytes({ e2e: parsed.data.e2e === true, flagOn: largeUploads === "on" })
      const sizeCheck = z.object({ sizeBytes: z.number().max(maxSizeBytes) }).safeParse(parsed.data)
      if (!sizeCheck.success) {
        return res.status(400).json({ error: "Invalid request body", details: sizeCheck.error.format(), maxSizeBytes })
      }
      const { attachment, multipart } = await attachmentService.reserve({
        id,
        workspaceId,
        uploadedBy: req.user!.id,
        filename: parsed.data.filename,
        mimeType: parsed.data.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        e2e: parsed.data.e2e === true,
        largeUploadsEnabled: largeUploads === "on",
      })
      res.status(201).json({
        attachment,
        multipart,
        upload: { method: "POST", url: `/api/workspaces/${workspaceId}/attachments/${id}/content`, field: "file" },
      })
    },

    /**
     * Gate for the reserved-content route, mounted BEFORE the S3 upload
     * middleware: multer-s3 streams bytes to the reserved key as they arrive,
     * so ownership/state must be rejected here — after the middleware runs, a
     * hostile POST would already have overwritten the object. Rejecting
     * settled uploads means nobody can swap bytes under an already-scanned
     * attachment.
     */
    async validateReservedUpload(req: Request, res: Response, next: NextFunction) {
      const claim = await claimReservedUpload(req, res, { multipart: false })
      if (!claim) return
      req.reservedAttachment = claim.attachment
      next()
    },

    /** Presign parts of a multipart reservation; also reports the parts already uploaded. */
    async signUploadParts(req: Request, res: Response) {
      const parsed = signUploadPartsSchema.safeParse(req.body)
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid request body", details: parsed.error.format() })
      }
      const claim = await claimReservedUpload(req, res, { multipart: true })
      if (!claim) return
      const result = await attachmentService.signUploadParts({ ...claim, partNumbers: parsed.data.partNumbers })
      if (result.status === "invalid_part_numbers") {
        return res.status(400).json({
          error: "Part numbers out of range",
          code: "invalid_part_numbers",
          invalidPartNumbers: result.invalidPartNumbers,
        })
      }
      res.json({ parts: result.parts, uploaded: result.uploaded, expiresIn: result.expiresIn })
    },

    /** Assemble a multipart reservation's parts and settle it like a reserved-content upload. */
    async completeMultipartUpload(req: Request, res: Response) {
      const claim = await claimReservedUpload(req, res, { multipart: true, allowSettled: true })
      if (!claim) return
      const result = claim.upload
        ? await attachmentService.completeMultipartUpload({ attachment: claim.attachment, upload: claim.upload })
        : await attachmentService.completeReservedUpload({ attachment: claim.attachment })
      if (result.status === "parts_missing") {
        return res.status(409).json({
          error: "Upload is missing parts",
          code: "parts_missing",
          missingPartNumbers: result.missingPartNumbers,
        })
      }
      sendCompleteReservedUploadResult(res, result)
    },

    /**
     * Complete a reserved upload after multer streamed the bytes to the
     * reserved storage path (scan + settle live in the service).
     */
    async completeReservedContent(req: Request, res: Response) {
      const reserved = req.reservedAttachment
      if (!reserved) {
        // The route wires validateReservedUpload before this handler; reaching
        // here without it is a wiring bug — fail loudly (INV-11).
        return res.status(500).json({ error: "Reserved upload was not validated" })
      }
      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }

      // Size/ETag validation reads the stored object directly (multer's
      // reported size is 0 for multipart-sized bodies) — the file object here
      // only proves multer ran and streamed to the reserved key.
      const result = await attachmentService.completeReservedUpload({ attachment: reserved })
      sendCompleteReservedUploadResult(res, result)
    },

    /**
     * Uploader-reported terminal failure of a reserved upload (retries
     * exhausted). Flips the tracking row to `failed` so every viewer's chip
     * stops saying "Uploading…". Idempotent.
     */
    async reportUploadFailure(req: Request, res: Response) {
      const parsed = reportUploadFailureSchema.safeParse(req.body ?? {})
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid request body" })
      }
      const result = await attachmentService.reportUploadFailure({
        workspaceId: req.workspaceId!,
        attachmentId: req.params.attachmentId,
        userId: req.user!.id,
        errorMessage: parsed.data.errorMessage,
      })
      if (result === "not_found") return res.status(404).json({ error: "Attachment upload reservation not found" })
      if (result === "forbidden") {
        return res.status(403).json({ error: "Attachment upload reservation belongs to another user" })
      }
      res.status(204).send()
    },
    /**
     * Upload a file to the workspace.
     * Files are uploaded to workspace-level (no stream) and attached to a stream when linked to a message.
     * Workspace membership is checked by middleware.
     */
    async upload(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }

      const attachmentId = req.attachmentId!

      // E2E upload: the body bytes are client-side ciphertext. buildUploadParams
      // forces placeholder metadata — the real filename/mime ride encrypted in
      // the message's attachmentRefs, never on this row.
      const uploadResult = await attachmentService.createForUpload(
        buildUploadParams(
          {
            id: attachmentId,
            workspaceId,
            uploadedBy: userId,
            filename: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storagePath: file.key,
          },
          parseE2eUploadFlag(req.body)
        )
      )

      if (uploadResult.status === "cleanup_failed") {
        return res.status(500).json({
          error: "Attachment quarantined and cleanup failed",
          attachmentId: uploadResult.attachmentId,
        })
      }

      if (uploadResult.status === "blocked") {
        return res.status(400).json({ error: uploadResult.reason })
      }

      res.status(201).json({ attachment: uploadResult.attachment })
    },

    /**
     * Get a presigned download URL for an attachment.
     * For attached files, checks stream membership.
     * For pending files (not yet attached), workspace usership is sufficient.
     */
    async getDownloadUrl(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return

      const parsed = z
        .object({
          download: z.enum(["true", "false"]).optional(),
          variant: z.enum(["raw", "processed", "thumbnail"]).optional(),
        })
        .safeParse(req.query)
      if (!parsed.success) return res.status(400).json({ error: "Invalid query parameters" })
      const { download, variant } = parsed.data

      // A generated variant resolved to its own object → presign it. Raw
      // requests and not-ready fall-throughs presign the original below.
      const resolved = await resolveAttachmentVariant(pool, workspaceId, attachment, variant)
      if (resolved.ready && resolved.storagePath !== attachment.storagePath) {
        const responseContentDisposition = download === "true" ? buildContentDisposition(resolved.filename) : undefined
        const url = await storage.getSignedDownloadUrl(resolved.storagePath, { responseContentDisposition })
        return res.json({ url, expiresIn: 900 })
      }

      const url = await attachmentService.getDownloadUrl(attachment, { download: download === "true" })
      res.json({ url, expiresIn: 900 })
    },

    /**
     * Serve attachment bytes through the backend at a deterministic URL per
     * (attachment, variant), so the browser HTTP cache works across sessions —
     * unlike presigned URLs from `getDownloadUrl`, whose fresh signature
     * defeats cache keying and forces a re-download every cold open.
     *
     * Same ACL chain as `getDownloadUrl`: workspace scoping, sharing-safety
     * gate, direct stream access with the share-grant/inline-reference
     * fallback.
     *
     * The stored object for a given (attachment, variant) never changes after
     * processing completes, so ready variants are served `immutable`. The
     * not-ready fall-through (thumbnail/processed not generated yet) serves
     * the raw original with `no-store` — caching fallback bytes under the
     * variant URL would pin them and the real variant would never appear.
     */
    async getContent(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return

      const parsed = z
        .object({
          variant: z.enum(["raw", "processed", "thumbnail"]).optional(),
        })
        .safeParse(req.query)
      if (!parsed.success) return res.status(400).json({ error: "Invalid query parameters" })
      const { variant } = parsed.data

      const resolved = await resolveAttachmentVariant(pool, workspaceId, attachment, variant)

      await sendStoredObject(req, res, resolved)
    },

    /** Returns the video's storyboard state, queueing its generation on the first ask. */
    async ensureStoryboard(req: Request, res: Response) {
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return
      res.json(await videoStoryboardService.ensure(attachment))
    },

    /** The storyboard sprite; never falls back to the upload's own bytes. */
    async getStoryboardSprite(req: Request, res: Response) {
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return
      const storagePath = await videoStoryboardService.findSpritePath(attachment.workspaceId, attachment.id)
      if (!storagePath) return res.status(404).json({ error: "Storyboard not found" })
      await sendStoredObject(req, res, { storagePath, contentType: STORYBOARD_MIME_TYPE, ready: true })
    },

    /**
     * Delete an unattached file.
     * Only the user who uploaded the file can delete it.
     * Attached files cannot be deleted.
     */
    async delete(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { attachmentId } = req.params

      const attachment = await attachmentService.getById(workspaceId, attachmentId)
      if (!attachment) {
        return res.status(404).json({ error: "Attachment not found" })
      }

      if (attachment.uploadedBy && attachment.uploadedBy !== userId) {
        return res.status(403).json({ error: "Cannot delete files uploaded by other users" })
      }

      // A file a message or a doc holds belongs to that stream's readers, not to its uploader.
      const { deleted } = await attachmentService.deleteIfUnbound(workspaceId, attachmentId)
      if (!deleted) {
        return res.status(403).json({ error: "Cannot delete attached files" })
      }
      res.status(204).send()
    },

    /**
     * Return the full extracted text for an attachment so the explorer
     * preview pane can show the complete content (and copy it). Reuses the
     * same access fast-path as `getDownloadUrl` — direct stream access first,
     * then share-grant + inline-reference fallback.
     */
    async getExtraction(req: Request, res: Response) {
      const workspaceId = req.workspaceId!
      const attachment = await loadReadableAttachment(req, res, { sharingGate: false })
      if (!attachment) return

      const extraction = await AttachmentExtractionRepository.findByAttachmentId(pool, workspaceId, attachment.id)
      if (!extraction) {
        return res.status(404).json({ error: "Extraction not found" })
      }

      res.json({
        contentType: extraction.contentType,
        summary: extraction.summary,
        fullText: extraction.fullText,
      })
    },

    /**
     * Search attachments for the explorer modal.
     *
     * One round trip combining readable-stream gating (callers can never see
     * files in streams they can't read), thread-descendant expansion when
     * `streamIds` is supplied, FTS / exact substring search across filename
     * and extracted text, and keyset cursor pagination.
     *
     * Returns rows in `created_at DESC, id DESC` order with `nextCursor`
     * set when more pages are available.
     */
    async search(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const parsed = SEARCH_BODY_SCHEMA.safeParse(req.body)
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid request body", details: parsed.error.format() })
      }
      const body = parsed.data

      const cursor = decodeCursor(body.cursor)
      if (body.cursor && !cursor) {
        return res.status(400).json({ error: "Invalid cursor" })
      }

      const limit = body.limit ?? DEFAULT_SEARCH_LIMIT

      const rows = await AttachmentRepository.search(pool, {
        workspaceId,
        userId,
        streamIds: body.streamIds,
        categories: body.categories,
        uploadedBy: body.uploadedBy,
        before: body.before ? new Date(body.before) : undefined,
        after: body.after ? new Date(body.after) : undefined,
        queryText: body.queryText,
        exact: body.exact ?? false,
        nameSubstring: body.nameSubstring,
        cursor,
        limit,
      })

      const hasMore = rows.length > limit
      const items = hasMore ? rows.slice(0, limit) : rows
      const last = items[items.length - 1]
      const nextCursor = hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null

      setAuditSubjects(
        res,
        items.map((i) => ({ type: "attachment", id: i.id }))
      )

      res.json({
        items: items.map(serializeSearchRow),
        nextCursor,
      })
    },
  }
}

interface ResolvedAttachmentVariant {
  storagePath: string
  contentType: string
  /**
   * Filename for content-disposition downloads, with its extension matching
   * the served bytes (.webp/.jpg thumbnails, .mp4 processed video) rather
   * than the original upload's.
   */
  filename: string
  /**
   * False when a generated variant was requested but isn't available yet —
   * callers serve the raw original instead and must NOT let it be cached
   * under the variant URL.
   */
  ready: boolean
}

/** A typeless audio upload is served as the audio type its extension names. */
function originalContentType(attachment: Attachment): string {
  return audioMimeType(attachment.mimeType, attachment.filename) ?? attachment.mimeType
}

/**
 * Resolve which stored object a (attachment, variant) pair maps to — the one
 * rule shared by `getDownloadUrl` (presign) and `getContent` (streaming).
 *
 * Image thumbnails are sharp-generated WebP, produced asynchronously by the
 * IMAGE_THUMBNAIL worker; video processed/thumbnail variants come from the
 * MediaConvert transcode job. Either may not exist yet, in which case the
 * raw original is the fall-through with `ready: false`.
 */
export async function resolveAttachmentVariant(
  pool: Pool,
  workspaceId: string,
  attachment: Attachment,
  variant: "raw" | "processed" | "thumbnail" | undefined
): Promise<ResolvedAttachmentVariant> {
  if (variant === "processed" && isAudioAttachment(attachment.mimeType, attachment.filename)) {
    if (attachment.normalizedAudioStoragePath) {
      return {
        storagePath: attachment.normalizedAudioStoragePath,
        contentType: AUDIO_NORMALIZED_MIME_TYPE,
        filename: attachment.filename.replace(/\.[^.]+$/, `.${AUDIO_NORMALIZED_EXTENSION}`),
        ready: true,
      }
    }
    if (attachment.processingStatus === ProcessingStatuses.COMPLETED) {
      return {
        storagePath: attachment.storagePath,
        contentType: originalContentType(attachment),
        filename: attachment.filename,
        ready: true,
      }
    }
  } else if (variant === "thumbnail" && isImageAttachment(attachment.mimeType, attachment.filename)) {
    if (attachment.thumbnailStoragePath) {
      return {
        storagePath: attachment.thumbnailStoragePath,
        contentType: "image/webp",
        filename: attachment.filename.replace(/\.[^.]+$/, ".webp"),
        ready: true,
      }
    }
  } else if (variant === "processed" || variant === "thumbnail") {
    const job = await VideoTranscodeJobRepository.findByAttachmentId(pool, workspaceId, attachment.id)
    const path = variant === "processed" ? job?.processedStoragePath : job?.thumbnailStoragePath
    if (job?.status === "completed" && path) {
      return {
        storagePath: path,
        contentType: variant === "processed" ? "video/mp4" : "image/jpeg",
        filename: attachment.filename.replace(/\.[^.]+$/, variant === "processed" ? ".mp4" : ".jpg"),
        ready: true,
      }
    }
  } else {
    // Raw (or no variant) requested — the original is always available.
    return {
      storagePath: attachment.storagePath,
      contentType: originalContentType(attachment),
      filename: attachment.filename,
      ready: true,
    }
  }

  // Requested variant not generated yet — raw fall-through.
  return {
    storagePath: attachment.storagePath,
    contentType: originalContentType(attachment),
    filename: attachment.filename,
    ready: false,
  }
}

const DEFAULT_SEARCH_LIMIT = 30
const MAX_SEARCH_LIMIT = 100

const SEARCH_BODY_SCHEMA = z
  .object({
    streamIds: z.array(z.string()).max(100).optional(),
    categories: z
      .array(z.enum(ATTACHMENT_CATEGORIES as readonly [AttachmentCategory, ...AttachmentCategory[]]))
      .max(20)
      .optional(),
    uploadedBy: z.string().optional(),
    before: z.string().datetime().optional(),
    after: z.string().datetime().optional(),
    queryText: z.string().max(500).optional(),
    exact: z.boolean().optional(),
    nameSubstring: z.string().max(200).optional(),
    cursor: z.string().optional(),
    limit: z.number().int().positive().max(MAX_SEARCH_LIMIT).optional(),
  })
  .strict()

function encodeCursor(cursor: AttachmentSearchCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAt.toISOString(), i: cursor.id }), "utf8").toString("base64url")
}

function decodeCursor(raw: string | undefined): AttachmentSearchCursor | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
    if (typeof parsed?.c !== "string" || typeof parsed?.i !== "string") return undefined
    const createdAt = new Date(parsed.c)
    if (Number.isNaN(createdAt.getTime())) return undefined
    return { createdAt, id: parsed.i }
  } catch {
    return undefined
  }
}

function serializeSearchRow(row: AttachmentSearchRow) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    streamId: row.streamId,
    messageId: row.messageId,
    uploadedBy: row.uploadedBy,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    storageProvider: row.storageProvider,
    storagePath: row.storagePath,
    processingStatus: row.processingStatus,
    safetyStatus: row.safetyStatus,
    createdAt: row.createdAt.toISOString(),
    extraction: row.extraction
      ? {
          contentType: row.extraction.contentType,
          summary: row.extraction.summary,
        }
      : null,
    streamSlug: row.streamSlug,
    streamName: row.streamName,
    streamType: row.streamType,
    uploaderSlug: row.uploaderSlug,
    uploaderName: row.uploaderName,
    referenceCount: row.referenceCount,
    docBlockId: row.docBlockId,
  }
}
