import { isImageAttachment } from "../image-caption"

export const IMAGE_THUMBNAIL_MAX_DIMENSION = 640

export const IMAGE_THUMBNAIL_WEBP_QUALITY = 72

export const IMAGE_THUMBNAIL_GIF_MAX_FPS = 15

const GIF_DEFAULT_FRAME_DELAY_MS = 100
const GIF_MIN_SANE_FRAME_DELAY_MS = 20

export interface GifFramePlan {
  keep: number[]
  delays: number[]
  dropped: boolean
}

export function planGifThumbnailFrames(rawDelays: readonly number[], pages: number): GifFramePlan {
  const minInterval = Math.round(1000 / IMAGE_THUMBNAIL_GIF_MAX_FPS)

  const delays: number[] = []
  for (let i = 0; i < pages; i++) {
    const d = rawDelays[i]
    delays.push(d && d >= GIF_MIN_SANE_FRAME_DELAY_MS ? d : GIF_DEFAULT_FRAME_DELAY_MS)
  }

  const keep: number[] = []
  const outDelays: number[] = []
  let acc = 0
  let runStart = 0
  let dropped = false
  for (let i = 0; i < pages; i++) {
    acc += delays[i]
    if (acc >= minInterval) {
      keep.push(runStart)
      outDelays.push(acc)
      if (i > runStart) dropped = true
      acc = 0
      runStart = i + 1
    }
  }
  if (runStart < pages) {
    if (keep.length > 0) {
      outDelays[outDelays.length - 1] += acc
      dropped = true
    } else {
      keep.push(runStart)
      outDelays.push(acc)
    }
  }

  return { keep, delays: outDelays, dropped }
}

export function shouldGenerateThumbnail(mimeType: string, filename: string): boolean {
  if (mimeType === "image/svg+xml") return false
  return isImageAttachment(mimeType, filename)
}
