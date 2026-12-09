const GIPHY_GALLERY_PREFIX = "giphy:"

export function giphyGalleryId(giphyUrl: string): string {
  return `${GIPHY_GALLERY_PREFIX}${giphyUrl}`
}

export function isGiphyGalleryId(id: string): boolean {
  return id.startsWith(GIPHY_GALLERY_PREFIX)
}
