/**
 * Public API emoji listing: GET /api/v1/workspaces/{ws}/emojis against the
 * real server, real API keys and the real schema.
 *
 * Run: bun run test:integration tests/integration/public-api-emoji-list.test.ts
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import sharp from "sharp"
import { getCustomEmojiUrl } from "@threahq/types"
import { TestClient, botApiGet, createBot, createBotKey, createWorkspace, loginAs, uploadCustomEmoji } from "../client"
import { createTestServerPool } from "./setup"

const runId = Math.random().toString(36).slice(2, 8)

interface WireEmoji {
  shortcode: string
  type: "native" | "custom"
  emoji?: string
  aliases: string[]
  imageUrl?: string
}

interface EmojiPage {
  data: WireEmoji[]
  hasMore: boolean
  cursor: string | null
}

interface SeededWorkspace {
  client: TestClient
  workspaceId: string
  customEmoji: WireEmoji[]
}

function emojiImage(): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } } })
    .png()
    .toBuffer()
}

async function createUserKey(client: TestClient, workspaceId: string, scopes: string[]): Promise<string> {
  const { status, data } = await client.post<{ value: string }>(`/api/workspaces/${workspaceId}/user-api-keys`, {
    name: `emoji-${scopes.join("-")}`,
    scopes,
  })
  if (status !== 201) throw new Error(`Create user key failed (${status}): ${JSON.stringify(data)}`)
  return data.value
}

describe("public API emoji listing", () => {
  let pool: Pool
  let alpha: SeededWorkspace
  let beta: SeededWorkspace
  let alphaUserKey: string
  let alphaBotKey: string
  let alphaNoScopeKey: string
  let betaUserKey: string

  async function seedWorkspace(label: string, emojiNames: string[]): Promise<SeededWorkspace> {
    const client = new TestClient()
    const user = await loginAs(client, `${label}-${runId}@test.com`, `Emoji ${label}`)
    const workspace = await createWorkspace(client, `Emoji ${label} ${runId}`)
    // User keys clamp against the owner's live permissions; the harness has no
    // control-plane, so seed the owner's mirror row.
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, user.id]
    )
    const image = await emojiImage()
    const customEmoji: WireEmoji[] = []
    for (const name of emojiNames) {
      const entry = await uploadCustomEmoji(client, workspace.id, name, image)
      customEmoji.push({
        shortcode: `:${name}:`,
        type: "custom",
        aliases: [],
        imageUrl: getCustomEmojiUrl(workspace.id, entry.id!),
      })
    }
    return { client, workspaceId: workspace.id, customEmoji }
  }

  function list(ws: SeededWorkspace, key: string, query = "") {
    return botApiGet<EmojiPage>(ws.client, ws.workspaceId, `/emojis${query}`, key)
  }

  beforeAll(async () => {
    pool = createTestServerPool()
    alpha = await seedWorkspace("alpha", [`alpha_one_${runId}`, `alpha_two_${runId}`])
    beta = await seedWorkspace("beta", [`beta_one_${runId}`])

    alphaUserKey = await createUserKey(alpha.client, alpha.workspaceId, ["messages:read"])
    alphaNoScopeKey = await createUserKey(alpha.client, alpha.workspaceId, ["users:read"])
    betaUserKey = await createUserKey(beta.client, beta.workspaceId, ["messages:read"])
    const bot = await createBot(alpha.client, alpha.workspaceId, {
      type: "personal",
      name: `Emoji Bot ${runId}`,
      slug: `emoji-bot-${runId}`,
    })
    alphaBotKey = await createBotKey(alpha.client, alpha.workspaceId, bot.id, ["messages:read"])
  })

  afterAll(async () => {
    await pool.end()
  })

  test("the default listing pages through native and custom emoji in shortcode order", async () => {
    const all: WireEmoji[] = []
    let cursor: string | null = null
    do {
      const { status, data } = await list(alpha, alphaUserKey, `?limit=200${cursor ? `&after=${cursor}` : ""}`)
      expect(status).toBe(200)
      all.push(...data.data)
      cursor = data.hasMore ? data.cursor : null
    } while (cursor)

    const shortcodes = all.map((entry) => entry.shortcode.slice(1, -1))
    expect(shortcodes).toEqual([...shortcodes].sort())
    expect(new Set(shortcodes).size).toBe(shortcodes.length)
    expect(all).toContainEqual({
      shortcode: ":+1:",
      type: "native",
      emoji: "👍",
      aliases: [":thumbsup:", ":thumbup:", ":thumbs_up:"],
    })
    for (const custom of alpha.customEmoji) expect(all).toContainEqual(custom)
  })

  test("type=custom returns only this workspace's custom emoji, for a user key and a bot key", async () => {
    for (const key of [alphaUserKey, alphaBotKey]) {
      const { status, data } = await list(alpha, key, "?type=custom")
      expect({ status, data }).toEqual({
        status: 200,
        data: { data: alpha.customEmoji, hasMore: false, cursor: null },
      })
    }
  })

  test("type=native returns no custom emoji", async () => {
    const { status, data } = await list(alpha, alphaUserKey, `?type=native&limit=200&query=${runId}`)
    expect({ status, data }).toEqual({ status: 200, data: { data: [], hasMore: false, cursor: null } })

    const thumbs = await list(alpha, alphaUserKey, "?type=native&query=thumbsup")
    expect(thumbs.data.data.map((entry) => entry.shortcode)).toEqual([":+1:"])
  })

  test("query narrows by shortcode, alias or keyword, with or without colons", async () => {
    const byName = await list(alpha, alphaUserKey, `?query=${encodeURIComponent(`:alpha_two_${runId}:`)}`)
    expect(byName.data.data).toEqual([alpha.customEmoji[1]!])

    const byKeyword = await list(alpha, alphaUserKey, "?type=native&query=thumb&limit=200")
    expect(byKeyword.data.data.map((entry) => entry.shortcode)).toEqual(expect.arrayContaining([":+1:", ":-1:"]))
  })

  test("a page boundary hands back a cursor that continues after the last shortcode", async () => {
    const first = await list(alpha, alphaUserKey, "?type=custom&limit=1")
    expect(first.data).toEqual({ data: [alpha.customEmoji[0]!], hasMore: true, cursor: `alpha_one_${runId}` })

    const second = await list(alpha, alphaUserKey, `?type=custom&limit=1&after=${first.data.cursor}`)
    expect(second.data).toEqual({ data: [alpha.customEmoji[1]!], hasMore: false, cursor: null })

    const byShortcode = await list(
      alpha,
      alphaUserKey,
      `?type=custom&after=${encodeURIComponent(":" + first.data.cursor + ":")}`
    )
    expect(byShortcode.data).toEqual(second.data)
  })

  test("another workspace never sees this workspace's custom emoji", async () => {
    const custom = await list(beta, betaUserKey, "?type=custom")
    expect(custom.data.data).toEqual(beta.customEmoji)

    const searched = await list(beta, betaUserKey, `?query=alpha_one_${runId}`)
    expect(searched.data.data).toEqual([])
  })

  test("a key without messages:read is refused as not found", async () => {
    const { status, data } = await list(alpha, alphaNoScopeKey)
    expect({ status, code: (data as unknown as { code?: string }).code }).toEqual({
      status: 404,
      code: "NOT_FOUND",
    })
  })
})
