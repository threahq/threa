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

  test("stream serves only well-formed custom emoji file names", async () => {
    const ws = workspaceId()
    const emoji = await service.create({ workspaceId: ws, userId: "usr_a", role: MEMBER, name: "served", buffer: png })
    expect(await service.stream(ws, `${emoji.id}.webp`)).not.toBeNull()
    expect(await service.stream(ws, "../secret.webp")).toBeNull()
  })
})
