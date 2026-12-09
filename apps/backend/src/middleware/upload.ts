import multer, { MulterError } from "multer"
import multerS3 from "multer-s3"
import type { S3Client } from "@aws-sdk/client-s3"
import { HttpError } from "@threahq/backend-common"
import {
  ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
  CUSTOM_EMOJI_ACCEPTED_MIME_TYPES,
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  WORKSPACE_ICON_ACCEPTED_MIME_TYPES,
  WORKSPACE_ICON_MAX_FILE_BYTES,
} from "@threahq/types"
import type { Request, RequestHandler } from "express"
import { attachmentId } from "../lib/id"

declare global {
  namespace Express {
    namespace Multer {
      interface File {
        bucket?: string
        key?: string
        location?: string
        etag?: string
      }
    }
  }
}

declare module "express" {
  interface Request {
    attachmentId?: string
  }
}

export interface UploadMiddlewareConfig {
  s3Client: S3Client
  bucket: string
}

type MulterS3Client = NonNullable<Parameters<typeof multerS3>[0]>["s3"]

function asClientError(handler: RequestHandler): RequestHandler {
  return (req, res, next) =>
    handler(req, res, (err?: unknown) => {
      if (err instanceof MulterError) {
        next(new HttpError(err.message, { status: 400, code: err.code }))
        return
      }
      next(err)
    })
}

export function createUploadMiddleware({ s3Client, bucket }: UploadMiddlewareConfig): RequestHandler {
  const storage = multerS3({
    s3: s3Client as unknown as MulterS3Client,
    bucket,
    contentType: multerS3.AUTO_CONTENT_TYPE,
    key: (req: Request, file: Express.Multer.File, cb) => {
      const { workspaceId } = req.params
      if (req.params.attachmentId) {
        const reserved = req.reservedAttachment
        if (!reserved) {
          return cb(new Error("Reserved upload reached S3 middleware without validation"))
        }
        req.attachmentId = reserved.id
        return cb(null, reserved.storagePath)
      }
      const id = attachmentId()
      req.attachmentId = id
      const key = `${workspaceId}/${id}/${file.originalname}`
      cb(null, key)
    },
  })

  const upload = multer({
    storage,
    limits: {
      fileSize: ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
      files: 1,
    },
  })

  return asClientError(upload.single("file"))
}

function createImageUploadMiddleware(params: {
  field: string
  maxBytes: number
  mimeTypes: readonly string[]
}): RequestHandler {
  const accepted = new Set(params.mimeTypes)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: params.maxBytes,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      if (accepted.has(file.mimetype)) {
        cb(null, true)
      } else {
        cb(
          new HttpError(`Invalid file type: ${file.mimetype}. Allowed: ${params.mimeTypes.join(", ")}`, {
            status: 400,
            code: "INVALID_FILE_TYPE",
          })
        )
      }
    },
  })

  return asClientError(upload.single(params.field))
}

export function createAvatarUploadMiddleware(): RequestHandler {
  return createImageUploadMiddleware({
    field: "avatar",
    maxBytes: 50 * 1024 * 1024,
    mimeTypes: ["image/jpeg", "image/png", "image/webp"],
  })
}

export function createEmojiUploadMiddleware(): RequestHandler {
  return createImageUploadMiddleware({
    field: "image",
    maxBytes: CUSTOM_EMOJI_MAX_FILE_BYTES,
    mimeTypes: CUSTOM_EMOJI_ACCEPTED_MIME_TYPES,
  })
}

export function createWorkspaceIconUploadMiddleware(): RequestHandler {
  return createImageUploadMiddleware({
    field: "icon",
    maxBytes: WORKSPACE_ICON_MAX_FILE_BYTES,
    mimeTypes: WORKSPACE_ICON_ACCEPTED_MIME_TYPES,
  })
}
