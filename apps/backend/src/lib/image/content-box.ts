import sharp, { type Region, type SharpOptions } from "sharp"

/** Pixels across every frame. Decoding is what costs memory, so this bounds an upload where its byte size can't. */
export const MAX_DECODED_PIXELS = 0x3fff * 0x3fff
/** Bytes the margin scan holds at once, one per pixel; a larger source is scanned scaled down. */
const MAX_SCAN_PIXELS = 8_000_000
export const TRANSPARENT_ALPHA = 4

export interface Frames {
  width: number
  height: number
  count: number
  hasAlpha: boolean
}

/**
 * The smallest box holding every visible pixel, across every frame so an animation never loses a
 * frame's content. Only transparency counts as margin: a solid colour around the picture can be
 * the picture, as the bands of a flag are. Null when there is nothing to trim.
 */
export async function findContentBox(buffer: Buffer, frames: Frames, input: SharpOptions): Promise<Region | null> {
  if (!frames.hasAlpha) return null
  const scale = Math.min(1, Math.sqrt(MAX_SCAN_PIXELS / (frames.width * frames.height * frames.count)))
  const width = Math.max(1, Math.round(frames.width * scale))
  const height = Math.max(1, Math.round(frames.height * scale))
  const alpha = await sharp(buffer, input)
    .resize(width, height, { fit: "fill" })
    .extractChannel("alpha")
    .raw()
    .toBuffer()

  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let frame = 0; frame < frames.count; frame++) {
    for (let y = 0; y < height; y++) {
      const row = (frame * height + y) * width
      for (let x = 0; x < width; x++) {
        if (alpha[row + x] <= TRANSPARENT_ALPHA) continue
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
      }
    }
  }
  if (right < 0) return null

  // A scaled-down pixel blends several source pixels, so the box grows by one to stay outside the picture.
  const slack = scale < 1 ? 1 : 0
  const x0 = Math.floor((Math.max(0, left - slack) * frames.width) / width)
  const y0 = Math.floor((Math.max(0, top - slack) * frames.height) / height)
  const x1 = Math.ceil((Math.min(width, right + 1 + slack) * frames.width) / width)
  const y1 = Math.ceil((Math.min(height, bottom + 1 + slack) * frames.height) / height)
  if (x1 - x0 === frames.width && y1 - y0 === frames.height) return null
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 }
}
