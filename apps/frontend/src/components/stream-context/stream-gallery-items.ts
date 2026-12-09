import { attachmentContentUrl } from "@/api"
import type { GalleryItem } from "@/components/image-gallery"
import { giphyGalleryId } from "@/components/gallery/giphy-gallery-id"
import type { GalleryUrlKind } from "@/components/gallery/use-gallery-attachment-urls"
import { documentViewer, isWithinProcessingCeiling } from "@/lib/attachment-kind"
import type { ContextItem, MediaContextItem } from "@/lib/stream-context/types"

export function buildStreamGalleryItems(workspaceId: string, items: readonly ContextItem[]): GalleryItem[] {
  const out: GalleryItem[] = []

  for (const item of items) {
    if (item.category === "media") {
      if (item.mediaKind === "video") {
        if (!item.attachmentId) continue
        out.push({
          type: "video",
          url: "",
          thumbnailUrl: attachmentContentUrl(workspaceId, item.attachmentId, { variant: "thumbnail" }),
          filename: item.filename,
          attachmentId: item.attachmentId,
        })
      } else if (item.giphyUrl) {
        out.push({
          type: "image",
          url: item.giphyUrl,
          thumbnailUrl: item.giphyUrl,
          filename: item.filename,
          attachmentId: giphyGalleryId(item.giphyUrl),
        })
      } else if (item.attachmentId && isRenderableMediaItem(item)) {
        out.push({
          type: "image",
          url: attachmentContentUrl(workspaceId, item.attachmentId),
          thumbnailUrl: attachmentContentUrl(workspaceId, item.attachmentId, { variant: "thumbnail" }),
          filename: item.filename,
          attachmentId: item.attachmentId,
        })
      }
      continue
    }

    if (item.category === "file") {
      const type = documentViewer(item)
      if (!type) continue
      out.push({ type, url: "", filename: item.filename, attachmentId: item.attachmentId })
    }
  }

  return out
}

export function isRenderableMediaItem(item: MediaContextItem): boolean {
  return item.mediaKind === "video" || !item.attachmentId || isWithinProcessingCeiling(item.sizeBytes)
}

export function galleryFetchKind(item: GalleryItem): GalleryUrlKind {
  if (item.type === "video") return "video"
  if (item.type === "pdf" || item.type === "markdown" || item.type === "html" || item.type === "text") {
    return "document"
  }
  return null
}
