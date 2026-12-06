import { createHash } from "node:crypto"
import type { Pool } from "pg"
import type { GuardedRead, GuardedReader } from "@threahq/agent-runtime"
import {
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  EMOJI_IMPORT_FAILURES,
  EMOJI_IMPORT_MAX_ITEMS,
  EMOJI_NAME_TAKEN_CODE,
  emojiNameFromFilename,
  emojiNameFromText,
  getCustomEmojiUrl,
  type EmojiEntry,
  type EmojiImport,
  type EmojiImportItem,
} from "@threahq/types"
import { withTransaction, type Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { customEmojiId, emojiImportId, queueId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import { QueueRepository } from "@threahq/backend-common"
import { JobQueues, type EmojiImportStageJobData } from "../../lib/queue"
import type { StorageProvider } from "../../lib/storage/s3-client"
import {
  classifyGithubError,
  type GitHubClient,
  type GitHubErrorCode,
  type WorkspaceIntegrationService,
} from "../workspace-integrations"
import { CustomEmojiRepository, EmojiPackSkipRepository, type CustomEmoji } from "./custom-emoji-repository"
import {
  assertCanAddEmoji,
  assertCanChangeEmoji,
  customEmojiStorageKey,
  deleteCustomEmojiImages,
  isCustomEmojiName,
  limitReached,
  nameInvalid,
  nameTaken,
  toCustomEmojiEntry,
  toEmojiPack,
} from "./custom-emoji"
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
  dirname,
  isImportableImagePath,
  parseEmojiImportSource,
  toEmojiPackSource,
  type EmojiImportSource,
  type GithubImportSource,
  type UrlImportSource,
} from "./emoji-import-source"
import {
  EMOJI_MANIFEST_MAX_BYTES,
  FOLDER_MANIFEST_NAMES,
  parseEmojiManifest,
  resolveManifestSrc,
  type ManifestBase,
  type ManifestEntry,
} from "./emoji-import-manifest"
import { isValidShortcode } from "./emoji"

const MAX_REF_SEGMENTS = 5
const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000
const SWEEP_BATCH_SIZE = 100
/** Bounds one request so a slow host fails the attempt and the queue retries it, rather than holding a slot. */
const FETCH_TIMEOUT_MS = 30_000
const MANIFEST_ACCEPT = "application/json, application/yaml, text/yaml, text/plain;q=0.9, */*;q=0.5"
const IMAGE_ACCEPT = "image/png, image/jpeg, image/gif, image/webp, image/*;q=0.8"
/** The upload route's code for an oversized file, so both paths explain it the same way. */
const FILE_TOO_LARGE = "LIMIT_FILE_SIZE"

/** Null: not an expected failure, so the read job retries. */
const GITHUB_FAILURES: Record<GitHubErrorCode, string | null> = {
  GITHUB_NOT_FOUND: EMOJI_IMPORT_FAILURES.SOURCE_NOT_FOUND,
  GITHUB_FORBIDDEN: EMOJI_IMPORT_FAILURES.SOURCE_FORBIDDEN,
  GITHUB_RATE_LIMITED: EMOJI_IMPORT_FAILURES.RATE_LIMITED,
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

/** One image the source names. `nameFrom` is the emoji name its file name or its manifest gives it. */
interface Candidate {
  sourceRef: string
  nameFrom: string
  sourceSha: string | null
  sourceUrl: string | null
  failureCode: string | null
}

type Failure = { failure: string }
/** `candidates` is every image the source names, however many. */
type ReadOutcome = Failure | { source: EmojiImportSource; candidates: Candidate[] }

class ExpectedFailure extends Error {
  constructor(readonly failure: string) {
    super(failure)
  }
}

function blobCandidate(entry: GitTreeEntry, nameFrom: string): Candidate {
  const tooLarge = (entry.size ?? 0) > CUSTOM_EMOJI_MAX_FILE_BYTES
  return {
    sourceRef: entry.path,
    nameFrom,
    sourceSha: entry.sha,
    sourceUrl: null,
    failureCode: tooLarge ? FILE_TOO_LARGE : null,
  }
}

/** Each kept entry as a candidate; a location the import never requests, or a missing file, fails its item. */
function manifestCandidates(
  entries: ManifestEntry[],
  base: ManifestBase,
  blobs: Map<string, GitTreeEntry>
): Candidate[] {
  return entries.map((entry) => {
    const target = resolveManifestSrc(entry.src, base)
    const nameFrom = emojiNameFromText(entry.name)
    const failed = (sourceRef: string, failureCode: string): Candidate => ({
      sourceRef,
      nameFrom,
      sourceSha: null,
      sourceUrl: null,
      failureCode,
    })
    if (target.kind === "refused") return failed(entry.src, EMOJI_IMPORT_FAILURES.FETCH_BLOCKED)
    if (target.kind === "url") {
      return { sourceRef: target.url, nameFrom, sourceSha: null, sourceUrl: target.url, failureCode: null }
    }
    const blob = target.paths.map((path) => blobs.get(path)).find((found) => found !== undefined)
    return blob ? blobCandidate(blob, nameFrom) : failed(target.paths[0], EMOJI_IMPORT_FAILURES.FETCH_FAILED)
  })
}

function parseManifestOrFail(bytes: Buffer, filename: string): ManifestEntry[] {
  const entries = parseEmojiManifest(new TextDecoder().decode(bytes), filename)
  if (!entries) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.MANIFEST_INVALID)
  if (entries.length === 0) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.EMPTY)
  return entries
}

/**
 * What a read of the pack leaves to decide. Each file is held against the emoji imported from it before: the same
 * content asks nothing (`unchanged`), other content offers to replace that emoji's image under its name, and a
 * file no emoji holds is a new emoji. `gone` is the pack's emoji whose file is no longer listed.
 */
function planItems(
  candidates: Candidate[],
  held: CustomEmoji[],
  skipped: ReadonlySet<string>,
  isTaken: (name: string) => boolean
): { items: InsertEmojiImportItemParams[]; gone: CustomEmoji[] } {
  const holders = new Map<string, CustomEmoji[]>()
  for (const emoji of held) {
    if (emoji.packFile) holders.set(emoji.packFile, [...(holders.get(emoji.packFile) ?? []), emoji])
  }

  const files = candidates.map((candidate) => {
    const holder = holders.get(candidate.sourceRef)?.shift() ?? null
    const unchanged = holder !== null && candidate.sourceSha !== null && candidate.sourceSha === holder.packSha
    return { candidate, holder, unchanged, skippedBefore: holder === null && skipped.has(candidate.sourceRef) }
  })
  // The limit is on what there is to decide, so a file that asks nothing never crowds out one that does. Nor does
  // an emoji's file from a source without content ids: it says whether it changed only once it is downloaded, and
  // counting it would let a pack's own emoji hide its new files for good. Under the limit an emoji's changed file
  // comes before a new one, and a new one before a file passed over already.
  type PackFile = (typeof files)[number]
  const uncounted = (file: PackFile) => file.unchanged || (file.holder !== null && file.candidate.sourceSha === null)
  const rank = (file: PackFile) => (file.holder ? 0 : 1) + (file.skippedBefore ? 1 : 0)
  const decided = new Set(
    files
      .filter((file) => !uncounted(file))
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, EMOJI_IMPORT_MAX_ITEMS)
  )
  const kept = files.filter((file) => uncounted(file) || decided.has(file))

  const names = assignImportNames(
    kept.filter((file) => !file.holder).map((file) => file.candidate.nameFrom),
    isTaken
  )
  let named = 0
  const items = kept.map(({ candidate, holder, unchanged, skippedBefore }, position): InsertEmojiImportItemParams => {
    const failureCode = unchanged ? null : candidate.failureCode
    let status: InsertEmojiImportItemParams["status"] = failureCode ? "failed" : "pending"
    if (unchanged) status = "unchanged"
    return {
      emojiId: customEmojiId(),
      position,
      sourceRef: candidate.sourceRef,
      sourceSha: candidate.sourceSha,
      sourceUrl: candidate.sourceUrl,
      name: holder ? holder.name : names[named++],
      status,
      failureCode,
      replacesEmojiId: holder?.id ?? null,
      replacesImageId: holder?.imageId ?? null,
      skippedBefore,
    }
  })
  return { items, gone: [...holders.values()].flat() }
}

/** The id git gives a file's content, as a tree lists it. */
function gitBlobSha(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")
}

/** A status a retry will not change; anything else (429, 5xx) is worth another attempt. */
function isFinalStatus(status: number | null): boolean {
  return status === null || (status >= 400 && status < 500 && status !== 408 && status !== 429)
}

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
    goneEmojiIds: record.goneEmojiIds,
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
    replacesEmojiId: record.replacesEmojiId,
    skippedBefore: record.skippedBefore,
  }
}

/** The link a read import's emoji share: what tells one pack from another. */
function packUrl(record: EmojiImportRecord): string {
  return toEmojiPack(toEmojiPackSource(record.source)).url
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
  await settlePendingItem(db, workspaceId, emojiId, { status: "failed", failureCode })
}

async function settlePendingItem(
  db: Querier,
  workspaceId: string,
  emojiId: string,
  patch: { status: "failed" | "staged" | "unchanged"; failureCode: string | null; sourceSha?: string }
): Promise<void> {
  const settled = await EmojiImportItemRepository.transition(db, workspaceId, emojiId, "pending", patch)
  if (!settled) return
  const record = await EmojiImportRepository.findById(db, workspaceId, settled.importId)
  if (record) await announce(db, record, [settled])
}

export interface EmojiImportServiceDeps {
  pool: Pool
  storage: StorageProvider
  githubClients: Pick<WorkspaceIntegrationService, "getGithubClient">
  /** Every request the GitHub client does not make goes through this guard. */
  guardedReader: GuardedReader
}

export class EmojiImportService {
  private readonly pool: Pool
  private readonly storage: StorageProvider
  private readonly githubClients: Pick<WorkspaceIntegrationService, "getGithubClient">
  private readonly guardedReader: GuardedReader

  constructor({ pool, storage, githubClients, guardedReader }: EmojiImportServiceDeps) {
    this.pool = pool
    this.storage = storage
    this.githubClients = githubClients
    this.guardedReader = guardedReader
  }

  async create(params: { workspaceId: string; userId: string; role: string; url: string }): Promise<EmojiImport> {
    const { workspaceId, userId, role, url } = params
    assertCanAddEmoji(role)
    const source = parseEmojiImportSource(url)
    if (!source) {
      throw new HttpError("Only GitHub repositories, folders and manifest links can be imported", {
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
    // Items are inserted by the transaction that moves the import to review; read for an earlier status, they
    // would come from a later snapshot than the import beside them.
    const items =
      record.status === "review" ? await EmojiImportItemRepository.listByImport(this.pool, workspaceId, importId) : []
    return { import: toWireImport(record), items: items.map(toWireItem) }
  }

  /**
   * Adds the items that are new files, replaces the image of each emoji an item's file changed, and removes the
   * `remove` emoji, which the import must have listed as gone from the pack.
   */
  async confirm(params: {
    workspaceId: string
    userId: string
    role: string
    isAdmin: boolean
    importId: string
    items: { emojiId: string; name: string }[]
    remove: string[]
  }): Promise<{ import: EmojiImport; items: EmojiImportItem[]; emojis: EmojiEntry[]; removedEmojiIds: string[] }> {
    const { workspaceId, userId, role, isAdmin, importId, items, remove } = params
    assertCanAddEmoji(role)
    if (items.some((item) => !isCustomEmojiName(item.name))) throw nameInvalid()
    const names = new Set(items.map((item) => item.name))
    if (names.size !== items.length) throw nameTaken()

    const { staleImageIds, ...confirmed } = await withTransaction(this.pool, async (client) => {
      await CustomEmojiRepository.lockWorkspace(client, workspaceId)
      const record = await EmojiImportRepository.findById(client, workspaceId, importId, { forUpdate: true })
      if (!record || record.createdBy !== userId) throw importNotFound()
      if (record.status !== "review" || remove.some((id) => !record.goneEmojiIds.includes(id))) throw notReady()

      const emojiIds = items.map((item) => item.emojiId)
      const selected = await EmojiImportItemRepository.lockByIds(client, workspaceId, importId, emojiIds)
      if (selected.length !== items.length || selected.some((item) => item.status !== "staged")) throw notReady()
      const files = new Map(selected.map((item) => [item.emojiId, item]))
      const adding = items.filter((item) => !files.get(item.emojiId)!.replacesEmojiId)
      if (adding.some((item) => isValidShortcode(item.name))) throw nameTaken()

      const held = new Map(
        (
          await CustomEmojiRepository.lockByIds(client, workspaceId, [
            ...selected.flatMap((item) => item.replacesEmojiId ?? []),
            ...remove,
          ])
        ).map((emoji) => [emoji.id, emoji])
      )
      for (const emoji of held.values()) assertCanChangeEmoji(emoji, { userId, isAdmin })
      // An emoji removed or given another image since the pack was read leaves its item nothing to replace.
      const replacing = selected.filter((item) => item.replacesEmojiId)
      if (replacing.some((item) => held.get(item.replacesEmojiId!)?.imageId !== item.replacesImageId)) {
        throw notReady()
      }

      const pack = packUrl(record)
      // Removed first, so what goes makes room, and frees its name, for what is added.
      const removed = await CustomEmojiRepository.deleteMany(client, workspaceId, remove)
      const created = await CustomEmojiRepository.insertPack(
        client,
        workspaceId,
        toEmojiPackSource(record.source),
        adding.map((item) => {
          const file = files.get(item.emojiId)!
          return {
            id: item.emojiId,
            name: item.name,
            createdBy: userId,
            packFile: file.sourceRef,
            packSha: file.sourceSha,
          }
        })
      )
      // Counted after the insert, so a row refused for its name takes no room; throwing rolls every row back.
      if ((await CustomEmojiRepository.count(client, workspaceId)) > CUSTOM_EMOJI_MAX_PER_WORKSPACE) {
        throw limitReached()
      }
      const replaced = await CustomEmojiRepository.replaceImages(
        client,
        workspaceId,
        replacing.map((item) => ({ id: item.replacesEmojiId!, imageId: item.emojiId, packSha: item.sourceSha }))
      )

      const landed = new Set([...created.map((emoji) => emoji.id), ...replacing.map((item) => item.emojiId)])
      const updated = await EmojiImportItemRepository.updateMany(
        client,
        workspaceId,
        importId,
        items.map((item) =>
          landed.has(item.emojiId)
            ? { emojiId: item.emojiId, name: item.name, status: "imported" as const, failureCode: null }
            : { emojiId: item.emojiId, name: item.name, status: "staged" as const, failureCode: EMOJI_NAME_TAKEN_CODE }
        )
      )

      const all = await EmojiImportItemRepository.listByImport(client, workspaceId, importId)
      // A new file this confirm left out was passed over on purpose; a file it added no longer is.
      const sent = new Set(emojiIds)
      const leftOut = all.filter(
        (item) =>
          !item.replacesEmojiId && !sent.has(item.emojiId) && (item.status === "staged" || item.status === "pending")
      )
      await EmojiPackSkipRepository.insertMany(
        client,
        workspaceId,
        pack,
        leftOut.map((item) => item.sourceRef)
      )
      await EmojiPackSkipRepository.deleteMany(
        client,
        workspaceId,
        pack,
        created.flatMap((emoji) => emoji.packFile ?? [])
      )

      const emojis = [...created, ...replaced].map(toCustomEmojiEntry)
      if (emojis.length > 0) await OutboxRepository.insert(client, "emoji:imported", { workspaceId, emojis })
      await OutboxRepository.insertMany(
        client,
        removed.map((emoji) => ({
          eventType: "emoji:deleted" as const,
          payload: { workspaceId, emojiId: emoji.id, shortcode: emoji.name },
        }))
      )
      await announce(client, record, updated)

      return {
        import: toWireImport(record),
        items: all.map(toWireItem),
        emojis,
        removedEmojiIds: removed.map((emoji) => emoji.id),
        staleImageIds: [
          ...replaced.map((emoji) => held.get(emoji.id)!.imageId),
          ...removed.map((emoji) => emoji.imageId),
        ],
      }
    })
    await deleteCustomEmojiImages(
      this.storage,
      staleImageIds.map((imageId) => customEmojiStorageKey(workspaceId, imageId))
    )
    return confirmed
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

    const pack = packUrl({ ...record, source: outcome.source })
    const [existing, skipped] = await Promise.all([
      CustomEmojiRepository.list(this.pool, workspaceId),
      EmojiPackSkipRepository.listFiles(this.pool, workspaceId, pack),
    ])
    const existingNames = new Set(existing.map((emoji) => emoji.name))
    const { items, gone } = planItems(
      outcome.candidates,
      existing.filter((emoji) => emoji.packSource !== null && toEmojiPack(emoji.packSource).url === pack),
      new Set(skipped),
      (name) => isValidShortcode(name) || existingNames.has(name)
    )

    await withTransaction(this.pool, async (client) => {
      const reviewed = await EmojiImportRepository.transition(client, workspaceId, importId, "reading", {
        status: "review",
        foundCount: outcome.candidates.length,
        source: outcome.source,
        goneEmojiIds: gone.map((emoji) => emoji.id),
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
    if (!item || item.status !== "pending") return
    const record = await EmojiImportRepository.findById(this.pool, workspaceId, item.importId)
    if (!record) return

    const download = await this.download(workspaceId, record.source, item)
    if ("failure" in download) {
      await withTransaction(this.pool, (db) => failEmojiImportItem(db, workspaceId, emojiId, download.failure))
      return
    }

    const sha = item.sourceSha ?? gitBlobSha(download.bytes)
    // A source that lists no content ids says what a file holds only once it is downloaded.
    if (item.replacesEmojiId && !item.sourceSha) {
      const holder = await CustomEmojiRepository.findById(this.pool, workspaceId, item.replacesEmojiId)
      if (holder?.packSha === sha) {
        await withTransaction(this.pool, (db) =>
          settlePendingItem(db, workspaceId, emojiId, { status: "unchanged", failureCode: null })
        )
        return
      }
    }

    let image: Buffer
    try {
      image = await processCustomEmojiImage(download.bytes)
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      const code = error.code ?? EMOJI_IMPORT_FAILURES.FETCH_FAILED
      await withTransaction(this.pool, (db) => failEmojiImportItem(db, workspaceId, emojiId, code))
      return
    }
    await this.storage.putObject(customEmojiStorageKey(workspaceId, emojiId), image, "image/webp")

    await withTransaction(this.pool, (db) =>
      settlePendingItem(db, workspaceId, emojiId, { status: "staged", failureCode: null, sourceSha: sha })
    )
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
      await deleteCustomEmojiImages(this.storage, orphanKeys)
      if (deletedImports < SWEEP_BATCH_SIZE) return
    }
  }

  private async listSource(workspaceId: string, source: EmojiImportSource): Promise<ReadOutcome> {
    try {
      return source.kind === "url" ? await this.listUrl(source) : await this.listRepository(workspaceId, source)
    } catch (error) {
      if (error instanceof ExpectedFailure) return { failure: error.failure }
      throw error
    }
  }

  /** A link to one image lists that image, fetched later when it stages; any other link reads as a manifest. */
  private async listUrl(source: UrlImportSource): Promise<ReadOutcome> {
    const path = new URL(source.url).pathname
    if (isImportableImagePath(path)) {
      return {
        source,
        candidates: [
          {
            sourceRef: source.url,
            nameFrom: emojiNameFromFilename(decodedOrAsIs(basename(path))),
            sourceSha: null,
            sourceUrl: source.url,
            failureCode: null,
          },
        ],
      }
    }
    const read = await this.guardedReader(source.url, {
      accept: MANIFEST_ACCEPT,
      maxBytes: EMOJI_MANIFEST_MAX_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
    })
    if (read.kind !== "ok") throw new ExpectedFailure(manifestReadFailure(read))
    const entries = parseManifestOrFail(read.bytes, basename(new URL(read.url).pathname))
    return { source, candidates: manifestCandidates(entries, { kind: "url", url: read.url }, new Map()) }
  }

  private async listRepository(workspaceId: string, source: GithubImportSource): Promise<ReadOutcome> {
    const client = await this.githubClient(workspaceId, source)
    if (!client) return { failure: EMOJI_IMPORT_FAILURES.RATE_LIMITED }
    try {
      return await readRepository(client, source)
    } catch (error) {
      if (error instanceof ExpectedFailure) throw error
      const failure = GITHUB_FAILURES[classifyGithubError(error)]
      if (!failure) throw error
      return { failure }
    }
  }

  private async download(
    workspaceId: string,
    source: EmojiImportSource,
    item: EmojiImportItemRecord
  ): Promise<Failure | { bytes: Buffer }> {
    if (item.sourceUrl) return this.downloadUrl(item.sourceUrl)
    if (!item.sourceSha || source.kind === "url" || !source.ref) {
      throw new Error("Emoji import item has no image location")
    }
    const client = await this.githubClient(workspaceId, source)
    if (!client) throw new Error("No GitHub client available for the emoji import")

    const raw = client.publicRawFileUrl(source.owner, source.repo, source.ref, item.sourceRef)
    if (raw) {
      const read = await this.downloadUrl(raw)
      // The raw host serves the branch by name from a cache of minutes, so it can answer with an older or newer
      // file, or none; whenever it is not the blob that was listed, that blob is fetched by its id instead.
      if ("bytes" in read && gitBlobSha(read.bytes) === item.sourceSha) return read
    }
    try {
      return { bytes: decodeBlob(await getBlob(client, source, item.sourceSha)) }
    } catch (error) {
      if (classifyGithubError(error) !== "GITHUB_NOT_FOUND") throw error
      return { failure: EMOJI_IMPORT_FAILURES.FETCH_FAILED }
    }
  }

  private async downloadUrl(url: string): Promise<Failure | { bytes: Buffer }> {
    const read = await this.guardedReader(url, {
      accept: IMAGE_ACCEPT,
      maxBytes: CUSTOM_EMOJI_MAX_FILE_BYTES,
      timeoutMs: FETCH_TIMEOUT_MS,
    })
    switch (read.kind) {
      case "ok":
        return { bytes: read.bytes }
      case "refused":
        return { failure: EMOJI_IMPORT_FAILURES.FETCH_BLOCKED }
      case "too_large":
        return { failure: FILE_TOO_LARGE }
      case "failed":
        if (!isFinalStatus(read.status)) throw new Error(`Emoji image request answered ${read.status}`)
        return { failure: EMOJI_IMPORT_FAILURES.FETCH_FAILED }
    }
  }

  private githubClient(workspaceId: string, source: GithubImportSource): Promise<GitHubClient | null> {
    return this.githubClients.getGithubClient(workspaceId, {
      repoOwner: source.owner,
      allowUnauthenticatedFallback: true,
    })
  }
}

/** A URL's file name as written, when its percent-encoding does not decode. */
function decodedOrAsIs(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function manifestReadFailure(read: Exclude<GuardedRead, { kind: "ok" }>): string {
  switch (read.kind) {
    case "refused":
      return EMOJI_IMPORT_FAILURES.SOURCE_BLOCKED
    case "too_large":
      return EMOJI_IMPORT_FAILURES.SOURCE_TOO_LARGE
    case "failed":
      if (read.status === 401 || read.status === 403) return EMOJI_IMPORT_FAILURES.SOURCE_FORBIDDEN
      if (!isFinalStatus(read.status)) throw new Error(`Emoji manifest request answered ${read.status}`)
      return EMOJI_IMPORT_FAILURES.SOURCE_NOT_FOUND
  }
}

function getBlob(client: GitHubClient, source: GithubImportSource, sha: string) {
  return client.request<{ content: string; encoding: string }>("GET /repos/{owner}/{repo}/git/blobs/{file_sha}", {
    owner: source.owner,
    repo: source.repo,
    file_sha: sha,
  })
}

function decodeBlob(blob: { content: string; encoding: string }): Buffer {
  return Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8")
}

/**
 * A folder's images, the one image a file link names, or the entries of the manifest a folder holds or a file
 * link names. `pack.json` or `emoji.txt` directly in a folder makes it a manifest folder.
 */
async function readRepository(client: GitHubClient, source: GithubImportSource): Promise<ReadOutcome> {
  const resolved = await resolveTree(client, source)
  if (!resolved) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.SOURCE_NOT_FOUND)
  if (resolved.tree.truncated) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.SOURCE_TOO_LARGE)

  const blobs = new Map(
    resolved.tree.tree.filter((entry) => entry.type === "blob").map((entry) => [entry.path, entry] as const)
  )
  const listed: GithubImportSource = { ...source, ref: resolved.ref, path: resolved.path }
  const file = source.kind === "github_file" ? blobs.get(resolved.path) : undefined
  if (file && isImportableImagePath(file.path)) {
    return { source: listed, candidates: [blobCandidate(file, emojiNameFromFilename(basename(file.path)))] }
  }
  const prefix = resolved.path ? `${resolved.path}/` : ""
  const manifest =
    source.kind === "github_file"
      ? blobs.get(resolved.path)
      : FOLDER_MANIFEST_NAMES.map((name) => blobs.get(`${prefix}${name}`)).find((entry) => entry !== undefined)

  if (manifest) {
    if ((manifest.size ?? 0) > EMOJI_MANIFEST_MAX_BYTES)
      throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.SOURCE_TOO_LARGE)
    const bytes = decodeBlob(await getBlob(client, source, manifest.sha))
    if (bytes.length > EMOJI_MANIFEST_MAX_BYTES) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.SOURCE_TOO_LARGE)
    const entries = parseManifestOrFail(bytes, basename(manifest.path))
    const dir = source.kind === "github_file" ? dirname(resolved.path) : resolved.path
    return { source: listed, candidates: manifestCandidates(entries, { kind: "repo", dir }, blobs) }
  }
  if (source.kind === "github_file") throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.SOURCE_NOT_FOUND)

  const files = [...blobs.values()]
    .filter((entry) => entry.path.startsWith(prefix) && isImportableImagePath(entry.path))
    .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)))
  if (files.length === 0) throw new ExpectedFailure(EMOJI_IMPORT_FAILURES.EMPTY)
  return {
    source: listed,
    candidates: files.map((file) => blobCandidate(file, emojiNameFromFilename(basename(file.path)))),
  }
}

/**
 * The tree the source names. A `/tree/` or `/blob/` link's ref may hold slashes, so each split of its first
 * segments is tried as the ref until one exists; null when none does.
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
