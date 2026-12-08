import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test"
import type { Pool } from "pg"
import sharp from "sharp"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE, WORKSPACE_ROLE_SLUGS, type EmojiImportItem } from "@threahq/types"
import { createTestStorage, setupTestDatabase } from "./setup"
import { CustomEmojiService, EmojiImportService } from "../../src/features/emoji"
import { createGuardedReader, type GuardedReader } from "@threahq/agent-runtime"
import { GitHubClient, WorkspaceIntegrationService } from "../../src/features/workspace-integrations"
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
  /**
   * The client the workspace gets, a real `GitHubClient` with only its requests faked. Default
   * `authenticated`; `custom-api` is anonymous against a configured API host.
   */
  client?: "authenticated" | "anonymous" | "custom-api"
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

const GITHUB_APP_DISABLED = { enabled: false, appId: "", appSlug: "", privateKey: "", integrationSecret: "" }
const LINEAR_DISABLED = { enabled: false, clientId: "", clientSecret: "", redirectUri: "", integrationSecret: "" }

class FakeGithub {
  source: FakeSource | null = null
  clientRequests: { workspaceId: string; options: unknown }[] = []
  calls: GithubCall[] = []

  constructor(private readonly pool: Pool) {}

  private realClient(workspaceId: string, kind: NonNullable<FakeSource["client"]>): GitHubClient {
    const integrations = new WorkspaceIntegrationService({
      pool: this.pool,
      github: GITHUB_APP_DISABLED,
      githubApiBaseUrl: kind === "custom-api" ? "https://github.example.com/api/v3" : undefined,
      linear: LINEAR_DISABLED,
    })
    if (kind === "authenticated") {
      return new GitHubClient(integrations, workspaceId, null, { accessToken: "test-token" } as never, null)
    }
    return GitHubClient.anonymous(integrations, workspaceId)
  }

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
    return Object.assign(this.realClient(workspaceId, source.client ?? "authenticated"), { request })
  }
}

/** Serves each URL from `routes` (bytes, or a status) and records every URL read. */
class FakeWeb {
  reads: string[] = []

  constructor(private readonly routes: Record<string, Buffer | string | number> = {}) {}

  read: GuardedReader = async (url, { maxBytes }) => {
    this.reads.push(url)
    const route = this.routes[url]
    if (route === undefined) return { kind: "failed", status: 404 }
    if (typeof route === "number") return { kind: "failed", status: route }
    const bytes = Buffer.from(route)
    return bytes.length > maxBytes ? { kind: "too_large" } : { kind: "ok", bytes, url }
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

  function freshService(source: FakeSource | null, guardedReader: GuardedReader = new FakeWeb().read): void {
    github = new FakeGithub(pool)
    github.source = source
    service = new EmojiImportService({ pool, storage, githubClients: github, guardedReader })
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

  type ConfirmParams = Parameters<EmojiImportService["confirm"]>[0]

  /** A confirm that removes nothing, by someone who is no admin, unless it says otherwise. */
  function confirm(params: Omit<ConfirmParams, "isAdmin" | "remove"> & Partial<ConfirmParams>) {
    return service.confirm({ isAdmin: false, remove: [], ...params })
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

  /** Imports `files` from the pack and confirms each under its suggested name, except those in `leaveOut`. */
  async function importPack(ws: string, files: string[], leaveOut: string[] = []) {
    const staged = await stagedImport(ws, files)
    return confirm({
      workspaceId: ws,
      userId: USER,
      role: MEMBER,
      importId: staged.import.id,
      items: staged.items
        .filter((item) => !leaveOut.includes(item.sourceRef))
        .map((item) => ({ emojiId: item.emojiId, name: item.name })),
    })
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
        replacesEmojiId: null,
        skippedBefore: false,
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
          goneEmojiIds: [],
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
  })

  describe("manifests and other hosts", () => {
    type Row = [sourceRef: string, name: string, status: string, failureCode: string | null]
    const rowsOf = (items: EmojiImportItem[]): Row[] => items.map((i) => [i.sourceRef, i.name, i.status, i.failureCode])

    async function stageAll(ws: string, importId: string) {
      const { items } = await service.get({ workspaceId: ws, userId: USER, importId })
      for (const item of items) await service.stage(ws, item.emojiId)
      return service.get({ workspaceId: ws, userId: USER, importId })
    }

    test("should list the entries with a missing file as a failed item when the link is a repository manifest", async () => {
      const ws = newWorkspaceId()
      const manifest = [
        "# synthetic pack",
        "pix_a, a.png",
        "pix_b, ../img/b.png, tag",
        "missing, gone.png",
        "escape, ../../x.png",
        "remote, https://img.example.com/r.png",
        "local, file:///etc/passwd",
      ].join("\n")
      const web = new FakeWeb({ "https://img.example.com/r.png": png })
      freshService(
        {
          trees: { "feature/new": { tree: [blob("packs/emoji.txt"), blob("packs/a.png"), blob("img/b.png")] } },
          blobs: { "sha_packs/emoji.txt": Buffer.from(manifest), "sha_packs/a.png": png, "sha_img/b.png": png },
        },
        web.read
      )

      const listed = await startImport(ws, "https://github.com/acme/emoji-pack/blob/feature/new/packs/emoji.txt")
      const staged = await stageAll(ws, listed.import.id)

      expect({
        status: listed.import.status,
        foundCount: listed.import.foundCount,
        listedRows: rowsOf(listed.items),
        stagedRows: rowsOf(staged.items),
        reads: web.reads,
      }).toEqual({
        status: "review",
        foundCount: 6,
        listedRows: [
          ["packs/a.png", "pix_a", "pending", null],
          ["img/b.png", "pix_b", "pending", null],
          ["packs/gone.png", "missing", "failed", "EMOJI_IMPORT_FETCH_FAILED"],
          ["../../x.png", "escape", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
          ["https://img.example.com/r.png", "remote", "pending", null],
          ["file:///etc/passwd", "local", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
        ],
        stagedRows: [
          ["packs/a.png", "pix_a", "staged", null],
          ["img/b.png", "pix_b", "staged", null],
          ["packs/gone.png", "missing", "failed", "EMOJI_IMPORT_FETCH_FAILED"],
          ["../../x.png", "escape", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
          ["https://img.example.com/r.png", "remote", "staged", null],
          ["file:///etc/passwd", "local", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
        ],
        reads: ["https://img.example.com/r.png"],
      })
    })

    const urlManifests: [format: string, manifestUrl: string, body: string, imageUrl: string][] = [
      [
        "emojipacks YAML",
        "https://packs.example.com/cats/pack.yaml",
        "title: cats\nemojis:\n  - name: kitty_nod\n    src: cat.png\n",
        "https://packs.example.com/cats/cat.png",
      ],
      [
        "Slack JSON",
        "https://packs.example.com/slack.json",
        JSON.stringify({ ok: true, emoji: { kitty_nod: "https://img.example.com/cat.png", nod: "alias:kitty_nod" } }),
        "https://img.example.com/cat.png",
      ],
      [
        "a Pleroma pack.json",
        "https://packs.example.com/blobs/pack.json",
        JSON.stringify({ pack: {}, files: { kitty_nod: "cat.png" } }),
        "https://packs.example.com/blobs/cat.png",
      ],
      [
        "a Pleroma emoji.txt",
        "https://packs.example.com/blobs/emoji.txt",
        "kitty_nod, cat.png, cats\n",
        "https://packs.example.com/blobs/cat.png",
      ],
    ]
    test.each(urlManifests)(
      "should list and stage its items through the reader when the manifest at a URL is %s",
      async (_, manifestUrl, body, imageUrl) => {
        const ws = newWorkspaceId()
        const web = new FakeWeb({ [manifestUrl]: body, [imageUrl]: png })
        freshService(null, web.read)

        const listed = await startImport(ws, manifestUrl)
        const staged = await stageAll(ws, listed.import.id)

        expect({
          sourceUrl: listed.import.sourceUrl,
          foundCount: listed.import.foundCount,
          rows: rowsOf(staged.items),
          reads: web.reads,
          githubClients: github.clientRequests,
        }).toEqual({
          sourceUrl: manifestUrl,
          foundCount: 1,
          rows: [[imageUrl, "kitty_nod", "staged", null]],
          reads: [manifestUrl, imageUrl],
          githubClients: [],
        })
      }
    )

    describe("with the real guard", () => {
      let fetchSpy: ReturnType<typeof spyOn>

      beforeEach(() => {
        fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(new Error("no request may be made"))
      })

      afterEach(() => {
        fetchSpy.mockRestore()
      })

      test.each(["http://169.254.169.254/latest/meta-data/pack.json", "http://127.0.0.1/pack.json"])(
        "should fail the import as blocked and make no request when the manifest URL is %s",
        async (manifestUrl) => {
          const ws = newWorkspaceId()
          freshService(null, createGuardedReader("Emoji Import Test"))

          const { import: listed, items } = await startImport(ws, manifestUrl)

          expect({
            status: listed.status,
            failureCode: listed.failureCode,
            items,
            requests: fetchSpy.mock.calls.length,
          }).toEqual({ status: "failed", failureCode: "EMOJI_IMPORT_SOURCE_BLOCKED", items: [], requests: 0 })
        }
      )

      test("should fail an item as blocked and make no request when its image URL is private", async () => {
        const ws = newWorkspaceId()
        const manifest = JSON.stringify({
          files: { meta: "http://169.254.169.254/latest/meta-data/iam.png", local: "http://127.0.0.1:8080/a.png" },
        })
        freshService(
          { trees: { main: { tree: [blob("pack.json")] } }, blobs: { "sha_pack.json": Buffer.from(manifest) } },
          createGuardedReader("Emoji Import Test")
        )

        const listed = await startImport(ws, "https://github.com/acme/emoji-pack")
        const staged = await stageAll(ws, listed.import.id)

        expect({ rows: rowsOf(staged.items), requests: fetchSpy.mock.calls.length }).toEqual({
          rows: [
            ["http://169.254.169.254/latest/meta-data/iam.png", "meta", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
            ["http://127.0.0.1:8080/a.png", "local", "failed", "EMOJI_IMPORT_FETCH_BLOCKED"],
          ],
          requests: 0,
        })
      })
    })
  })

  describe("confirm", () => {
    test("should create the emoji with the chosen names when staged items are confirmed", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png", "b.png", "c.png"])
      const [a, b] = staged.items

      const result = await confirm({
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
      expect(result.emojis).toEqual([
        expect.objectContaining({ id: a.emojiId, shortcode: "alpha", imageUrl: a.imageUrl }),
        expect.objectContaining({ id: b.emojiId, shortcode: "beta", imageUrl: b.imageUrl }),
      ])
      const imported = (await outboxRows(ws)).filter((row) => row.event_type === "emoji:imported")
      expect(imported).toEqual([{ event_type: "emoji:imported", payload: { workspaceId: ws, emojis: result.emojis } }])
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

      const first = await confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: staged.import.id,
        items: [
          { emojiId: a.emojiId, name: "taken" },
          { emojiId: b.emojiId, name: "fine" },
        ],
      })
      const second = await confirm({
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
         SELECT 'custom_emoji_' || $1::text || '_' || n, $1, 'fill_' || n, 'usr_x' FROM generate_series(1, $2::int) AS n`,
        [ws, CUSTOM_EMOJI_MAX_PER_WORKSPACE - 1]
      )

      const error = await errorOf(
        confirm({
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

    test("should refuse a guest, another member, and another workspace when they read or confirm", async () => {
      const ws = newWorkspaceId()
      const staged = await stagedImport(ws, ["a.png"])
      const items = [{ emojiId: staged.items[0].emojiId, name: "letter_a" }]
      const importId = staged.import.id
      const otherWs = newWorkspaceId()

      expect({
        guest: await errorOf(confirm({ workspaceId: ws, userId: USER, role: GUEST, importId, items })),
        otherMemberRead: await errorOf(service.get({ workspaceId: ws, userId: "usr_other", importId })),
        otherMemberConfirm: await errorOf(
          confirm({ workspaceId: ws, userId: "usr_other", role: MEMBER, importId, items })
        ),
        otherWorkspaceRead: await errorOf(service.get({ workspaceId: otherWs, userId: USER, importId })),
        otherWorkspaceConfirm: await errorOf(
          confirm({ workspaceId: otherWs, userId: USER, role: MEMBER, importId, items })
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

  describe("reading a pack again", () => {
    const PACK = "https://github.com/acme/emoji-pack/tree/main"

    /** Reads the pack as `tree` now lists it and stages what there is to stage. */
    async function readAgain(ws: string, tree: TreeEntry[]) {
      freshService({ trees: { main: { tree } }, blobs: Object.fromEntries(tree.map((entry) => [entry.sha, png])) })
      const listed = await startImport(ws, PACK)
      for (const item of listed.items) await service.stage(ws, item.emojiId)
      return service.get({ workspaceId: ws, userId: USER, importId: listed.import.id })
    }

    async function emojiRows(ws: string) {
      const result = await pool.query<{ name: string; id: string; image_id: string | null; pack_sha: string | null }>(
        `SELECT name, id, image_id, pack_sha FROM custom_emojis WHERE workspace_id = $1 ORDER BY name`,
        [ws]
      )
      return result.rows
    }

    test("should tell new, skipped, changed, unchanged and gone files apart, and apply what is confirmed", async () => {
      const ws = newWorkspaceId()
      const first = await importPack(ws, ["fa.png", "fb.png", "fc.png", "fd.png"], ["fd.png"])
      const [a, b, c] = first.emojis

      const again = await readAgain(ws, [
        blob("fa.png"),
        { ...blob("fb.png"), sha: "sha_fb_v2" },
        blob("fd.png"),
        blob("fe.png"),
      ])
      const [, bItem, , eItem] = again.items
      expect({
        gone: again.import.goneEmojiIds,
        items: again.items.map((i) => [i.sourceRef, i.name, i.status, i.replacesEmojiId, i.skippedBefore]),
      }).toEqual({
        gone: [c.id],
        items: [
          ["fa.png", "fa", "unchanged", a.id, false],
          ["fb.png", "fb", "staged", b.id, false],
          ["fd.png", "fd", "staged", null, true],
          ["fe.png", "fe", "staged", null, false],
        ],
      })

      const result = await confirm({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: again.import.id,
        items: [
          { emojiId: bItem.emojiId, name: "fb" },
          { emojiId: eItem.emojiId, name: "fe" },
        ],
        remove: [c.id],
      })

      const events = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
        `SELECT event_type, payload FROM outbox
         WHERE payload->>'workspaceId' = $1 AND event_type IN ('emoji:imported', 'emoji:deleted') ORDER BY id`,
        [ws]
      )
      const image = (id: string) => `/api/workspaces/${ws}/emojis/custom/${id}.webp`
      expect({
        rows: await emojiRows(ws),
        answered: result.emojis.map((emoji) => [emoji.shortcode, emoji.id, emoji.imageUrl]),
        removed: result.removedEmojiIds,
        items: result.items.map((i) => [i.sourceRef, i.status]),
        events: events.rows.slice(1),
        images: {
          bBefore: await stored(`emojis/${ws}/${b.id}.webp`),
          bNow: await stored(`emojis/${ws}/${bItem.emojiId}.webp`),
          c: await stored(`emojis/${ws}/${c.id}.webp`),
        },
      }).toEqual({
        rows: [
          { name: "fa", id: a.id, image_id: null, pack_sha: "sha_fa.png" },
          { name: "fb", id: b.id, image_id: bItem.emojiId, pack_sha: "sha_fb_v2" },
          { name: "fe", id: eItem.emojiId, image_id: null, pack_sha: "sha_fe.png" },
        ],
        answered: [
          ["fe", eItem.emojiId, image(eItem.emojiId)],
          ["fb", b.id, image(bItem.emojiId)],
        ],
        removed: [c.id],
        items: [
          ["fa.png", "unchanged"],
          ["fb.png", "imported"],
          ["fd.png", "staged"],
          ["fe.png", "imported"],
        ],
        events: [
          { event_type: "emoji:imported", payload: { workspaceId: ws, emojis: result.emojis } },
          { event_type: "emoji:deleted", payload: { workspaceId: ws, emojiId: c.id, shortcode: "fc" } },
        ],
        images: { bBefore: false, bNow: true, c: false },
      })
    })

    test("should let only the uploader or an admin replace or remove an emoji", async () => {
      const ws = newWorkspaceId()
      const first = await importPack(ws, ["fa.png", "fb.png"])
      const [a, b] = first.emojis
      await pool.query(`UPDATE custom_emojis SET created_by = 'usr_other' WHERE workspace_id = $1`, [ws])
      const again = await readAgain(ws, [{ ...blob("fa.png"), sha: "sha_fa_v2" }])
      const request = {
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: again.import.id,
      }
      const replace = { items: [{ emojiId: again.items[0].emojiId, name: "fa" }] }

      expect({
        replace: await errorOf(confirm({ ...request, ...replace })),
        remove: await errorOf(confirm({ ...request, items: [], remove: [b.id] })),
        notOffered: await errorOf(confirm({ ...request, items: [], remove: [a.id], isAdmin: true })),
        untouched: await emojiRows(ws),
      }).toEqual({
        replace: { status: 403, code: "EMOJI_CHANGE_FORBIDDEN" },
        remove: { status: 403, code: "EMOJI_CHANGE_FORBIDDEN" },
        notOffered: { status: 409, code: "EMOJI_IMPORT_NOT_READY" },
        untouched: [
          { name: "fa", id: a.id, image_id: null, pack_sha: "sha_fa.png" },
          { name: "fb", id: b.id, image_id: null, pack_sha: "sha_fb.png" },
        ],
      })

      await confirm({ ...request, ...replace, remove: [b.id], isAdmin: true })
      expect(await emojiRows(ws)).toEqual([
        { name: "fa", id: a.id, image_id: again.items[0].emojiId, pack_sha: "sha_fa_v2" },
      ])
    })

    test("should refuse an older review's replace when a later one already replaced the image", async () => {
      const ws = newWorkspaceId()
      const [a] = (await importPack(ws, ["fa.png"])).emojis
      const older = await readAgain(ws, [{ ...blob("fa.png"), sha: "sha_fa_v2" }])
      const later = await readAgain(ws, [{ ...blob("fa.png"), sha: "sha_fa_v3" }])
      const replace = (review: typeof older) => ({
        workspaceId: ws,
        userId: USER,
        role: MEMBER,
        importId: review.import.id,
        items: [{ emojiId: review.items[0].emojiId, name: "fa" }],
      })
      await confirm(replace(later))

      expect({ older: await errorOf(confirm(replace(older))), rows: await emojiRows(ws) }).toEqual({
        older: { status: 409, code: "EMOJI_IMPORT_NOT_READY" },
        rows: [{ name: "fa", id: a.id, image_id: later.items[0].emojiId, pack_sha: "sha_fa_v3" }],
      })
    })
  })

  describe("removing a pack", () => {
    const PACK = "https://github.com/acme/emoji-pack/tree/main"
    const OTHER = "https://packs.example.com/dogs/pack.yaml"

    function removePack(ws: string, packUrl: string, actor: { userId?: string; isAdmin?: boolean } = {}) {
      return new CustomEmojiService({ pool, storage }).deletePack({
        workspaceId: ws,
        userId: actor.userId ?? USER,
        isAdmin: actor.isAdmin ?? false,
        packUrl,
      })
    }

    async function skips(ws: string) {
      const result = await pool.query<{ pack_url: string; pack_file: string }>(
        `SELECT pack_url, pack_file FROM emoji_pack_skips WHERE workspace_id = $1 ORDER BY pack_url, pack_file`,
        [ws]
      )
      return result.rows
    }

    test("should remove every emoji of the pack and forget its skipped files when the uploader removes it", async () => {
      const ws = newWorkspaceId()
      const first = await importPack(ws, ["fa.png", "fb.png", "fc.png"], ["fc.png"])
      const [a, b] = first.emojis
      await pool.query(
        `INSERT INTO custom_emojis (id, workspace_id, name, created_by, pack_source, pack_file)
         VALUES ($1, $2, 'dog', $3, $4::jsonb, 'dog.png')`,
        [`custom_emoji_dog_${ws}`, ws, USER, JSON.stringify({ kind: "url", url: OTHER })]
      )
      await pool.query(`INSERT INTO emoji_pack_skips (workspace_id, pack_url, pack_file) VALUES ($1, $2, 'cat.png')`, [
        ws,
        OTHER,
      ])
      await addCustomEmoji(ws, "by_hand")

      const removed = await removePack(ws, PACK)

      const events = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
        `SELECT event_type, payload FROM outbox
         WHERE payload->>'workspaceId' = $1 AND event_type = 'emoji:deleted' ORDER BY payload->>'shortcode'`,
        [ws]
      )
      expect({
        removed: [...removed].sort(),
        emoji: (await customEmoji(ws)).map((row) => row.name),
        skips: await skips(ws),
        images: [await stored(`emojis/${ws}/${a.id}.webp`), await stored(`emojis/${ws}/${b.id}.webp`)],
        events: events.rows,
      }).toEqual({
        removed: [a.id, b.id].sort(),
        emoji: ["by_hand", "dog"],
        skips: [{ pack_url: OTHER, pack_file: "cat.png" }],
        images: [false, false],
        events: [
          { event_type: "emoji:deleted", payload: { workspaceId: ws, emojiId: a.id, shortcode: "fa" } },
          { event_type: "emoji:deleted", payload: { workspaceId: ws, emojiId: b.id, shortcode: "fb" } },
        ],
      })
    })

    test("should refuse a member who uploaded only some of the pack and let an admin remove it", async () => {
      const ws = newWorkspaceId()
      const first = await importPack(ws, ["fa.png", "fb.png"])
      await pool.query(`UPDATE custom_emojis SET created_by = 'usr_other' WHERE id = $1`, [first.emojis[1].id])

      const refused = await errorOf(removePack(ws, PACK))
      const kept = (await customEmoji(ws)).map((row) => row.name)
      const removed = await removePack(ws, PACK, { userId: "usr_admin", isAdmin: true })

      expect({ refused, kept, removed: removed.length, after: await customEmoji(ws) }).toEqual({
        refused: { status: 403, code: "EMOJI_CHANGE_FORBIDDEN" },
        kept: ["fa", "fb"],
        removed: 2,
        after: [],
      })
    })
  })

  describe("sweep", () => {
    test("should remove old imports and the images nobody confirmed while keeping live emoji and recent imports", async () => {
      const ws = newWorkspaceId()
      const unconfirmed = await stagedImport(ws, ["u.png"])
      const confirmed = await stagedImport(ws, ["c.png"])
      await confirm({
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
