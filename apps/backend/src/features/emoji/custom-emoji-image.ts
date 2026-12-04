import sharp, { type Region } from "sharp"
import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_SIZE } from "@threahq/types"
import { HttpError } from "../../lib/errors"

/** Tried in order until the emoji fits `MAX_STORED_BYTES`. */
const WEBP_QUALITIES = [85, 65, 45]
/** An emoji is fetched wherever it shows, and its weight follows its frame count, not its source size. */
const MAX_STORED_BYTES = 512 * 1024
/** Pixels across every frame. Decoding is what costs memory, so this bounds an upload where its byte size can't. */
const MAX_DECODED_PIXELS = 0x3fff * 0x3fff
/** Bytes the margin scan holds at once, one per pixel; a larger source is scanned scaled down. */
const MAX_SCAN_PIXELS = 8_000_000
const TRANSPARENT_ALPHA = 4

const INPUT = { animated: true, autoOrient: true, limitInputPixels: MAX_DECODED_PIXELS }

interface Frames {
  width: number
  height: number
  count: number
  hasAlpha: boolean
}

async function readFrames(buffer: Buffer): Promise<Frames> {
  // Header only, so the limit is lifted here to tell "too large" apart from "unreadable".
  const meta = await sharp(buffer, { ...INPUT, limitInputPixels: false }).metadata()
  if (!CUSTOM_EMOJI_ACCEPTED_MIME_TYPES.some((type) => type === `image/${meta.format}`)) {
    // The upload's declared type is the client's claim; sharp also decodes SVG, TIFF and more.
    throw new Error(`Unaccepted format ${meta.format}`)
  }
  const count = meta.pages ?? 1
  const size = count > 1 ? { width: meta.width, height: meta.pageHeight ?? meta.height } : meta.autoOrient
  return { ...size, count, hasAlpha: meta.hasAlpha }
}

/**
 * The smallest box holding every visible pixel, across every frame so an animation never loses a
 * frame's content. Only transparency counts as margin: a solid colour around the picture can be
 * the picture, as the bands of a flag are. Null when there is nothing to trim.
 */
async function findContentBox(buffer: Buffer, frames: Frames): Promise<Region | null> {
  if (!frames.hasAlpha) return null
  const scale = Math.min(1, Math.sqrt(MAX_SCAN_PIXELS / (frames.width * frames.height * frames.count)))
  const width = Math.max(1, Math.round(frames.width * scale))
  const height = Math.max(1, Math.round(frames.height * scale))
  const alpha = await sharp(buffer, INPUT)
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

/** Trims the transparent margin and fits the picture upright inside the emoji square as WebP, keeping animation. */
export async function processCustomEmojiImage(buffer: Buffer): Promise<Buffer> {
  const frames = await readFrames(buffer).catch(refuseUnreadable)
  if (frames.width * frames.height * frames.count > MAX_DECODED_PIXELS) {
    throw new HttpError("Image has too many pixels to process", { status: 400, code: "EMOJI_IMAGE_TOO_LARGE" })
  }
  const emoji = await encodeWithinBudget(buffer, frames).catch(refuseUnreadable)
  if (!emoji) {
    throw new HttpError("Animation is too long to store as an emoji", {
      status: 400,
      code: "EMOJI_ANIMATION_TOO_LONG",
    })
  }
  return emoji
}

function refuseUnreadable(): never {
  throw new HttpError("Image could not be decoded", { status: 400, code: "EMOJI_IMAGE_INVALID" })
}

/** Null when even the lowest quality is over budget, which only a long animation can be. */
async function encodeWithinBudget(buffer: Buffer, frames: Frames): Promise<Buffer | null> {
  const box = await findContentBox(buffer, frames)
  const fitted = sharp(buffer, INPUT)
  if (box) fitted.extract(box)
  fitted.resize(CUSTOM_EMOJI_SIZE, CUSTOM_EMOJI_SIZE, { fit: "inside", withoutEnlargement: true })
  for (const quality of WEBP_QUALITIES) {
    const emoji = await fitted.clone().webp({ quality }).toBuffer()
    if (emoji.length <= MAX_STORED_BYTES) return emoji
  }
  return null
}
