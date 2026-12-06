import {
  CUSTOM_EMOJI_NAME_MAX_LENGTH,
  CUSTOM_EMOJI_NAME_PATTERN,
  EMOJI_NAME_TAKEN_CODE,
  WORKSPACE_ROLE_SLUGS,
  getCustomEmojiUrl,
  type EmojiPack,
} from "@threahq/types"
import type { Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { CustomEmojiRepository, type CustomEmoji } from "./custom-emoji-repository"
import { toShortcode, type EmojiEntry } from "./emoji"
import type { EmojiPackSource } from "./emoji-import-source"

export function assertCanAddEmoji(role: string): void {
  if (role === WORKSPACE_ROLE_SLUGS.GUEST) {
    throw new HttpError("Guests cannot add custom emoji", { status: 403, code: "FORBIDDEN" })
  }
}

/** Replacing or removing an emoji is its uploader's and an admin's. */
export function assertCanChangeEmoji(emoji: CustomEmoji, actor: { userId: string; isAdmin: boolean }): void {
  if (emoji.createdBy !== actor.userId && !actor.isAdmin) {
    throw new HttpError("Only the uploader or an admin can change this emoji", {
      status: 403,
      code: "EMOJI_CHANGE_FORBIDDEN",
    })
  }
}

export function nameInvalid(): HttpError {
  return new HttpError("Invalid emoji name", { status: 400, code: "EMOJI_NAME_INVALID" })
}

export function nameTaken(): HttpError {
  return new HttpError("That emoji name is already taken", { status: 409, code: EMOJI_NAME_TAKEN_CODE })
}

export function limitReached(): HttpError {
  return new HttpError("This workspace has reached its custom emoji limit", {
    status: 409,
    code: "EMOJI_LIMIT_REACHED",
  })
}

/** Where a custom emoji's image is stored; the serve route rebuilds it from the file name alone. */
export function customEmojiStorageKey(workspaceId: string, emojiId: string): string {
  return `emojis/${workspaceId}/${emojiId}.webp`
}

/** Best effort: an image left behind is unreachable once its row is gone. */
export async function deleteCustomEmojiImage(storage: StorageProvider, key: string): Promise<void> {
  try {
    await storage.delete(key)
  } catch (error) {
    logger.warn({ error, key }, "Failed to delete custom emoji image from storage")
  }
}

/** A batch can hold tens of thousands of images; storage throttles a burst that size and a throttled delete is lost. */
const PARALLEL_DELETES = 20

export async function deleteCustomEmojiImages(storage: StorageProvider, keys: string[]): Promise<void> {
  for (let from = 0; from < keys.length; from += PARALLEL_DELETES) {
    const batch = keys.slice(from, from + PARALLEL_DELETES)
    await Promise.all(batch.map((key) => deleteCustomEmojiImage(storage, key)))
  }
}

export function toCustomEmojiEntry(emoji: CustomEmoji): EmojiEntry {
  return {
    shortcode: emoji.name,
    emoji: `:${emoji.name}:`,
    type: "custom",
    group: "custom",
    order: 0,
    aliases: [emoji.name],
    keywords: [],
    id: emoji.id,
    imageUrl: getCustomEmojiUrl(emoji.workspaceId, emoji.imageId),
    createdBy: emoji.createdBy,
    createdAt: emoji.createdAt.toISOString(),
    ...(emoji.packSource && { pack: toEmojiPack(emoji.packSource) }),
  }
}

export function toEmojiPack(source: EmojiPackSource): EmojiPack {
  if (source.kind === "url") return { url: source.url }
  const { ref, path } = source
  // GitHub reads owner and repository names in any capitals; a pack has to read the same whichever a link used.
  const owner = source.owner.toLowerCase()
  const name = source.repo.toLowerCase()
  const view = source.kind === "github_file" ? "blob" : "tree"
  const location = [...ref.split("/"), ...path.split("/")].filter(Boolean).map(encodeURIComponent).join("/")
  return { url: `https://github.com/${owner}/${name}/${view}/${location}`, repository: { owner, name, path } }
}

export async function listCustomEmojiEntries(db: Querier, workspaceId: string): Promise<EmojiEntry[]> {
  const emojis = await CustomEmojiRepository.list(db, workspaceId)
  return emojis.map(toCustomEmojiEntry)
}

export function isCustomEmojiName(name: string): boolean {
  return name.length <= CUSTOM_EMOJI_NAME_MAX_LENGTH && CUSTOM_EMOJI_NAME_PATTERN.test(name)
}

/** Static shortcode for raw emoji, `:name:` or a bare name; null when none matches. */
export function toStaticShortcode(input: string): string | null {
  return toShortcode(input) ?? toShortcode(`:${input.trim()}:`)
}

export function stripColons(shortcode: string): string {
  return shortcode.startsWith(":") && shortcode.endsWith(":") ? shortcode.slice(1, -1) : shortcode
}

/** The custom-emoji name `:name:` or a bare `name` addresses, when it is a syntactically valid one. */
export function toCustomEmojiName(input: string): string | null {
  const name = stripColons(input.trim())
  return isCustomEmojiName(name) ? name : null
}

/** Workspace-aware `toShortcode`: built-in emoji first, then this workspace's custom emoji. */
export async function resolveShortcode(db: Querier, workspaceId: string, input: string): Promise<string | null> {
  const builtIn = toStaticShortcode(input)
  if (builtIn) return builtIn
  const name = toCustomEmojiName(input)
  if (!name) return null
  const [found] = await CustomEmojiRepository.findByNames(db, workspaceId, [name])
  return found ? `:${found.name}:` : null
}
