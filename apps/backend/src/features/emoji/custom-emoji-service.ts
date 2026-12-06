import type { Readable } from "node:stream"
import type { Pool } from "pg"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE } from "@threahq/types"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { customEmojiId } from "../../lib/id"
import { OutboxRepository } from "../../lib/outbox"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { CustomEmojiRepository, EmojiPackSkipRepository } from "./custom-emoji-repository"
import {
  assertCanAddEmoji,
  assertCanChangeEmoji,
  customEmojiStorageKey,
  deleteCustomEmojiImage,
  deleteCustomEmojiImages,
  isCustomEmojiName,
  limitReached,
  listCustomEmojiEntries,
  nameInvalid,
  nameTaken,
  toCustomEmojiEntry,
  toEmojiPack,
} from "./custom-emoji"
import { processCustomEmojiImage } from "./custom-emoji-image"
import { isValidShortcode, type EmojiEntry } from "./emoji"

const SERVE_FILE_PATTERN = /^(custom_emoji_[0-9a-z]+)\.webp$/i

function notFound(): HttpError {
  return new HttpError("Emoji not found", { status: 404, code: "NOT_FOUND" })
}

export class CustomEmojiService {
  private pool: Pool
  private storage: StorageProvider

  constructor({ pool, storage }: { pool: Pool; storage: StorageProvider }) {
    this.pool = pool
    this.storage = storage
  }

  list(workspaceId: string): Promise<EmojiEntry[]> {
    return listCustomEmojiEntries(this.pool, workspaceId)
  }

  async create(params: {
    workspaceId: string
    userId: string
    role: string
    name: string
    buffer: Buffer
  }): Promise<EmojiEntry> {
    const { workspaceId, userId, role, name, buffer } = params
    assertCanAddEmoji(role)
    if (!isCustomEmojiName(name)) throw nameInvalid()
    if (isValidShortcode(name)) throw nameTaken()

    const [existing, count] = await Promise.all([
      CustomEmojiRepository.findByNames(this.pool, workspaceId, [name]),
      CustomEmojiRepository.count(this.pool, workspaceId),
    ])
    if (existing.length > 0) throw nameTaken()
    if (count >= CUSTOM_EMOJI_MAX_PER_WORKSPACE) throw limitReached()

    const id = customEmojiId()
    const image = await processCustomEmojiImage(buffer)
    const key = customEmojiStorageKey(workspaceId, id)
    await this.storage.putObject(key, image, "image/webp")

    let entry: EmojiEntry | null
    try {
      entry = await withTransaction(this.pool, async (client) => {
        // The checks above ran before the slow image work; concurrent uploads all pass them at cap - 1.
        await CustomEmojiRepository.lockWorkspace(client, workspaceId)
        if ((await CustomEmojiRepository.count(client, workspaceId)) >= CUSTOM_EMOJI_MAX_PER_WORKSPACE) {
          throw limitReached()
        }
        const row = await CustomEmojiRepository.insert(client, { id, workspaceId, name, createdBy: userId })
        if (!row) return null
        const emoji = toCustomEmojiEntry(row)
        await OutboxRepository.insert(client, "emoji:created", { workspaceId, emoji })
        return emoji
      })
    } catch (error) {
      await deleteCustomEmojiImage(this.storage, key)
      throw error
    }
    if (!entry) {
      await deleteCustomEmojiImage(this.storage, key)
      throw nameTaken()
    }
    return entry
  }

  async delete(params: { workspaceId: string; userId: string; isAdmin: boolean; emojiId: string }): Promise<void> {
    const { workspaceId, userId, isAdmin, emojiId } = params
    const emoji = await CustomEmojiRepository.findById(this.pool, workspaceId, emojiId)
    if (!emoji) throw notFound()
    assertCanChangeEmoji(emoji, { userId, isAdmin })

    const deleted = await withTransaction(this.pool, async (client) => {
      const [row] = await CustomEmojiRepository.deleteMany(client, workspaceId, [emojiId])
      if (!row) return null
      // Removed on purpose: reading its pack again offers the file as skipped, not as new.
      if (row.packSource && row.packFile) {
        await EmojiPackSkipRepository.insertMany(client, workspaceId, toEmojiPack(row.packSource).url, [row.packFile])
      }
      await OutboxRepository.insert(client, "emoji:deleted", { workspaceId, emojiId, shortcode: row.name })
      return row
    })
    if (!deleted) throw notFound()
    await deleteCustomEmojiImage(this.storage, customEmojiStorageKey(workspaceId, deleted.imageId))
  }

  /** Removes every emoji of the pack and forgets its skipped files; one emoji the actor may not change refuses all. */
  async deletePack(params: {
    workspaceId: string
    userId: string
    isAdmin: boolean
    packUrl: string
  }): Promise<string[]> {
    const { workspaceId, userId, isAdmin, packUrl } = params
    const removed = await withTransaction(this.pool, async (client) => {
      await CustomEmojiRepository.lockWorkspace(client, workspaceId)
      const held = (await CustomEmojiRepository.list(client, workspaceId)).filter(
        (emoji) => emoji.packSource !== null && toEmojiPack(emoji.packSource).url === packUrl
      )
      if (held.length === 0) return []
      for (const emoji of held) assertCanChangeEmoji(emoji, { userId, isAdmin })
      const rows = await CustomEmojiRepository.deleteMany(
        client,
        workspaceId,
        held.map((emoji) => emoji.id)
      )
      await EmojiPackSkipRepository.deletePack(client, workspaceId, packUrl)
      await OutboxRepository.insertMany(
        client,
        rows.map((row) => ({
          eventType: "emoji:deleted" as const,
          payload: { workspaceId, emojiId: row.id, shortcode: row.name },
        }))
      )
      return rows
    })
    await deleteCustomEmojiImages(
      this.storage,
      removed.map((row) => customEmojiStorageKey(workspaceId, row.imageId))
    )
    return removed.map((row) => row.id)
  }

  async stream(workspaceId: string, file: string): Promise<Readable | null> {
    const emojiId = SERVE_FILE_PATTERN.exec(file)?.[1]
    if (!emojiId) return null
    return this.storage.getObjectStream(customEmojiStorageKey(workspaceId, emojiId))
  }
}
