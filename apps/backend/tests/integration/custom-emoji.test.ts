import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import sharp from "sharp"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE, WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { createTestStorage, setupTestDatabase } from "./setup"
import { CustomEmojiService, resolveShortcode } from "../../src/features/emoji"
import type { StorageProvider } from "../../src/lib/storage/s3-client"
import { customEmojiId, workspaceId } from "../../src/lib/id"

const MEMBER = WORKSPACE_ROLE_SLUGS.MEMBER

function pngImage(): Promise<Buffer> {
  return sharp({ create: { width: 300, height: 150, channels: 4, background: { r: 200, g: 50, b: 50, alpha: 1 } } })
    .png()
    .toBuffer()
}

async function animatedGif(): Promise<Buffer> {
  const frame = (r: number) =>
    sharp({ create: { width: 64, height: 64, channels: 4, background: { r, g: 0, b: 0, alpha: 1 } } })
      .png()
      .toBuffer()
  const frames = await Promise.all([frame(255), frame(0)])
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: [100, 100], loop: 0 })
    .toBuffer()
}

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 }
const BLACK = { r: 0, g: 0, b: 0, alpha: 1 }
const RED = { r: 220, g: 40, b: 40, alpha: 1 }

/** A 200×100 PNG of `background` with one red patch on it. */
async function patchOn(background: typeof CLEAR, patch: sharp.Region): Promise<Buffer> {
  const red = await sharp({ create: { width: patch.width, height: patch.height, channels: 4, background: RED } })
    .png()
    .toBuffer()
  return sharp({ create: { width: 200, height: 100, channels: 4, background } })
    .composite([{ input: red, left: patch.left, top: patch.top }])
    .png()
    .toBuffer()
}

async function animationOf(frames: Buffer[]): Promise<Buffer> {
  return sharp(frames, { join: { animated: true } })
    .gif({ delay: frames.map(() => 100), loop: 0 })
    .toBuffer()
}

/** A one-frame GIF that declares a `side`×`side` canvas in a few dozen bytes. */
function hugeCanvasGif(side: number): Buffer {
  const gif = Buffer.from(
    "474946383961" + "00000000" + "800000" + "000000ffffff" + "2c00000000" + "00000000" + "00" + "02024c0100" + "3b",
    "hex"
  )
  for (const offset of [6, 8, 24, 26]) gif.writeUInt16LE(side, offset)
  return gif
}

/** Frames of noise share nothing, so the animation stays heavy however hard it is compressed. */
function noiseAnimation(frameCount: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 128,
      height: 128 * frameCount,
      channels: 3,
      background: "#000",
      noise: { type: "gaussian", mean: 128, sigma: 60 },
      pageHeight: 128,
    },
  })
    .webp({ quality: 90 })
    .toBuffer()
}

async function errorOf(promise: Promise<unknown>): Promise<{ status?: number; code?: string }> {
  try {
    await promise
  } catch (error) {
    const { status, code } = error as { status?: number; code?: string }
    return { status, code }
  }
  throw new Error("expected rejection")
}

async function outboxRows(pool: Pool, ws: string) {
  const result = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
    `SELECT event_type, payload FROM outbox WHERE payload->>'workspaceId' = $1 AND event_type LIKE 'emoji:%' ORDER BY id`,
    [ws]
  )
  return result.rows
}

describe("CustomEmojiService", () => {
  let pool: Pool
  let storage: StorageProvider
  let service: CustomEmojiService
  let png: Buffer

  beforeAll(async () => {
    pool = await setupTestDatabase()
    storage = createTestStorage()
    service = new CustomEmojiService({ pool, storage })
    png = await pngImage()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("create stores a WebP fitted inside the emoji square and returns the wire entry", async () => {
    const ws = workspaceId()
    const emoji = await service.create({
      workspaceId: ws,
      userId: "usr_a",
      role: MEMBER,
      name: "party-parrot",
      buffer: png,
    })

    expect(emoji).toEqual({
      shortcode: "party-parrot",
      emoji: ":party-parrot:",
      type: "custom",
      group: "custom",
      order: 0,
      aliases: ["party-parrot"],
      keywords: [],
      id: expect.stringMatching(/^custom_emoji_/),
      imageUrl: `/api/workspaces/${ws}/emojis/custom/${emoji.id}.webp`,
      createdBy: "usr_a",
      createdAt: expect.any(String),
    })
    const stored = await storage.getObject(`emojis/${ws}/${emoji.id}.webp`)
    const meta = await sharp(stored, { animated: true }).metadata()
    expect({ format: meta.format, width: meta.width, height: meta.height, pages: meta.pages ?? 1 }).toEqual({
      format: "webp",
      width: 128,
      height: 64,
      pages: 1,
    })
    expect(await service.list(ws)).toEqual([emoji])
    expect(await outboxRows(pool, ws)).toEqual([{ event_type: "emoji:created", payload: { workspaceId: ws, emoji } }])
  })

  test("an animated GIF stays animated", async () => {
    const ws = workspaceId()
    const emoji = await service.create({
      workspaceId: ws,
      userId: "usr_a",
      role: MEMBER,
      name: "blink",
      buffer: await animatedGif(),
    })
    const stored = await storage.getObject(`emojis/${ws}/${emoji.id}.webp`)
    const meta = await sharp(stored, { animated: true }).metadata()
    expect(meta.format).toBe("webp")
    expect(meta.pages).toBeGreaterThan(1)
  })

  test("an animated WebP stays animated", async () => {
    const ws = workspaceId()
    const source = await sharp(await animatedGif(), { animated: true })
      .webp()
      .toBuffer()
    const emoji = await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "spin", buffer: source })
    const meta = await sharp(await storage.getObject(`emojis/${ws}/${emoji.id}.webp`), { animated: true }).metadata()
    expect({ format: meta.format, animated: (meta.pages ?? 1) > 1 }).toEqual({ format: "webp", animated: true })
  })

  test("an image smaller than the emoji square is not enlarged", async () => {
    const ws = workspaceId()
    const small = await sharp({ create: { width: 40, height: 20, channels: 4, background: "#0a0" } })
      .png()
      .toBuffer()
    const emoji = await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "tiny", buffer: small })
    const meta = await sharp(await storage.getObject(`emojis/${ws}/${emoji.id}.webp`)).metadata()
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 40, height: 20 })
  })

  test("a photo carrying an EXIF rotation is stored upright", async () => {
    const ws = workspaceId()
    const sideways = await sharp({ create: { width: 40, height: 20, channels: 3, background: "#0a0" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    const emoji = await service.create({
      workspaceId: ws,
      userId: "usr_a",
      role: MEMBER,
      name: "portrait",
      buffer: sideways,
    })
    const meta = await sharp(await storage.getObject(`emojis/${ws}/${emoji.id}.webp`)).metadata()
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 20, height: 40 })
  })

  async function storedShape(buffer: Buffer) {
    const ws = workspaceId()
    const emoji = await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "shape", buffer })
    const meta = await sharp(await storage.getObject(`emojis/${ws}/${emoji.id}.webp`), { animated: true }).metadata()
    return { width: meta.width, height: meta.pageHeight ?? meta.height, frames: meta.pages ?? 1 }
  }

  test("a transparent margin is trimmed, and a solid colour around the picture stays", async () => {
    const patch = { left: 90, top: 20, width: 60, height: 40 }
    expect({
      transparent: await storedShape(await patchOn(CLEAR, patch)),
      solid: await storedShape(await patchOn(BLACK, patch)),
    }).toEqual({
      transparent: { width: 60, height: 40, frames: 1 },
      solid: { width: 128, height: 64, frames: 1 },
    })
  })

  test("an animation keeps what any of its frames shows", async () => {
    const gif = await animationOf([
      await patchOn(CLEAR, { left: 10, top: 30, width: 40, height: 40 }),
      await patchOn(CLEAR, { left: 80, top: 50, width: 40, height: 40 }),
    ])
    expect(await storedShape(gif)).toEqual({ width: 110, height: 60, frames: 2 })
  })

  test("a sideways image is trimmed after it is turned upright", async () => {
    const sideways = await sharp(await patchOn(CLEAR, { left: 90, top: 20, width: 60, height: 40 }))
      .withMetadata({ orientation: 6 })
      .png()
      .toBuffer()
    expect(await storedShape(sideways)).toEqual({ width: 40, height: 60, frames: 1 })
  })

  test("refuses an image with more pixels than it will decode, and an animation too long to store small", async () => {
    const base = { workspaceId: workspaceId(), userId: "usr_a", role: MEMBER }
    expect({
      hugeCanvas: await errorOf(service.create({ ...base, name: "huge", buffer: hugeCanvasGif(20_000) })),
      longAnimation: await errorOf(service.create({ ...base, name: "long", buffer: await noiseAnimation(200) })),
    }).toEqual({
      hugeCanvas: { status: 400, code: "EMOJI_IMAGE_TOO_LARGE" },
      longAnimation: { status: 400, code: "EMOJI_ANIMATION_TOO_LONG" },
    })
  })

  test("refuses taken, built-in, invalid names, guests and undecodable images", async () => {
    const ws = workspaceId()
    const base = { workspaceId: ws, userId: "usr_a", role: MEMBER, buffer: png }
    await service.create({ ...base, name: "dupe" })

    expect({
      duplicate: await errorOf(service.create({ ...base, name: "dupe" })),
      builtIn: await errorOf(service.create({ ...base, name: "smile" })),
      alias: await errorOf(service.create({ ...base, name: "+1" })),
      uppercase: await errorOf(service.create({ ...base, name: "Shout" })),
      tooLong: await errorOf(service.create({ ...base, name: "a".repeat(33) })),
      guest: await errorOf(service.create({ ...base, name: "fresh", role: WORKSPACE_ROLE_SLUGS.GUEST })),
      garbage: await errorOf(service.create({ ...base, name: "garbage", buffer: Buffer.from("not an image") })),
      svg: await errorOf(
        service.create({
          ...base,
          name: "vector",
          buffer: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
          ),
        })
      ),
    }).toEqual({
      duplicate: { status: 409, code: "EMOJI_NAME_TAKEN" },
      builtIn: { status: 409, code: "EMOJI_NAME_TAKEN" },
      alias: { status: 409, code: "EMOJI_NAME_TAKEN" },
      uppercase: { status: 400, code: "EMOJI_NAME_INVALID" },
      tooLong: { status: 400, code: "EMOJI_NAME_INVALID" },
      guest: { status: 403, code: "FORBIDDEN" },
      garbage: { status: 400, code: "EMOJI_IMAGE_INVALID" },
      svg: { status: 400, code: "EMOJI_IMAGE_INVALID" },
    })
  })

  async function seedEmojis(ws: string, count: number) {
    const ids = Array.from({ length: count }, () => customEmojiId())
    await pool.query(
      `INSERT INTO custom_emojis (id, workspace_id, name, created_by)
       SELECT id, $1, 'seed_' || ord, 'usr_seed' FROM UNNEST($2::text[]) WITH ORDINALITY AS t(id, ord)`,
      [ws, ids]
    )
  }

  test("refuses once the workspace holds the cap", async () => {
    const ws = workspaceId()
    await seedEmojis(ws, CUSTOM_EMOJI_MAX_PER_WORKSPACE)
    expect(
      await errorOf(service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "one-more", buffer: png }))
    ).toEqual({ status: 409, code: "EMOJI_LIMIT_REACHED" })
  })

  test("concurrent uploads into the last free slot leave the workspace at the cap", async () => {
    const ws = workspaceId()
    await seedEmojis(ws, CUSTOM_EMOJI_MAX_PER_WORKSPACE - 1)
    const results = await Promise.allSettled(
      ["a", "b", "c", "d"].map((name) =>
        service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: `racer-${name}`, buffer: png })
      )
    )
    const refused = results.flatMap((r) => (r.status === "rejected" ? [(r.reason as { code?: string }).code] : []))
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS count FROM custom_emojis WHERE workspace_id = $1`, [ws])
    expect({ refused, stored: rows[0].count }).toEqual({
      refused: ["EMOJI_LIMIT_REACHED", "EMOJI_LIMIT_REACHED", "EMOJI_LIMIT_REACHED"],
      stored: CUSTOM_EMOJI_MAX_PER_WORKSPACE,
    })
  })

  test("delete is allowed to the uploader and admins, and removes the row and image", async () => {
    const ws = workspaceId()
    const base = { workspaceId: ws, userId: "usr_owner", role: MEMBER, buffer: png }
    const mine = await service.create({ ...base, name: "mine" })
    const theirs = await service.create({ ...base, name: "theirs" })

    expect(
      await errorOf(service.delete({ workspaceId: ws, userId: "usr_other", isAdmin: false, emojiId: mine.id! }))
    ).toEqual({ status: 403, code: "EMOJI_CHANGE_FORBIDDEN" })
    expect(
      await errorOf(service.delete({ workspaceId: ws, userId: "usr_owner", isAdmin: false, emojiId: "custom_emoji_X" }))
    ).toEqual({ status: 404, code: "NOT_FOUND" })

    await service.delete({ workspaceId: ws, userId: "usr_owner", isAdmin: false, emojiId: mine.id! })
    await service.delete({ workspaceId: ws, userId: "usr_admin", isAdmin: true, emojiId: theirs.id! })

    expect(await service.list(ws)).toEqual([])
    const stored = await Promise.all(
      [mine, theirs].map((emoji) =>
        storage.getObject(`emojis/${ws}/${emoji.id}.webp`).then(
          () => "found",
          () => "missing"
        )
      )
    )
    expect(stored).toEqual(["missing", "missing"])
    expect((await outboxRows(pool, ws)).filter((row) => row.event_type === "emoji:deleted")).toEqual([
      { event_type: "emoji:deleted", payload: { workspaceId: ws, emojiId: mine.id, shortcode: "mine" } },
      { event_type: "emoji:deleted", payload: { workspaceId: ws, emojiId: theirs.id, shortcode: "theirs" } },
    ])
  })

  test("stream serves only well-formed custom emoji file names", async () => {
    const ws = workspaceId()
    const emoji = await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "served", buffer: png })
    expect(await service.stream(ws, `${emoji.id}.webp`)).not.toBeNull()
    expect(await service.stream(ws, "../secret.webp")).toBeNull()
  })

  test("resolveShortcode resolves built-in and this workspace's custom emoji only", async () => {
    const ws = workspaceId()
    await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "shipit", buffer: png })
    expect({
      native: await resolveShortcode(pool, ws, "👍"),
      nativeBare: await resolveShortcode(pool, ws, "fire"),
      custom: await resolveShortcode(pool, ws, ":shipit:"),
      customBare: await resolveShortcode(pool, ws, "shipit"),
      otherWorkspace: await resolveShortcode(pool, workspaceId(), ":shipit:"),
      unknown: await resolveShortcode(pool, ws, ":nope:"),
    }).toEqual({
      native: ":+1:",
      nativeBare: ":fire:",
      custom: ":shipit:",
      customBare: ":shipit:",
      otherWorkspace: null,
      unknown: null,
    })
  })
})
