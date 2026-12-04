import sharp from "sharp"
import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_SIZE } from "@threahq/types"
import { HttpError } from "../../lib/errors"

const WEBP_QUALITY = 85

function invalidImage(): HttpError {
  return new HttpError("Image could not be decoded", { status: 400, code: "EMOJI_IMAGE_INVALID" })
}

/** Fits the image upright inside the emoji square as WebP, keeping animation. */
export async function processCustomEmojiImage(buffer: Buffer): Promise<Buffer> {
  try {
    const image = sharp(buffer, { animated: true })
    // The upload's declared type is the client's claim; sharp also decodes SVG, TIFF and more.
    const { format } = await image.metadata()
    if (!CUSTOM_EMOJI_ACCEPTED_MIME_TYPES.some((type) => type === `image/${format}`)) throw invalidImage()
    return await image
      .rotate()
      .resize(CUSTOM_EMOJI_SIZE, CUSTOM_EMOJI_SIZE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer()
  } catch {
    throw invalidImage()
  }
}
