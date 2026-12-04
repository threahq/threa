import type { Readable } from "node:stream"
import type { Pool } from "pg"
import { CUSTOM_EMOJI_MAX_PER_WORKSPACE, WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { customEmojiId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { CustomEmojiRepository } from "./custom-emoji-repository"
import { isCustomEmojiName, listCustomEmojiEntries, toCustomEmojiEntry } from "./custom-emoji"
import { processCustomEmojiImage } from "./custom-emoji-image"
import { isValidShortcode, type EmojiEntry } from "./emoji"

const SERVE_FILE_PATTERN = /^(custom_emoji_[0-9a-z]+)\.webp$/i

function storageKey(workspaceId: string, emojiId: string): string {
  return `emojis/${workspaceId}/${emojiId}.webp`
}

function nameTaken(): HttpError {
  return new HttpError("That emoji name is already taken", { status: 409, code: "EMOJI_NAME_TAKEN" })
}

function limitReached(): HttpError {
  return new HttpError("This workspace has reached its custom emoji limit", {
    status: 409,
    code: "EMOJI_LIMIT_REACHED",
  })
}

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
    if (role === WORKSPACE_ROLE_SLUGS.GUEST) {
      throw new HttpError("Guests cannot add custom emoji", { status: 403, code: "FORBIDDEN" })
    }
    if (!isCustomEmojiName(name)) {
      throw new HttpError("Invalid emoji name", { status: 400, code: "EMOJI_NAME_INVALID" })
    }
    if (isValidShortcode(name)) throw nameTaken()

    const [existing, count] = await Promise.all([
      CustomEmojiRepository.findByNames(this.pool, workspaceId, [name]),
      CustomEmojiRepository.count(this.pool, workspaceId),
    ])
    if (existing.length > 0) throw nameTaken()
    if (count >= CUSTOM_EMOJI_MAX_PER_WORKSPACE) throw limitReached()

    const id = customEmojiId()
    const image = await processCustomEmojiImage(buffer)
    const key = storageKey(workspaceId, id)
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
      await this.deleteObject(key)
      throw error
    }
    if (!entry) {
      await this.deleteObject(key)
      throw nameTaken()
    }
    return entry
  }

  async delete(params: { workspaceId: string; userId: string; isAdmin: boolean; emojiId: string }): Promise<void> {
    const { workspaceId, userId, isAdmin, emojiId } = params
    const emoji = await CustomEmojiRepository.findById(this.pool, workspaceId, emojiId)
    if (!emoji) throw notFound()
    if (emoji.createdBy !== userId && !isAdmin) {
      throw new HttpError("Only the uploader or an admin can delete this emoji", { status: 403, code: "FORBIDDEN" })
    }

    const deleted = await withTransaction(this.pool, async (client) => {
      const row = await CustomEmojiRepository.delete(client, workspaceId, emojiId)
      if (!row) return null
      await OutboxRepository.insert(client, "emoji:deleted", { workspaceId, emojiId, shortcode: row.name })
      return row
    })
    if (!deleted) throw notFound()
    await this.deleteObject(storageKey(workspaceId, emojiId))
  }

  async stream(workspaceId: string, file: string): Promise<Readable | null> {
    const emojiId = SERVE_FILE_PATTERN.exec(file)?.[1]
    if (!emojiId) return null
    return this.storage.getObjectStream(storageKey(workspaceId, emojiId))
  }

  private async deleteObject(key: string): Promise<void> {
    try {
      await this.storage.delete(key)
    } catch (error) {
      logger.warn({ error, key }, "Failed to delete custom emoji image from storage")
    }
  }
}
