import sharp from "sharp"
import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_SIZE } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { findContentBox, MAX_DECODED_PIXELS, type Frames } from "../../lib/image/content-box"

/** Tried in order until the emoji fits `MAX_STORED_BYTES`. */
const WEBP_QUALITIES = [85, 65, 45]
/** An emoji is fetched wherever it shows, and its weight follows its frame count, not its source size. */
const MAX_STORED_BYTES = 512 * 1024
const INPUT = { animated: true, autoOrient: true, limitInputPixels: MAX_DECODED_PIXELS }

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
  const box = await findContentBox(buffer, frames, INPUT)
  const fitted = sharp(buffer, INPUT)
  if (box) fitted.extract(box)
  fitted.resize(CUSTOM_EMOJI_SIZE, CUSTOM_EMOJI_SIZE, { fit: "inside", withoutEnlargement: true })
  for (const quality of WEBP_QUALITIES) {
    const emoji = await fitted.clone().webp({ quality }).toBuffer()
    if (emoji.length <= MAX_STORED_BYTES) return emoji
  }
  return null
}
