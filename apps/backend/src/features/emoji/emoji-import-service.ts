import type { Pool } from "pg"
import {
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  EMOJI_IMPORT_MAX_ITEMS,
  WORKSPACE_ROLE_SLUGS,
  getCustomEmojiUrl,
  type EmojiImport,
  type EmojiImportItem,
} from "@threahq/types"
import { withTransaction, type Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { customEmojiId, emojiImportId, queueId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import { JobQueues, QueueRepository, type EmojiImportStageJobData } from "../../lib/queue"
import type { StorageProvider } from "../../lib/storage/s3-client"
import {
  classifyGithubError,
  type GitHubClient,
  type GitHubErrorCode,
  type WorkspaceIntegrationService,
} from "../workspace-integrations"
import { CustomEmojiRepository } from "./custom-emoji-repository"
import { customEmojiStorageKey, isCustomEmojiName, limitReached, nameTaken, toCustomEmojiEntry } from "./custom-emoji"
import { processCustomEmojiImage } from "./custom-emoji-image"
import {
  EmojiImportItemRepository,
  EmojiImportRepository,
  type EmojiImportItemRecord,
  type EmojiImportRecord,
  type InsertEmojiImportItemParams,
} from "./emoji-import-repository"
import {
  assignImportNames,
  basename,
  isImportableImagePath,
  parseEmojiImportSource,
  type GithubImportSource,
} from "./emoji-import-source"
import { isValidShortcode } from "./emoji"

const MAX_REF_SEGMENTS = 5
const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000
const SWEEP_BATCH_SIZE = 100
/** The upload route's code for an oversized file, so both paths explain it the same way. */
const FILE_TOO_LARGE = "LIMIT_FILE_SIZE"

export const EmojiImportFailures = {
  SOURCE_NOT_FOUND: "EMOJI_IMPORT_SOURCE_NOT_FOUND",
  SOURCE_FORBIDDEN: "EMOJI_IMPORT_SOURCE_FORBIDDEN",
  RATE_LIMITED: "EMOJI_IMPORT_RATE_LIMITED",
  SOURCE_TOO_LARGE: "EMOJI_IMPORT_SOURCE_TOO_LARGE",
  EMPTY: "EMOJI_IMPORT_EMPTY",
  FAILED: "EMOJI_IMPORT_FAILED",
  FETCH_FAILED: "EMOJI_IMPORT_FETCH_FAILED",
} as const

/** Null: not an expected failure, so the read job retries. */
const GITHUB_FAILURES: Record<GitHubErrorCode, string | null> = {
  GITHUB_NOT_FOUND: EmojiImportFailures.SOURCE_NOT_FOUND,
  GITHUB_FORBIDDEN: EmojiImportFailures.SOURCE_FORBIDDEN,
  GITHUB_RATE_LIMITED: EmojiImportFailures.RATE_LIMITED,
  GITHUB_REQUEST_FAILED: null,
}

interface GitTreeEntry {
  path: string
  type: string
  sha: string
  size?: number
}

interface GitTree {
  tree: GitTreeEntry[]
  truncated: boolean
}

type ReadOutcome = { failure: string } | { source: GithubImportSource; files: GitTreeEntry[]; foundCount: number }

function importNotFound(): HttpError {
  return new HttpError("Emoji import not found", { status: 404, code: "EMOJI_IMPORT_NOT_FOUND" })
}

function notReady(): HttpError {
  return new HttpError("These emoji aren't ready to import", { status: 409, code: "EMOJI_IMPORT_NOT_READY" })
}

function toWireImport(record: EmojiImportRecord): EmojiImport {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    sourceUrl: record.sourceUrl,
    status: record.status,
    failureCode: record.failureCode,
    foundCount: record.foundCount,
    createdAt: record.createdAt.toISOString(),
  }
}

function toWireItem(record: EmojiImportItemRecord): EmojiImportItem {
  const hasImage = record.status === "staged" || record.status === "imported"
  return {
    emojiId: record.emojiId,
    importId: record.importId,
    position: record.position,
    sourceRef: record.sourceRef,
    name: record.name,
    status: record.status,
    failureCode: record.failureCode,
    imageUrl: hasImage ? getCustomEmojiUrl(record.workspaceId, record.emojiId) : null,
  }
}

async function announce(db: Querier, record: EmojiImportRecord, items: EmojiImportItemRecord[]): Promise<void> {
  await OutboxRepository.insert(db, "emoji_import:updated", {
    workspaceId: record.workspaceId,
    authorId: record.createdBy,
    import: toWireImport(record),
    items: items.map(toWireItem),
  })
}

/** Fails an import still `reading`, with its announcement; `db` must be a transaction. */
export async function failEmojiImport(
  db: Querier,
  workspaceId: string,
  importId: string,
  failureCode: string
): Promise<void> {
  const failed = await EmojiImportRepository.transition(db, workspaceId, importId, "reading", {
    status: "failed",
    failureCode,
  })
  if (failed) await announce(db, failed, [])
}

/** Fails an item still `pending`, with its announcement; `db` must be a transaction. */
export async function failEmojiImportItem(
  db: Querier,
  workspaceId: string,
  emojiId: string,
  failureCode: string
): Promise<void> {
  const failed = await EmojiImportItemRepository.transition(db, workspaceId, emojiId, "pending", {
    status: "failed",
    failureCode,
  })
  if (!failed) return
  const record = await EmojiImportRepository.findById(db, workspaceId, failed.importId)
  if (record) await announce(db, record, [failed])
}

export interface EmojiImportServiceDeps {
  pool: Pool
  storage: StorageProvider
  githubClients: Pick<WorkspaceIntegrationService, "getGithubClient">
}

export class EmojiImportService {
  private readonly pool: Pool
  private readonly storage: StorageProvider
  private readonly githubClients: Pick<WorkspaceIntegrationService, "getGithubClient">

  constructor({ pool, storage, githubClients }: EmojiImportServiceDeps) {
    this.pool = pool
    this.storage = storage
    this.githubClients = githubClients
  }

  async create(params: { workspaceId: string; userId: string; role: string; url: string }): Promise<EmojiImport> {
    const { workspaceId, userId, role, url } = params
    if (role === WORKSPACE_ROLE_SLUGS.GUEST) {
      throw new HttpError("Guests cannot add custom emoji", { status: 403, code: "FORBIDDEN" })
    }
    const source = parseEmojiImportSource(url)
    if (!source) {
      throw new HttpError("Only GitHub repository and folder links can be imported", {
        status: 400,
        code: "EMOJI_IMPORT_SOURCE_UNSUPPORTED",
      })
    }

    const record = await withTransaction(this.pool, async (client) => {
      const inserted = await EmojiImportRepository.insert(client, {
        id: emojiImportId(),
        workspaceId,
        createdBy: userId,
        sourceUrl: url.trim(),
        source,
      })
      const now = new Date()
      await QueueRepository.insert(client, {
        id: queueId(),
        queueName: JobQueues.EMOJI_IMPORT_READ,
        workspaceId,
        payload: { workspaceId, importId: inserted.id },
        processAfter: now,
        insertedAt: now,
      })
      return inserted
    })
    return toWireImport(record)
  }

  async get(params: {
    workspaceId: string
    userId: string
    importId: string
  }): Promise<{ import: EmojiImport; items: EmojiImportItem[] }> {
    const { workspaceId, userId, importId } = params
    const record = await EmojiImportRepository.findById(this.pool, workspaceId, importId)
    if (!record || record.createdBy !== userId) throw importNotFound()
    const items = await EmojiImportItemRepository.listByImport(this.pool, workspaceId, importId)
    return { import: toWireImport(record), items: items.map(toWireItem) }
  }

  async confirm(params: {
    workspaceId: string
    userId: string
    role: string
    importId: string
    items: { emojiId: string; name: string }[]
  }): Promise<{ import: EmojiImport; items: EmojiImportItem[] }> {
    const { workspaceId, userId, role, importId, items } = params
    if (role === WORKSPACE_ROLE_SLUGS.GUEST) {
      throw new HttpError("Guests cannot add custom emoji", { status: 403, code: "FORBIDDEN" })
    }
    if (items.some((item) => !isCustomEmojiName(item.name))) {
      throw new HttpError("Invalid emoji name", { status: 400, code: "EMOJI_NAME_INVALID" })
    }
    const names = new Set(items.map((item) => item.name))
    if (names.size !== items.length || items.some((item) => isValidShortcode(item.name))) throw nameTaken()

    return withTransaction(this.pool, async (client) => {
      await CustomEmojiRepository.lockWorkspace(client, workspaceId)
      const record = await EmojiImportRepository.findById(client, workspaceId, importId, { forUpdate: true })
      if (!record || record.createdBy !== userId) throw importNotFound()
      if (record.status !== "review") throw notReady()

      const emojiIds = items.map((item) => item.emojiId)
      const selected = await EmojiImportItemRepository.lockByIds(client, workspaceId, importId, emojiIds)
      if (selected.length !== items.length || selected.some((item) => item.status !== "staged")) throw notReady()
      if ((await CustomEmojiRepository.count(client, workspaceId)) + items.length > CUSTOM_EMOJI_MAX_PER_WORKSPACE) {
        throw limitReached()
      }

      const created = await CustomEmojiRepository.insertMany(
        client,
        workspaceId,
        items.map((item) => ({ id: item.emojiId, name: item.name, createdBy: userId }))
      )
      const createdIds = new Set(created.map((emoji) => emoji.id))
      const updated = await EmojiImportItemRepository.updateMany(
        client,
        workspaceId,
        importId,
        items.map((item) =>
          createdIds.has(item.emojiId)
            ? { emojiId: item.emojiId, name: item.name, status: "imported" as const, failureCode: null }
            : { emojiId: item.emojiId, name: item.name, status: "staged" as const, failureCode: "EMOJI_NAME_TAKEN" }
        )
      )

      if (created.length > 0) {
        await OutboxRepository.insert(client, "emoji:imported", {
          workspaceId,
          emojis: created.map(toCustomEmojiEntry),
        })
      }
      await announce(client, record, updated)

      const all = await EmojiImportItemRepository.listByImport(client, workspaceId, importId)
      return { import: toWireImport(record), items: all.map(toWireItem) }
    })
  }

  /** Lists the source into items and queues each one's staging; a no-op once the import has left `reading`. */
  async read(workspaceId: string, importId: string): Promise<void> {
    const record = await EmojiImportRepository.findById(this.pool, workspaceId, importId)
    if (!record || record.status !== "reading") return

    const outcome = await this.listSource(workspaceId, record.source)
    if ("failure" in outcome) {
      await withTransaction(this.pool, (client) => failEmojiImport(client, workspaceId, importId, outcome.failure))
      return
    }

    const existing = await CustomEmojiRepository.list(this.pool, workspaceId)
    const existingNames = new Set(existing.map((emoji) => emoji.name))
    const names = assignImportNames(
      outcome.files.map((file) => basename(file.path)),
      (name) => isValidShortcode(name) || existingNames.has(name)
    )
    const items: InsertEmojiImportItemParams[] = outcome.files.map((file, position) => {
      const tooLarge = (file.size ?? 0) > CUSTOM_EMOJI_MAX_FILE_BYTES
      return {
        emojiId: customEmojiId(),
        position,
        sourceRef: file.path,
        sourceSha: file.sha,
        name: names[position],
        status: tooLarge ? "failed" : "pending",
        failureCode: tooLarge ? FILE_TOO_LARGE : null,
      }
    })

    await withTransaction(this.pool, async (client) => {
      const reviewed = await EmojiImportRepository.transition(client, workspaceId, importId, "reading", {
        status: "review",
        foundCount: outcome.foundCount,
        source: outcome.source,
      })
      if (!reviewed) return
      const inserted = await EmojiImportItemRepository.insertMany(client, workspaceId, importId, items)
      await announce(client, reviewed, inserted)
      const now = new Date()
      await QueueRepository.batchInsert(
        client,
        inserted
          .filter((item) => item.status === "pending")
          .map((item) => {
            const payload: EmojiImportStageJobData = { workspaceId, importId, emojiId: item.emojiId }
            return {
              id: queueId(),
              queueName: JobQueues.EMOJI_IMPORT_STAGE,
              workspaceId,
              payload,
              processAfter: now,
              insertedAt: now,
            }
          })
      )
    })
  }

  /** Downloads, converts and stores one item's image under its emoji id; a no-op unless the item is `pending`. */
  async stage(workspaceId: string, emojiId: string): Promise<void> {
    const item = await EmojiImportItemRepository.findById(this.pool, workspaceId, emojiId)
    if (!item || item.status !== "pending" || !item.sourceSha) return
    const record = await EmojiImportRepository.findById(this.pool, workspaceId, item.importId)
    if (!record) return

    const client = await this.githubClient(workspaceId, record.source)
    if (!client) throw new Error("No GitHub client available for the emoji import")

    let blob: { content: string; encoding: string }
    try {
      blob = await client.request("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
        owner: record.source.owner,
        repo: record.source.repo,
        file_sha: item.sourceSha,
      })
    } catch (error) {
      if (classifyGithubError(error) !== "GITHUB_NOT_FOUND") throw error
      await withTransaction(this.pool, (db) =>
        failEmojiImportItem(db, workspaceId, emojiId, EmojiImportFailures.FETCH_FAILED)
      )
      return
    }

    let image: Buffer
    try {
      image = await processCustomEmojiImage(Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8"))
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      const code = error.code ?? EmojiImportFailures.FETCH_FAILED
      await withTransaction(this.pool, (db) => failEmojiImportItem(db, workspaceId, emojiId, code))
      return
    }
    await this.storage.putObject(customEmojiStorageKey(workspaceId, emojiId), image, "image/webp")

    await withTransaction(this.pool, async (db) => {
      const staged = await EmojiImportItemRepository.transition(db, workspaceId, emojiId, "pending", {
        status: "staged",
        failureCode: null,
      })
      if (!staged) return
      const current = await EmojiImportRepository.findById(db, workspaceId, staged.importId)
      if (current) await announce(db, current, [staged])
    })
  }

  /** Removes imports past their day, and the stored images of every item that never became an emoji. */
  async sweep(now: Date = new Date()): Promise<void> {
    const before = new Date(now.getTime() - SWEEP_AFTER_MS)
    for (;;) {
      const { deletedImports, orphanKeys } = await withTransaction(this.pool, async (client) => {
        const imports = await EmojiImportRepository.deleteCreatedBefore(client, before, SWEEP_BATCH_SIZE)
        const items = await EmojiImportItemRepository.deleteByImports(client, imports)
        return {
          deletedImports: imports.length,
          orphanKeys: items
            .filter((item) => item.status !== "imported")
            .map((item) => customEmojiStorageKey(item.workspaceId, item.emojiId)),
        }
      })
      await Promise.all(orphanKeys.map((key) => this.deleteObject(key)))
      if (deletedImports < SWEEP_BATCH_SIZE) return
    }
  }

  private async listSource(workspaceId: string, source: GithubImportSource): Promise<ReadOutcome> {
    const client = await this.githubClient(workspaceId, source)
    if (!client) return { failure: EmojiImportFailures.RATE_LIMITED }

    let resolved: { ref: string; path: string; tree: GitTree } | null
    try {
      resolved = await resolveTree(client, source)
    } catch (error) {
      const failure = GITHUB_FAILURES[classifyGithubError(error)]
      if (!failure) throw error
      return { failure }
    }
    if (!resolved) return { failure: EmojiImportFailures.SOURCE_NOT_FOUND }
    if (resolved.tree.truncated) return { failure: EmojiImportFailures.SOURCE_TOO_LARGE }

    const prefix = resolved.path ? `${resolved.path}/` : ""
    const files = resolved.tree.tree
      .filter((entry) => entry.type === "blob" && entry.path.startsWith(prefix) && isImportableImagePath(entry.path))
      .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)))
    if (files.length === 0) return { failure: EmojiImportFailures.EMPTY }
    return {
      source: { ...source, ref: resolved.ref, path: resolved.path },
      files: files.slice(0, EMOJI_IMPORT_MAX_ITEMS),
      foundCount: files.length,
    }
  }

  private githubClient(workspaceId: string, source: GithubImportSource): Promise<GitHubClient | null> {
    return this.githubClients.getGithubClient(workspaceId, {
      repoOwner: source.owner,
      allowUnauthenticatedFallback: true,
    })
  }

  private async deleteObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key)
    } catch (error) {
      logger.warn({ error, key }, "Failed to delete emoji import image from storage")
    }
  }
}

/**
 * The tree the source names. A `/tree/` link's ref may hold slashes, so each split of its first segments is
 * tried as the ref until one exists; null when none does.
 */
async function resolveTree(
  client: GitHubClient,
  source: GithubImportSource
): Promise<{ ref: string; path: string; tree: GitTree } | null> {
  const { owner, repo } = source
  const getTree = (ref: string) =>
    client.request<GitTree>("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
      owner,
      repo,
      tree_sha: ref,
      recursive: "1",
    })

  if (!source.refAndPath) {
    const repository = await client.request<{ default_branch: string }>("GET /repos/{owner}/{repo}", { owner, repo })
    return { ref: repository.default_branch, path: "", tree: await getTree(repository.default_branch) }
  }

  const segments = source.refAndPath.split("/").filter(Boolean)
  for (let split = 1; split <= Math.min(segments.length, MAX_REF_SEGMENTS); split++) {
    const ref = segments.slice(0, split).join("/")
    try {
      return { ref, path: segments.slice(split).join("/"), tree: await getTree(ref) }
    } catch (error) {
      if (classifyGithubError(error) !== "GITHUB_NOT_FOUND") throw error
    }
  }
  return null
}
