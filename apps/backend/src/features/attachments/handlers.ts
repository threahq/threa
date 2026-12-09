import { createHash } from "node:crypto"
import type { NextFunction, Request, Response } from "express"
import { z } from "zod"
import type { Pool } from "pg"
import { validateRequest } from "@threahq/backend-common"
import {
  buildContentDisposition,
  buildUploadParams,
  e2eUploadFlagSchema,
  type AttachmentService,
  type ClaimRefusal,
  type CompleteReservedUploadResult,
} from "./service"
import { maxReservableSizeBytes } from "./multipart"
import { exceedsExtractionCeiling } from "./extraction-config"
import { isAttachmentReadableViaShareOrReference, unboundAttachmentBlockedForCaller } from "./access"
import {
  AttachmentRepository,
  type Attachment,
  type AttachmentSearchCursor,
  type AttachmentSearchRow,
} from "./repository"
import type { AttachmentUpload } from "./upload-repository"
import { AttachmentExtractionRepository } from "./extraction-repository"
import type { StreamService } from "../streams"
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
  signUploadPartsSchema,
  type AttachmentCategory,
} from "@threahq/types"

declare module "express" {
  interface Request {
    reservedAttachment?: Attachment
  }
}

interface Dependencies {
  attachmentService: AttachmentService
  videoStoryboardService: VideoStoryboardService
  streamService: StreamService
  storage: StorageProvider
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
    return res.status(400).json({ error: result.reason, code: "attachment_blocked" })
  }
  res.status(201).json({ attachment: result.attachment })
}

function sendClaimRefusal(res: Response, refusal: ClaimRefusal) {
  switch (refusal.status) {
    case "reservation_not_found":
      return res.status(404).json({ error: "Attachment upload reservation not found" })
    case "attachment_not_found":
      return res.status(404).json({ error: "Attachment not found" })
    case "forbidden":
      return res.status(403).json({ error: "Attachment upload reservation belongs to another user" })
    case "not_multipart":
      return res.status(409).json({ error: "Attachment upload reservation is not multipart", code: "not_multipart" })
    case "already_complete":
      return res.status(409).json({ error: "Attachment upload is already complete" })
  }
}

export function createAttachmentHandlers({
  attachmentService,
  videoStoryboardService,
  streamService,
  storage,
  pool,
}: Dependencies) {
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
        res.removeHeader("Content-Length")
        res.removeHeader("Content-Range")
        res.set("Cache-Control", "private, no-store")
        res.status(500).end()
      } else {
        res.destroy(err)
      }
    })
    res.on("close", () => content.stream.destroy())
    content.stream.pipe(res)
  }

  async function claimReservedUpload(
    req: Request,
    res: Response,
    options: { multipart: boolean }
  ): Promise<{ attachment: Attachment; upload: AttachmentUpload } | null> {
    const result = await attachmentService.claimReservedUpload({
      workspaceId: req.workspaceId!,
      attachmentId: req.params.attachmentId,
      uploadedBy: req.user!.id,
      multipart: options.multipart,
    })
    if (result.status === "claimed") return { attachment: result.attachment, upload: result.upload }
    sendClaimRefusal(res, result)
    return null
  }

  return {
    async reserve(req: Request, res: Response) {
      const parsed = reserveAttachmentSchema.safeParse(req.body)
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid request body", details: parsed.error.format() })
      }
      const workspaceId = req.workspaceId!
      const id = generateAttachmentId()
      const maxSizeBytes = maxReservableSizeBytes({ e2e: parsed.data.e2e === true })
      if (parsed.data.sizeBytes > maxSizeBytes) {
        throw new HttpError(`Files over ${maxSizeBytes} bytes cannot be uploaded`, {
          status: 400,
          code: "ATTACHMENT_TOO_LARGE",
          details: { maxSizeBytes },
        })
      }
      const { attachment, multipart } = await attachmentService.reserve({
        id,
        workspaceId,
        uploadedBy: req.user!.id,
        filename: parsed.data.filename,
        mimeType: parsed.data.mimeType,
        sizeBytes: parsed.data.sizeBytes,
        e2e: parsed.data.e2e === true,
      })
      res.status(201).json({
        attachment,
        multipart,
        upload: { method: "POST", url: `/api/workspaces/${workspaceId}/attachments/${id}/content`, field: "file" },
      })
    },

    async validateReservedUpload(req: Request, res: Response, next: NextFunction) {
      const claim = await claimReservedUpload(req, res, { multipart: false })
      if (!claim) return
      req.reservedAttachment = claim.attachment
      next()
    },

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

    async completeMultipartUpload(req: Request, res: Response) {
      const result = await attachmentService.completeMultipartReservation({
        workspaceId: req.workspaceId!,
        attachmentId: req.params.attachmentId,
        uploadedBy: req.user!.id,
      })
      switch (result.status) {
        case "parts_missing":
          return res.status(409).json({
            error: "Upload is missing parts",
            code: "parts_missing",
            missingPartNumbers: result.missingPartNumbers,
          })
        case "created":
        case "blocked":
        case "size_mismatch":
        case "conflict":
          return sendCompleteReservedUploadResult(res, result)
        default:
          return sendClaimRefusal(res, result)
      }
    },

    async completeReservedContent(req: Request, res: Response) {
      const reserved = req.reservedAttachment
      if (!reserved) {
        return res.status(500).json({ error: "Reserved upload was not validated" })
      }
      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }

      const result = await attachmentService.completeReservedUpload({ attachment: reserved })
      sendCompleteReservedUploadResult(res, result)
    },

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
    async upload(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const file = req.file
      if (!file || !file.key) {
        return res.status(400).json({ error: "No file provided" })
      }

      const attachmentId = req.attachmentId!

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
          validateRequest(e2eUploadFlagSchema, req.body)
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

      const resolved = await resolveAttachmentVariant(pool, workspaceId, attachment, variant)
      if (!resolved) return res.status(404).json({ error: "Thumbnail not available" })
      if (resolved.ready && resolved.storagePath !== attachment.storagePath) {
        const responseContentDisposition = download === "true" ? buildContentDisposition(resolved.filename) : undefined
        const url = await storage.getSignedDownloadUrl(resolved.storagePath, { responseContentDisposition })
        return res.json({ url, expiresIn: 900 })
      }

      const url = await attachmentService.getDownloadUrl(attachment, { download: download === "true" })
      res.json({ url, expiresIn: 900 })
    },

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
      if (!resolved) return res.status(404).json({ error: "Thumbnail not available" })

      await sendStoredObject(req, res, resolved)
    },

    async ensureStoryboard(req: Request, res: Response) {
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return
      res.json(await videoStoryboardService.ensure(attachment))
    },

    async getStoryboardSprite(req: Request, res: Response) {
      const attachment = await loadReadableAttachment(req, res, { sharingGate: true })
      if (!attachment) return
      const storagePath = await videoStoryboardService.findSpritePath(attachment.workspaceId, attachment.id)
      if (!storagePath) return res.status(404).json({ error: "Storyboard not found" })
      await sendStoredObject(req, res, { storagePath, contentType: STORYBOARD_MIME_TYPE, ready: true })
    },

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

      const { deleted } = await attachmentService.deleteIfUnbound(workspaceId, attachmentId)
      if (!deleted) {
        return res.status(403).json({ error: "Cannot delete attached files" })
      }
      res.status(204).send()
    },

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
  filename: string
  ready: boolean
}

function originalContentType(attachment: Attachment): string {
  return audioMimeType(attachment.mimeType, attachment.filename) ?? attachment.mimeType
}

export async function resolveAttachmentVariant(
  pool: Pool,
  workspaceId: string,
  attachment: Attachment,
  variant: "raw" | "processed" | "thumbnail" | undefined
): Promise<ResolvedAttachmentVariant | null> {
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
    return {
      storagePath: attachment.storagePath,
      contentType: originalContentType(attachment),
      filename: attachment.filename,
      ready: true,
    }
  }

  if (variant === "thumbnail" && exceedsExtractionCeiling(attachment.sizeBytes)) return null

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
