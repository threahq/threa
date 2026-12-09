const PENDING_GALLERY_PREFIX = "pending:"

export function pendingGalleryId(key: string): string {
  return `${PENDING_GALLERY_PREFIX}${key}`
}

export function isPendingGalleryId(id: string): boolean {
  return id.startsWith(PENDING_GALLERY_PREFIX)
}
