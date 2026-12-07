import sharp, { type Region, type Sharp, type SharpOptions } from "sharp"
import { HttpError } from "../../lib/errors"
import { findContentBox, MAX_DECODED_PIXELS, TRANSPARENT_ALPHA } from "../../lib/image/content-box"
import { AVATAR_SIZES } from "./avatar-service"

const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp", "gif", "svg"])
const SVG_DEFAULT_DENSITY = 72
const SVG_MAX_DENSITY = 100_000
const SVG_MIN_LONG_SIDE = 1024
/** Four times the largest tile: enough detail to fit from, small enough to hold as raw RGBA. */
const WORKING_SIZE = 1024
/** Below this a rounded-corner app icon (~0.9) still counts as filled, while a logo with air around its shape does not. */
const FILLED_COVERAGE = 0.85
/** Leaves a quarter of the tile as backing so a mark never touches the tile's rounded corners. */
const MARK_SCALE = 0.75
/** Midpoint of 0–255 luminance: art darker than this reads best on the light backing. */
const DARK_ART_LUMINANCE = 128
const LIGHT_BACKING = { r: 255, g: 255, b: 255 }
const DARK_BACKING = { r: 0x18, g: 0x18, b: 0x1b }
const WEBP_QUALITY = 90

/** Bakes any accepted image into opaque square WebP tiles keyed by size; a logo is never cropped. */
export async function processWorkspaceIcon(buffer: Buffer): Promise<Map<number, Buffer>> {
  const { options, pixels } = await readInput(buffer).catch(refuseUnreadable)
  if (pixels > MAX_DECODED_PIXELS) {
    throw new HttpError("Image has too many pixels to process", { status: 400, code: "WORKSPACE_ICON_TOO_LARGE" })
  }
  const { data, info } = await sharp(buffer, options)
    .resize(WORKING_SIZE, WORKING_SIZE, { fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
    .catch(refuseUnreadable)
  const { width, height } = info
  const raw = { raw: { width, height, channels: 4 as const } }

  if (!data.some((value, i) => i % 4 === 3 && value > TRANSPARENT_ALPHA)) refuseUnreadable()
  const box = (await findContentBox(data, { width, height, count: 1, hasAlpha: true }, raw)) ?? {
    left: 0,
    top: 0,
    width,
    height,
  }
  const art = measure(data, width, box)
  const content = sharp(data, raw).extract(box)

  const backing = art.luminance < DARK_ART_LUMINANCE ? LIGHT_BACKING : DARK_BACKING
  const tiles = await Promise.all(
    AVATAR_SIZES.map(async (size) => {
      let tile: Sharp
      if (art.coverage >= FILLED_COVERAGE) {
        tile = content
          .clone()
          .resize(size, size, { fit: "contain", background: art.edge })
          .flatten({ background: art.edge })
      } else {
        const inner = Math.round(size * MARK_SCALE)
        const mark = await content.clone().resize(inner, inner, { fit: "inside" }).png().toBuffer()
        tile = sharp({ create: { width: size, height: size, channels: 3, background: backing } }).composite([
          { input: mark },
        ])
      }
      return [size, await tile.webp({ quality: WEBP_QUALITY }).toBuffer()] as const
    })
  )
  return new Map(tiles)
}

async function readInput(buffer: Buffer): Promise<{ options: SharpOptions; pixels: number }> {
  // Header only, so the limit is lifted here to tell "too large" apart from "unreadable".
  const meta = await sharp(buffer, { limitInputPixels: false }).metadata()
  if (!ACCEPTED_FORMATS.has(meta.format)) throw new Error(`Unaccepted format ${meta.format}`)
  const options: SharpOptions = { autoOrient: true, limitInputPixels: MAX_DECODED_PIXELS }
  if (meta.format !== "svg") {
    return { options, pixels: meta.autoOrient.width * meta.autoOrient.height }
  }
  const area = meta.width * meta.height
  const sharpest = SVG_DEFAULT_DENSITY * Math.sqrt(MAX_DECODED_PIXELS / area)
  const wanted = Math.max(
    SVG_DEFAULT_DENSITY,
    (SVG_DEFAULT_DENSITY * SVG_MIN_LONG_SIDE) / Math.max(meta.width, meta.height)
  )
  const density = Math.min(SVG_MAX_DENSITY, wanted, Math.max(SVG_DEFAULT_DENSITY, sharpest))
  return { options: { ...options, density }, pixels: area * (density / SVG_DEFAULT_DENSITY) ** 2 }
}

/** Alpha-weighted coverage and mean luminance of the content, and the mean colour along its edge. */
function measure(data: Buffer, width: number, box: Region) {
  let alpha = 0
  let luminance = 0
  const edge = { r: 0, g: 0, b: 0, alpha: 0 }
  for (let y = box.top; y < box.top + box.height; y++) {
    for (let x = box.left; x < box.left + box.width; x++) {
      const i = (y * width + x) * 4
      const a = data[i + 3]
      alpha += a
      luminance += a * (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2])
      const onEdge = y === box.top || y === box.top + box.height - 1 || x === box.left || x === box.left + box.width - 1
      if (!onEdge) continue
      edge.r += a * data[i]
      edge.g += a * data[i + 1]
      edge.b += a * data[i + 2]
      edge.alpha += a
    }
  }
  return {
    coverage: alpha / 255 / (box.width * box.height),
    luminance: luminance / alpha,
    edge: {
      r: Math.round(edge.r / edge.alpha),
      g: Math.round(edge.g / edge.alpha),
      b: Math.round(edge.b / edge.alpha),
    },
  }
}

function refuseUnreadable(): never {
  throw new HttpError("Image could not be decoded", { status: 400, code: "WORKSPACE_ICON_INVALID" })
}
