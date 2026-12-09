import type { Pool } from "pg"
import sharp, { type Metadata } from "sharp"
import { withTransaction } from "../../../db"
import { logger } from "../../../lib/logger"
import type { StorageProvider } from "../../../lib/storage/s3-client"
import { OutboxRepository } from "../../../lib/outbox"
import { AttachmentRepository } from "../repository"
import {
  IMAGE_THUMBNAIL_MAX_DIMENSION,
  IMAGE_THUMBNAIL_WEBP_QUALITY,
  planGifThumbnailFrames,
  shouldGenerateThumbnail,
} from "./config"
import type { ImageThumbnailServiceLike } from "./types"

export interface ImageThumbnailServiceDeps {
  pool: Pool
  storage: StorageProvider
}

export class ImageThumbnailService implements ImageThumbnailServiceLike {
  private readonly pool: Pool
  private readonly storage: StorageProvider

  constructor(deps: ImageThumbnailServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
  }

  async generateThumbnail(workspaceId: string, attachmentId: string): Promise<void> {
    const log = logger.child({ attachmentId })

    const attachment = await AttachmentRepository.findById(this.pool, workspaceId, attachmentId)
    if (!attachment) {
      log.warn("Attachment not found, skipping thumbnail generation")
      return
    }
    if (attachment.thumbnailStoragePath) {
      log.debug("Thumbnail already generated, skipping")
      return
    }
    if (!shouldGenerateThumbnail(attachment.mimeType, attachment.filename)) {
      log.debug({ mimeType: attachment.mimeType }, "Attachment is not a resizable image, skipping thumbnail")
      return
    }

    const original = await this.storage.getObject(attachment.storagePath)

    let thumbnail: Buffer
    let width: number
    let height: number
    try {
      const metadata = await sharp(original).metadata()
      const swapped = (metadata.orientation ?? 1) >= 5
      const w = swapped ? metadata.height : metadata.width
      const h = swapped ? metadata.width : metadata.height
      if (!w || !h) {
        log.warn("Could not read image dimensions, skipping thumbnail")
        return
      }
      width = w
      height = h

      thumbnail = await this.renderThumbnail(original, metadata)
    } catch (error) {
      log.warn({ error }, "Failed to decode/resize image, skipping thumbnail")
      return
    }

    const thumbnailPath = `${attachment.workspaceId}/${attachmentId}/thumbnail.webp`
    await this.storage.putObject(thumbnailPath, thumbnail, "image/webp")

    let committed = false
    await withTransaction(this.pool, async (client) => {
      committed = await AttachmentRepository.updateImageVariant(client, workspaceId, attachmentId, {
        thumbnailStoragePath: thumbnailPath,
        width,
        height,
      })
      if (!committed) {
        log.warn("Attachment removed before thumbnail commit, skipping outbox emit")
        return
      }

      const att = await AttachmentRepository.findById(client, workspaceId, attachmentId)
      await OutboxRepository.insert(client, "attachment:thumbnailed", {
        workspaceId: attachment.workspaceId,
        ...(att?.streamId && { streamId: att.streamId }),
        ...(att?.messageId && { messageId: att.messageId }),
        attachmentId,
        width,
        height,
      })
    })

    if (!committed) return
    log.info({ width, height, bytes: thumbnail.length }, "Image thumbnail generated")
  }

  private async renderThumbnail(original: Buffer, metadata: Metadata): Promise<Buffer> {
    const isAnimatedGif = metadata.format === "gif" && (metadata.pages ?? 1) > 1
    if (isAnimatedGif) {
      return this.renderAnimatedGifThumbnail(original, metadata)
    }

    return sharp(original)
      .rotate()
      .resize(IMAGE_THUMBNAIL_MAX_DIMENSION, IMAGE_THUMBNAIL_MAX_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: IMAGE_THUMBNAIL_WEBP_QUALITY })
      .toBuffer()
  }

  private async renderAnimatedGifThumbnail(original: Buffer, metadata: Metadata): Promise<Buffer> {
    const pages = metadata.pages ?? 1
    const loop = metadata.loop ?? 0
    const plan = planGifThumbnailFrames(metadata.delay ?? [], pages)

    const resized = await sharp(original, { animated: true })
      .resize(IMAGE_THUMBNAIL_MAX_DIMENSION, IMAGE_THUMBNAIL_MAX_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: IMAGE_THUMBNAIL_WEBP_QUALITY, loop })
      .toBuffer()

    if (!plan.dropped) return resized

    if (plan.keep.length < 2) {
      return sharp(resized, { page: plan.keep[0] ?? 0, pages: 1 })
        .webp({ quality: IMAGE_THUMBNAIL_WEBP_QUALITY })
        .toBuffer()
    }

    const frames: Buffer[] = []
    for (const index of plan.keep) {
      frames.push(await sharp(resized, { page: index, pages: 1 }).png().toBuffer())
    }
    return sharp(frames, { join: { animated: true } })
      .webp({ quality: IMAGE_THUMBNAIL_WEBP_QUALITY, delay: plan.delays, loop })
      .toBuffer()
  }
}
