import type { Readable } from "node:stream"
import sharp from "sharp"
import type { GuardedReader } from "@threahq/agent-runtime"
import { EMOJI_ART_EXTENSION, EMOJI_ART_VERSION } from "@threahq/types"
import { logger } from "../../lib/logger"
import type { StorageProvider } from "../../lib/storage/s3-client"
import artStems from "./emoji-art-stems.json"

const NOTO_SOURCE = "https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e"
// These flags are git symlinks at the pinned commit; the raw host serves a symlink as its target's file name.
const SYMLINKED_STEMS: ReadonlyMap<string, string> = new Map([
  ["1f1e7_1f1fb", "1f1f3_1f1f4"],
  ["1f1e8_1f1f5", "1f1eb_1f1f7"],
  ["1f1e9_1f1ec", "1f1ee_1f1f4"],
  ["1f1ea_1f1e6", "1f1ea_1f1f8"],
  ["1f1ed_1f1f2", "1f1e6_1f1fa"],
  ["1f1f2_1f1eb", "1f1eb_1f1f7"],
  ["1f1f8_1f1ef", "1f1f3_1f1f4"],
  ["1f1fa_1f1f2", "1f1fa_1f1f8"],
])
const ART_SIZE = 128
const SOURCE_MAX_BYTES = 1024 * 1024
const SOURCE_TIMEOUT_MS = 10_000
const FLAG_SVG_DENSITY = 300
const SVG_ONLY_FLAG = /^(1f1(e[6-9a-f]|f[0-9a-f])_1f1(e[6-9a-f]|f[0-9a-f])|1f3f4(_e00[2-7][0-9a-f])+_e007f)$/

const ALLOWED_STEMS: ReadonlySet<string> = new Set(artStems)

export type EmojiArt = { kind: "ok"; body: Readable | Buffer } | { kind: "not_found" } | { kind: "unavailable" }

export interface EmojiArtProvider {
  get(version: string, stem: string): Promise<EmojiArt>
}

function isKnownArt(version: string, stem: string): boolean {
  return version === EMOJI_ART_VERSION && ALLOWED_STEMS.has(stem)
}

function sourcePath(requestedStem: string): string {
  const stem = SYMLINKED_STEMS.get(requestedStem) ?? requestedStem
  return SVG_ONLY_FLAG.test(stem)
    ? `third_party/region-flags/waved-svg/emoji_u${stem}.svg`
    : `2D/png/128/emoji_u${stem}.png`
}

/**
 * Answers every known image with one drawn square, for a stack that must not reach GitHub. The square is
 * held in memory: one typed shortcode asks for some 300 images, and a conversion and a storage write for
 * each starves the rest of a browser-test stack.
 */
export class StubEmojiArtService implements EmojiArtProvider {
  private readonly square = sharp({
    create: { width: ART_SIZE, height: ART_SIZE, channels: 4, background: "#f5b800" },
  })
    .webp()
    .toBuffer()

  async get(version: string, stem: string): Promise<EmojiArt> {
    if (!isKnownArt(version, stem)) return { kind: "not_found" }
    return { kind: "ok", body: await this.square }
  }
}

export class EmojiArtService implements EmojiArtProvider {
  private readonly storage: StorageProvider
  private readonly guardedReader: GuardedReader
  private readonly fills = new Map<string, Promise<EmojiArt>>()

  constructor({ storage, guardedReader }: { storage: StorageProvider; guardedReader: GuardedReader }) {
    this.storage = storage
    this.guardedReader = guardedReader
  }

  async get(version: string, stem: string): Promise<EmojiArt> {
    if (!isKnownArt(version, stem)) return { kind: "not_found" }

    const key = `emoji-art/${version}/${stem}${EMOJI_ART_EXTENSION}`
    if (await this.storage.objectExists(key)) {
      return { kind: "ok", body: await this.storage.getObjectStream(key) }
    }

    // Requests that miss together share one fill: a burst for an image the bucket lacks is one source request.
    let fill = this.fills.get(key)
    if (!fill) {
      fill = this.fill(key, stem).finally(() => this.fills.delete(key))
      this.fills.set(key, fill)
    }
    return fill
  }

  private async fill(key: string, stem: string): Promise<EmojiArt> {
    const url = `${NOTO_SOURCE}/${sourcePath(stem)}`
    let read: Awaited<ReturnType<GuardedReader>>
    try {
      read = await this.guardedReader(url, {
        accept: "image/png, image/svg+xml",
        maxBytes: SOURCE_MAX_BYTES,
        timeoutMs: SOURCE_TIMEOUT_MS,
      })
    } catch (error) {
      logger.error({ err: error, url }, "Emoji art source request failed")
      return { kind: "unavailable" }
    }
    if (read.kind !== "ok") {
      if (read.kind === "failed" && read.status === 404) {
        logger.error({ url }, "Emoji art source has no image for an allowlisted stem")
        return { kind: "not_found" }
      }
      logger.error({ url, read }, "Emoji art source answered without an image")
      return { kind: "unavailable" }
    }

    let image: Buffer
    try {
      image = await sharp(read.bytes, { density: FLAG_SVG_DENSITY })
        .resize(ART_SIZE, ART_SIZE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp()
        .toBuffer()
    } catch (error) {
      logger.error({ err: error, url }, "Emoji art source answered with an image that cannot be decoded")
      return { kind: "unavailable" }
    }
    try {
      await this.storage.putObject(key, image, "image/webp")
    } catch (error) {
      logger.error({ err: error, key }, "Emoji art could not be stored; it is served and fetched again next time")
    }
    return { kind: "ok", body: image }
  }
}
