import type { GalleryItem } from "@/components/image-gallery"
import { pendingGalleryId } from "@/components/gallery/pending-gallery-id"
import {
  documentViewer,
  isImageAttachment,
  isRenderableImageAttachment,
  isVideoAttachment,
} from "@/lib/attachment-kind"

export type UploadGalleryType = Exclude<GalleryItem["type"], "video-embed" | "audio">

export function uploadGalleryType(a: {
  mimeType: string
  filename: string
  sizeBytes: number | null
}): UploadGalleryType | null {
  if (isImageAttachment(a)) return isRenderableImageAttachment(a) ? "image" : null
  if (isVideoAttachment(a)) return "video"
  return documentViewer(a)
}

export function buildPendingGalleryItem(
  type: UploadGalleryType,
  url: string,
  filename: string,
  key: string
): GalleryItem {
  const attachmentId = pendingGalleryId(key)
  switch (type) {
    case "image":
      return { type, url, thumbnailUrl: url, filename, attachmentId }
    case "video":
      return { type, url, thumbnailUrl: "", filename, attachmentId }
    case "pdf":
    case "markdown":
    case "html":
    case "text":
      return { type, url, filename, attachmentId }
    default: {
      const _exhaustive: never = type
      throw new Error(`Unhandled pending gallery type: ${String(_exhaustive)}`)
    }
  }
}
