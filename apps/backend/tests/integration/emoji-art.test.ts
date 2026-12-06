import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Server } from "node:http"
import express from "express"
import { Pool } from "pg"
import sharp from "sharp"
import type { GuardedRead, GuardedReader } from "@threahq/agent-runtime"
import { EMOJI_ART_EXTENSION, EMOJI_ART_VERSION } from "@threahq/types"
import { createTestStorage } from "./setup"
import { CustomEmojiService, EMOJI_ART_ROUTE, EmojiArtService, createEmojiHandlers } from "../../src/features/emoji"
import type { StorageProvider } from "../../src/lib/storage/s3-client"

const SMILE = "1f600"
const FLAG = "1f1f8_1f1ea"
const TONED = "1f44d_1f3fd"
const SUBDIVISION_FLAG = "1f3f4_e0067_e0062_e0073_e0063_e0074_e007f"
const SYMLINKED_FLAG = "1f1e7_1f1fb"
const artKey = (stem: string) => `emoji-art/${EMOJI_ART_VERSION}/${stem}${EMOJI_ART_EXTENSION}`

function syntheticPng(): Promise<Buffer> {
  return sharp({ create: { width: 136, height: 128, channels: 4, background: { r: 250, g: 200, b: 0, alpha: 1 } } })
    .png()
    .toBuffer()
}

const SYNTHETIC_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"><rect width="12" height="4" fill="#06c"/><rect y="4" width="12" height="4" fill="#fc0"/></svg>'
)

describe("emoji art route", () => {
  let storage: StorageProvider
  let pool: Pool
  let server: Server
  let baseUrl: string
  let requested: string[]
  let answer: (url: string) => Promise<GuardedRead>
  let bucketRefusesWrites: boolean

  const reader: GuardedReader = async (url) => {
    requested.push(url)
    return answer(url)
  }

  async function get(stem: string, version = EMOJI_ART_VERSION) {
    const response = await fetch(`${baseUrl}/api/workspaces/ws_art/emojis/art/${version}/${stem}.webp`)
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      cacheControl: response.headers.get("cache-control"),
      body: Buffer.from(await response.arrayBuffer()),
    }
  }

  async function stored(stem: string): Promise<Buffer | null> {
    return storage.getObject(artKey(stem)).catch(() => null)
  }

  beforeAll(async () => {
    storage = createTestStorage()
    pool = new Pool()
    const failingWrites: StorageProvider = {
      ...storage,
      putObject: (...args) =>
        bucketRefusesWrites ? Promise.reject(new Error("bucket down")) : storage.putObject(...args),
    }
    const handlers = createEmojiHandlers({
      customEmojiService: new CustomEmojiService({ pool, storage }),
      emojiArtService: new EmojiArtService({ storage: failingWrites, guardedReader: reader }),
    })
    const app = express()
    app.get(EMOJI_ART_ROUTE, handlers.serveArt)
    server = app.listen(0)
    await new Promise((resolve) => server.once("listening", resolve))
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("server has no port")
    baseUrl = `http://127.0.0.1:${address.port}`
  })

  beforeEach(async () => {
    requested = []
    bucketRefusesWrites = false
    await Promise.all(
      [SMILE, FLAG, TONED, SUBDIVISION_FLAG, SYMLINKED_FLAG].map((stem) => storage.delete(artKey(stem)))
    )
  })

  afterAll(async () => {
    server.close()
    await pool.end()
  })

  test("should fetch the source once and serve a 128px WebP from storage when an allowlisted stem is asked twice", async () => {
    const png = await syntheticPng()
    answer = async (url) => ({ kind: "ok", bytes: png, url })

    const first = await get(SMILE)
    const second = await get(SMILE)
    const meta = await sharp(first.body).metadata()

    expect({
      first: { status: first.status, contentType: first.contentType, cacheControl: first.cacheControl },
      image: { format: meta.format, width: meta.width, height: meta.height, hasAlpha: meta.hasAlpha },
      secondIsSameBytes: second.status === 200 && second.body.equals(first.body),
      storedIsSameBytes: (await stored(SMILE))?.equals(first.body),
      requested,
    }).toEqual({
      first: { status: 200, contentType: "image/webp", cacheControl: "public, max-age=31536000, immutable" },
      image: { format: "webp", width: 128, height: 128, hasAlpha: true },
      secondIsSameBytes: true,
      storedIsSameBytes: true,
      requested: [
        "https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/2D/png/128/emoji_u1f600.png",
      ],
    })
  })

  test("should make one source request when an image the bucket lacks is asked many times at once", async () => {
    const png = await syntheticPng()
    answer = async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { kind: "ok", bytes: png, url }
    }

    const responses = await Promise.all(Array.from({ length: 12 }, () => get(SMILE)))

    expect({
      statuses: new Set(responses.map((response) => response.status)),
      sameBytes: responses.every((response) => response.body.equals(responses[0].body)),
      sourceRequests: requested.length,
    }).toEqual({ statuses: new Set([200]), sameBytes: true, sourceRequests: 1 })
  })

  test("should serve the converted image and fetch it again next time when the bucket refuses the write", async () => {
    const png = await syntheticPng()
    answer = async (url) => ({ kind: "ok", bytes: png, url })
    bucketRefusesWrites = true

    const first = await get(SMILE)
    const second = await get(SMILE)
    const meta = await sharp(first.body).metadata()

    expect({
      statuses: [first.status, second.status],
      format: meta.format,
      stored: await stored(SMILE),
      sourceRequests: requested.length,
    }).toEqual({ statuses: [200, 200], format: "webp", stored: null, sourceRequests: 2 })
  })

  test("should convert the waved SVG when a country or subdivision flag stem is asked", async () => {
    answer = async (url) => ({ kind: "ok", bytes: SYNTHETIC_SVG, url })

    const responses = []
    for (const stem of [FLAG, SUBDIVISION_FLAG]) {
      const response = await get(stem)
      const meta = await sharp(response.body).metadata()
      responses.push({ status: response.status, format: meta.format, width: meta.width, height: meta.height })
    }

    expect({ responses, requested }).toEqual({
      responses: [
        { status: 200, format: "webp", width: 128, height: 128 },
        { status: 200, format: "webp", width: 128, height: 128 },
      ],
      requested: [
        "https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/third_party/region-flags/waved-svg/emoji_u1f1f8_1f1ea.svg",
        "https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/third_party/region-flags/waved-svg/emoji_u1f3f4_e0067_e0062_e0073_e0063_e0074_e007f.svg",
      ],
    })
  })

  test("should fetch a symlinked flag from its target path and store it under its own stem", async () => {
    answer = async (url) => ({
      kind: "ok",
      bytes: url.endsWith("emoji_u1f1f3_1f1f4.svg") ? SYNTHETIC_SVG : Buffer.from("emoji_u1f1f3_1f1f4.svg"),
      url,
    })

    const response = await get(SYMLINKED_FLAG)

    expect({
      status: response.status,
      contentType: response.contentType,
      storedIsSameBytes: (await stored(SYMLINKED_FLAG))?.equals(response.body),
      requested,
    }).toEqual({
      status: 200,
      contentType: "image/webp",
      storedIsSameBytes: true,
      requested: [
        "https://raw.githubusercontent.com/googlefonts/noto-emoji/e20cbc2bbec1926686be9f9bee7d1d2cfa1fea0e/third_party/region-flags/waved-svg/emoji_u1f1f3_1f1f4.svg",
      ],
    })
  })

  test("should answer 404 without a source request when the stem is unknown or the version is not current", async () => {
    answer = async () => {
      throw new Error("no request expected")
    }

    const unknown = await get("1f600_1f600")
    const oldVersion = await get(SMILE, "noto-0")
    const malformed = await get("..%2Fsecret")

    expect({
      statuses: [unknown.status, oldVersion.status, malformed.status],
      cacheControl: unknown.cacheControl,
      requested,
    }).toEqual({ statuses: [404, 404, 404], cacheControl: "public, max-age=300", requested: [] })
  })

  test("should answer 502 no-store and store nothing when the source fails", async () => {
    const outcomes: Array<() => Promise<GuardedRead>> = [
      async () => {
        throw new Error("connection reset")
      },
      async () => ({ kind: "failed", status: 503 }),
      async (url) => ({ kind: "ok", bytes: Buffer.from("not an image"), url }),
    ]
    const responses = []
    for (const outcome of outcomes) {
      answer = outcome
      const response = await get(TONED)
      responses.push({ status: response.status, cacheControl: response.cacheControl })
    }

    expect({ responses, stored: await stored(TONED), requests: requested.length }).toEqual({
      responses: [
        { status: 502, cacheControl: "no-store" },
        { status: 502, cacheControl: "no-store" },
        { status: 502, cacheControl: "no-store" },
      ],
      stored: null,
      requests: 3,
    })
  })

  test("should answer 404 and store nothing when the source has no image for an allowlisted stem", async () => {
    answer = async () => ({ kind: "failed", status: 404 })

    const response = await get(TONED)

    expect({ status: response.status, stored: await stored(TONED) }).toEqual({ status: 404, stored: null })
  })
})
