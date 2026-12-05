import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import sharp from "sharp"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE, WORKSPACE_ROLE_SLUGS, type EmojiImportItem } from "@threahq/types"
import { createTestStorage, setupTestDatabase, withTransaction } from "./setup"
import { EmojiImportService, createEmojiImportReadOnDLQ, createEmojiImportStageOnDLQ } from "../../src/features/emoji"
import type { GitHubClient } from "../../src/features/workspace-integrations"
import type { StorageProvider } from "../../src/lib/storage/s3-client"
import { workspaceId as newWorkspaceId } from "../../src/lib/id"

const MEMBER = WORKSPACE_ROLE_SLUGS.MEMBER
const GUEST = WORKSPACE_ROLE_SLUGS.GUEST
const USER = "usr_importer"

interface TreeEntry {
  path: string
  type: "blob" | "tree"
  sha: string
  size?: number
}

interface FakeSource {
  defaultBranch?: string
  trees?: Record<string, { tree: TreeEntry[]; truncated?: boolean }>
  blobs?: Record<string, Buffer>
  /** Thrown by every request when set. */
  failWith?: number
}

interface GithubCall {
  route: string
  params: Record<string, unknown>
}

function githubError(status: number): Error {
  return Object.assign(new Error(`GitHub ${status}`), { status })
}

function blob(path: string, size = 1000): TreeEntry {
  return { path, type: "blob", sha: `sha_${path}`, size }
}

class FakeGithub {
  source: FakeSource | null = null
  clientRequests: { workspaceId: string; options: unknown }[] = []
  calls: GithubCall[] = []

  async getGithubClient(workspaceId: string, options: unknown): Promise<GitHubClient | null> {
    this.clientRequests.push({ workspaceId, options })
    if (!this.source) return null
    const source = this.source
    const request = async (route: string, params: Record<string, unknown> = {}) => {
      this.calls.push({ route, params })
      if (source.failWith) throw githubError(source.failWith)
      if (route === "GET /repos/{owner}/{repo}") return { default_branch: source.defaultBranch ?? "main" }
      if (route === "GET /repos/{owner}/{repo}/git/trees/{tree_sha}") {
        const tree = source.trees?.[params.tree_sha as string]
        if (!tree) throw githubError(404)
        return { sha: "tree", tree: tree.tree, truncated: tree.truncated ?? false }
      }
      if (route === "GET /repos/{owner}/{repo}/git/blobs/{file_sha}") {
        const content = source.blobs?.[params.file_sha as string]
        if (!content) throw githubError(404)
        return { sha: params.file_sha, content: content.toString("base64"), encoding: "base64" }
      }
      throw new Error(`Unexpected route ${route}`)
    }
    return { request } as unknown as GitHubClient
  }
}

function pngImage(): Promise<Buffer> {
  return sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 50, b: 50, alpha: 1 } } })
    .png()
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

describe("EmojiImportService", () => {
  let pool: Pool
  let storage: StorageProvider
  let github: FakeGithub
  let service: EmojiImportService
  let png: Buffer

  beforeAll(async () => {
    pool = await setupTestDatabase()
    storage = createTestStorage()
    png = await pngImage()
  })

  afterAll(async () => {
    await pool.end()
  })

  function freshService(source: FakeSource | null): void {
    github = new FakeGithub()
    github.source = source
    service = new EmojiImportService({ pool, storage, githubClients: github })
  }

  async function outboxRows(ws: string) {
    const result = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      `SELECT event_type, payload FROM outbox
       WHERE payload->>'workspaceId' = $1 AND event_type IN ('emoji:imported', 'emoji_import:updated')
       ORDER BY id`,
      [ws]
    )
    return result.rows
  }

  async function stageJobs(ws: string): Promise<string[]> {
    const result = await pool.query<{ payload: { emojiId: string } }>(
      `SELECT payload FROM queue_messages WHERE workspace_id = $1 AND queue_name = 'emoji.import-stage'`,
      [ws]
    )
    return result.rows.map((row) => row.payload.emojiId).sort()
  }

  async function customEmoji(ws: string) {
    const result = await pool.query<{ id: string; name: string; created_by: string }>(
      `SELECT id, name, created_by FROM custom_emojis WHERE workspace_id = $1 ORDER BY name`,
      [ws]
    )
    return result.rows
  }

  async function addCustomEmoji(ws: string, name: string): Promise<void> {
    await pool.query(`INSERT INTO custom_emojis (id, workspace_id, name, created_by) VALUES ($1, $2, $3, 'usr_x')`, [
      `custom_emoji_${name}_${ws}`,
      ws,
      name,
    ])
  }

  function stored(key: string): Promise<boolean> {
    return storage.getObject(key).then(
      () => true,
      () => false
    )
  }

  async function startImport(ws: string, url: string) {
    const created = await service.create({ workspaceId: ws, userId: USER, role: MEMBER, url })
    await service.read(ws, created.id)
    return service.get({ workspaceId: ws, userId: USER, importId: created.id })
  }

  /** An import of `files` with every image staged. */
  async function stagedImport(ws: string, files: string[]) {
    freshService({
      trees: { main: { tree: files.map((path) => blob(path)) } },
      blobs: Object.fromEntries(files.map((path) => [`sha_${path}`, png])),
    })
    const listed = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main")
    for (const item of listed.items) await service.stage(ws, item.emojiId)
    return service.get({ workspaceId: ws, userId: USER, importId: listed.import.id })
  }

  describe("listing", () => {
    test("should insert items in path order with deduplicated names when the folder is read", async () => {
      const ws = newWorkspaceId()
      await addCustomEmoji(ws, "existing")
      freshService({
        trees: {
          main: {
            tree: [
              blob("README.md"),
              blob("packs/cats/kitty.gif"),
              blob("packs/cats/Smile.png"),
              blob("packs/cats/Kitty.png"),
              blob("packs/cats/existing.webp"),
              blob("packs/cats/huge.jpg", 60 * 1024 * 1024),
              blob("packs/cats/notes.txt"),
              { path: "packs/cats/sub", type: "tree", sha: "sha_sub" },
              blob("packs/dogs/d.png"),
            ],
          },
        },
      })

      const { import: listed, items } = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main/packs/cats")

      const item = (position: number, sourceRef: string, name: string, failed = false): EmojiImportItem => ({
        emojiId: expect.stringMatching(/^custom_emoji_/),
        importId: listed.id,
        position,
        sourceRef,
        name,
        status: failed ? "failed" : "pending",
        failureCode: failed ? "LIMIT_FILE_SIZE" : null,
        imageUrl: null,
      })
      const expectedItems = [
        item(0, "packs/cats/Kitty.png", "kitty"),
        item(1, "packs/cats/Smile.png", "smile2"),
        item(2, "packs/cats/existing.webp", "existing2"),
        item(3, "packs/cats/huge.jpg", "huge", true),
        item(4, "packs/cats/kitty.gif", "kitty2"),
      ]
      expect({ listed, items }).toEqual({
        listed: {
          id: listed.id,
          workspaceId: ws,
          sourceUrl: "https://github.com/acme/emoji-pack/tree/main/packs/cats",
          status: "review",
          failureCode: null,
          foundCount: 5,
          createdAt: expect.any(String),
        },
        items: expectedItems,
      })
      expect(await outboxRows(ws)).toEqual([
        {
          event_type: "emoji_import:updated",
          payload: { workspaceId: ws, authorId: USER, import: listed, items: expectedItems },
        },
      ])
      expect(await stageJobs(ws)).toEqual(
        items
          .filter((i) => i.status === "pending")
          .map((i) => i.emojiId)
          .sort()
      )
      expect(github.clientRequests).toEqual([
        { workspaceId: ws, options: { repoOwner: "acme", allowUnauthenticatedFallback: true } },
      ])
    })

    test("should keep only the first 500 when the repository holds more images", async () => {
      const ws = newWorkspaceId()
      const paths = Array.from({ length: 502 }, (_, i) => `e${String(i).padStart(3, "0")}.png`)
      freshService({ defaultBranch: "trunk", trees: { trunk: { tree: paths.map((path) => blob(path)) } } })

      const { import: listed, items } = await startImport(ws, "https://github.com/acme/emoji-pack")

      expect({
        status: listed.status,
        foundCount: listed.foundCount,
        count: items.length,
        last: items.at(-1)?.sourceRef,
      }).toEqual({ status: "review", foundCount: 502, count: 500, last: "e499.png" })
    })

    test("should resolve the ref when the branch name contains a slash", async () => {
      const ws = newWorkspaceId()
      freshService({ trees: { "feature/new": { tree: [blob("packs/a.png"), blob("other/b.png")] } } })

      const { import: listed, items } = await startImport(
        ws,
        "https://github.com/acme/emoji-pack/tree/feature/new/packs"
      )

      expect({
        status: listed.status,
        refs: github.calls.map((call) => call.params.tree_sha),
        items: items.map((i) => i.sourceRef),
      }).toEqual({ status: "review", refs: ["feature", "feature/new"], items: ["packs/a.png"] })
    })

    const failures: [string, FakeSource | null, string][] = [
      ["no split names a ref", { trees: {} }, "EMOJI_IMPORT_SOURCE_NOT_FOUND"],
      ["GitHub denies access", { failWith: 403 }, "EMOJI_IMPORT_SOURCE_FORBIDDEN"],
      ["GitHub rate limits the request", { failWith: 429 }, "EMOJI_IMPORT_RATE_LIMITED"],
      ["no GitHub client is available", null, "EMOJI_IMPORT_RATE_LIMITED"],
      [
        "the tree is truncated",
        { trees: { main: { tree: [blob("a.png")], truncated: true } } },
        "EMOJI_IMPORT_SOURCE_TOO_LARGE",
      ],
      ["the folder holds no images", { trees: { main: { tree: [blob("README.md")] } } }, "EMOJI_IMPORT_EMPTY"],
    ]
    test.each(failures)("should fail the import when %s", async (_, source, code) => {
      const ws = newWorkspaceId()
      freshService(source)

      const { import: listed, items } = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main")

      expect({ status: listed.status, failureCode: listed.failureCode, items }).toEqual({
        status: "failed",
        failureCode: code,
        items: [],
      })
      expect(await outboxRows(ws)).toEqual([
        { event_type: "emoji_import:updated", payload: { workspaceId: ws, authorId: USER, import: listed, items: [] } },
      ])
    })

    test("should fail the import only after retries run out when GitHub errors unexpectedly", async () => {
      const ws = newWorkspaceId()
      freshService({ failWith: 500 })
      const created = await service.create({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        url: "https://github.com/acme/emoji-pack",
      })

      const thrown = await errorOf(service.read(ws, created.id))
      const afterThrow = (await service.get({ workspaceId: ws, userId: USER, importId: created.id })).import.status
      await withTransaction(pool, (client) =>
        createEmojiImportReadOnDLQ()(
          client,
          { id: "job", name: "emoji.import-read", data: { workspaceId: ws, importId: created.id } },
          new Error("boom"),
          { failedCount: 3, insertedAt: new Date(), workspaceId: ws }
        )
      )
      const afterDlq = (await service.get({ workspaceId: ws, userId: USER, importId: created.id })).import

      expect({ thrown, afterThrow, status: afterDlq.status, failureCode: afterDlq.failureCode }).toEqual({
        thrown: { status: 500, code: undefined },
        afterThrow: "reading",
        status: "failed",
        failureCode: "EMOJI_IMPORT_FAILED",
      })
    })

    test("should refuse the link when it is not a GitHub repository or folder", async () => {
      freshService(null)
      expect(
        await errorOf(
          service.create({
            workspaceId: newWorkspaceId(),
            userId: USER,
            role: MEMBER,
            url: "https://example.com/a/b",
          })
        )
      ).toEqual({ status: 400, code: "EMOJI_IMPORT_SOURCE_UNSUPPORTED" })
    })

    test("should refuse a guest when they start an import", async () => {
      freshService(null)
      expect(
        await errorOf(
          service.create({
            workspaceId: newWorkspaceId(),
            userId: USER,
            role: GUEST,
            url: "https://github.com/acme/emoji-pack",
          })
        )
      ).toEqual({ status: 403, code: "FORBIDDEN" })
    })
  })

  describe("staging", () => {
    test("should store the converted image at the emoji key when an item is staged", async () => {
      const ws = newWorkspaceId()
      freshService({
        trees: { main: { tree: [blob("good.png"), blob("bad.png")] } },
        blobs: { "sha_good.png": png, "sha_bad.png": Buffer.from("not an image") },
      })
      const listed = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main")
      const [bad, good] = listed.items

      for (const item of listed.items) await service.stage(ws, item.emojiId)
      const once = await service.get({ workspaceId: ws, userId: USER, importId: listed.import.id })
      const eventsOnce = await outboxRows(ws)
      for (const item of listed.items) await service.stage(ws, item.emojiId)
      const twice = await service.get({ workspaceId: ws, userId: USER, importId: listed.import.id })

      const goodStaged: EmojiImportItem = {
        ...good,
        status: "staged",
        imageUrl: `/api/workspaces/${ws}/emojis/custom/${good.emojiId}.webp`,
      }
      const badFailed: EmojiImportItem = { ...bad, status: "failed", failureCode: "EMOJI_IMAGE_INVALID" }
      expect(once.items).toEqual([badFailed, goodStaged])
      expect(eventsOnce.slice(1)).toEqual([
        {
          event_type: "emoji_import:updated",
          payload: { workspaceId: ws, authorId: USER, import: listed.import, items: [badFailed] },
        },
        {
          event_type: "emoji_import:updated",
          payload: { workspaceId: ws, authorId: USER, import: listed.import, items: [goodStaged] },
        },
      ])
      const image = await storage.getObject(`emojis/${ws}/${good.emojiId}.webp`)
      expect((await sharp(image).metadata()).format).toBe("webp")
      expect({ items: twice.items, events: await outboxRows(ws) }).toEqual({ items: once.items, events: eventsOnce })
    })

    test("should fail the item when its blob is gone or retries run out", async () => {
      const ws = newWorkspaceId()
      freshService({ trees: { main: { tree: [blob("gone.png"), blob("flaky.png")] } } })
      const listed = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main")
      const [flaky, gone] = listed.items

      await service.stage(ws, gone.emojiId)
      await withTransaction(pool, (client) =>
        createEmojiImportStageOnDLQ()(
          client,
          {
            id: "job",
            name: "emoji.import-stage",
            data: { workspaceId: ws, importId: listed.import.id, emojiId: flaky.emojiId },
          },
          new Error("boom"),
          { failedCount: 3, insertedAt: new Date(), workspaceId: ws }
        )
      )

      const { items } = await service.get({ workspaceId: ws, userId: USER, importId: listed.import.id })
      expect(items.map((i) => [i.sourceRef, i.status, i.failureCode])).toEqual([
        ["flaky.png", "failed", "EMOJI_IMPORT_FETCH_FAILED"],
        ["gone.png", "failed", "EMOJI_IMPORT_FETCH_FAILED"],
      ])
    })
  })

  describe("confirm", () => {
    test("should create the emoji with the chosen names when staged items are confirmed", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png", "b.png", "c.png"])
      const [a, b] = staged.items

      const result = await service.confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: staged.import.id,
        items: [
          { emojiId: a.emojiId, name: "alpha" },
          { emojiId: b.emojiId, name: "beta" },
        ],
      })

      expect(await customEmoji(ws)).toEqual([
        { id: a.emojiId, name: "alpha", created_by: USER },
        { id: b.emojiId, name: "beta", created_by: USER },
      ])
      expect(result.items.map((i) => [i.sourceRef, i.name, i.status, i.failureCode])).toEqual([
        ["a.png", "alpha", "imported", null],
        ["b.png", "beta", "imported", null],
        ["c.png", "c", "staged", null],
      ])
      const imported = (await outboxRows(ws)).filter((row) => row.event_type === "emoji:imported")
      expect(imported).toEqual([
        {
          event_type: "emoji:imported",
          payload: {
            workspaceId: ws,
            emojis: [
              expect.objectContaining({ id: a.emojiId, shortcode: "alpha", imageUrl: a.imageUrl }),
              expect.objectContaining({ id: b.emojiId, shortcode: "beta", imageUrl: b.imageUrl }),
            ],
          },
        },
      ])
      const lastUpdate = (await outboxRows(ws)).at(-1)
      expect(lastUpdate).toEqual({
        event_type: "emoji_import:updated",
        payload: { workspaceId: ws, authorId: USER, import: staged.import, items: result.items.slice(0, 2) },
      })
    })

    test("should keep an item staged with EMOJI_NAME_TAKEN when its name is taken and land the rest", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png", "b.png"])
      const [a, b] = staged.items
      await addCustomEmoji(ws, "taken")

      const first = await service.confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: staged.import.id,
        items: [
          { emojiId: a.emojiId, name: "taken" },
          { emojiId: b.emojiId, name: "fine" },
        ],
      })
      const second = await service.confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: staged.import.id,
        items: [{ emojiId: a.emojiId, name: "renamed" }],
      })

      const summary = (items: EmojiImportItem[]) => items.map((i) => [i.name, i.status, i.failureCode])
      expect({ first: summary(first.items), second: summary(second.items) }).toEqual({
        first: [
          ["taken", "staged", "EMOJI_NAME_TAKEN"],
          ["fine", "imported", null],
        ],
        second: [
          ["renamed", "imported", null],
          ["fine", "imported", null],
        ],
      })
      expect((await customEmoji(ws)).map((e) => e.name)).toEqual(["fine", "renamed", "taken"])
    })

    test("should create nothing when the confirm would pass the workspace cap", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png", "b.png"])
      await pool.query(
        `INSERT INTO custom_emojis (id, workspace_id, name, created_by)
         SELECT 'custom_emoji_fill_' || n, $1, 'fill_' || n, 'usr_x' FROM generate_series(1, $2::int) AS n`,
        [ws, CUSTOM_EMOJI_MAX_PER_WORKSPACE - 1]
      )

      const error = await errorOf(
        service.confirm({
          workspaceId: ws,
          userId: USER,
          role: MEMBER,
          importId: staged.import.id,
          items: staged.items.map((i) => ({ emojiId: i.emojiId, name: i.name })),
        })
      )

      expect({ error, count: (await customEmoji(ws)).length }).toEqual({
        error: { status: 409, code: "EMOJI_LIMIT_REACHED" },
        count: CUSTOM_EMOJI_MAX_PER_WORKSPACE - 1,
      })
    })

    test("should refuse an item when it is still pending", async () => {
      const ws = newWorkspaceId()
      freshService({ trees: { main: { tree: [blob("a.png")] } } })
      const listed = await startImport(ws, "https://github.com/acme/emoji-pack/tree/main")

      expect(
        await errorOf(
          service.confirm({
            workspaceId: ws,
            userId: USER,
            role: MEMBER,
            importId: listed.import.id,
            items: [{ emojiId: listed.items[0].emojiId, name: "letter_a" }],
          })
        )
      ).toEqual({ status: 409, code: "EMOJI_IMPORT_NOT_READY" })
    })

    test("should refuse a guest, another member, and another workspace when they read or confirm", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png"])
      const items = [{ emojiId: staged.items[0].emojiId, name: "letter_a" }]
      const importId = staged.import.id
      const otherWs = newWorkspaceId()

      expect({
        guest: await errorOf(service.confirm({ workspaceId: ws, userId: USER, role: GUEST, importId, items })),
        otherMemberRead: await errorOf(service.get({ workspaceId: ws, userId: "usr_other", importId })),
        otherMemberConfirm: await errorOf(
          service.confirm({ workspaceId: ws, userId: "usr_other", role: MEMBER, importId, items })
        ),
        otherWorkspaceRead: await errorOf(service.get({ workspaceId: otherWs, userId: USER, importId })),
        otherWorkspaceConfirm: await errorOf(
          service.confirm({ workspaceId: otherWs, userId: USER, role: MEMBER, importId, items })
        ),
        emoji: await customEmoji(ws),
      }).toEqual({
        guest: { status: 403, code: "FORBIDDEN" },
        otherMemberRead: { status: 404, code: "EMOJI_IMPORT_NOT_FOUND" },
        otherMemberConfirm: { status: 404, code: "EMOJI_IMPORT_NOT_FOUND" },
        otherWorkspaceRead: { status: 404, code: "EMOJI_IMPORT_NOT_FOUND" },
        otherWorkspaceConfirm: { status: 404, code: "EMOJI_IMPORT_NOT_FOUND" },
        emoji: [],
      })
    })
  })

  describe("sweep", () => {
    test("should remove old imports and the images nobody confirmed while keeping live emoji and recent imports", async () => {
      const ws = newWorkspaceId()
      const unconfirmed = await stagedImport(ws, ["u.png"])
      const confirmed = await stagedImport(ws, ["c.png"])
      await service.confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: confirmed.import.id,
        items: [{ emojiId: confirmed.items[0].emojiId, name: "kept" }],
      })
      const recent = await stagedImport(ws, ["r.png"])
      await pool.query(`UPDATE emoji_imports SET created_at = NOW() - interval '25 hours' WHERE id = ANY($1)`, [
        [unconfirmed.import.id, confirmed.import.id],
      ])

      await service.sweep()

      const remaining = await pool.query<{ id: string }>(
        `SELECT import_id AS id FROM emoji_import_items WHERE workspace_id = $1
         UNION ALL SELECT id FROM emoji_imports WHERE workspace_id = $1`,
        [ws]
      )
      const key = (item: EmojiImportItem) => `emojis/${ws}/${item.emojiId}.webp`
      expect({
        remaining: remaining.rows.map((row) => row.id),
        unconfirmedImage: await stored(key(unconfirmed.items[0])),
        confirmedImage: await stored(key(confirmed.items[0])),
        recentImage: await stored(key(recent.items[0])),
        emoji: (await customEmoji(ws)).map((e) => e.name),
      }).toEqual({
        remaining: [recent.import.id, recent.import.id],
        unconfirmedImage: false,
        confirmedImage: true,
        recentImage: true,
        emoji: ["kept"],
      })
    })
  })
})
