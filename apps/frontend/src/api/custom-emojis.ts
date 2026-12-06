import { api, postMultipartFile } from "./client"
import type { EmojiEntry, EmojiImport, EmojiImportItem } from "@threahq/types"

export interface EmojiImportState {
  import: EmojiImport
  items: EmojiImportItem[]
}

/** What a confirm applies: the items to add or replace with, and the emoji gone from the pack to remove. */
export interface EmojiImportConfirm {
  items: { emojiId: string; name: string }[]
  remove: string[]
}

/** The import as a confirm left it, with the emoji that confirm created or replaced and the ones it removed. */
export interface EmojiImportConfirmed extends EmojiImportState {
  emojis: EmojiEntry[]
  removedEmojiIds: string[]
}

export const customEmojisApi = {
  async create(workspaceId: string, input: { name: string; file: File }): Promise<EmojiEntry> {
    const body = await postMultipartFile<{ emoji: EmojiEntry }>(
      `/api/workspaces/${workspaceId}/emojis`,
      input.file,
      "image",
      { code: "EMOJI_UPLOAD_ERROR", message: "Failed to add emoji" },
      { name: input.name }
    )
    return body.emoji
  },

  async delete(workspaceId: string, emojiId: string): Promise<void> {
    await api.delete<void>(`/api/workspaces/${workspaceId}/emojis/${emojiId}`)
  },

  async removePack(workspaceId: string, url: string): Promise<string[]> {
    const body = await api.post<{ removedEmojiIds: string[] }>(`/api/workspaces/${workspaceId}/emoji-packs/remove`, {
      url,
    })
    return body.removedEmojiIds
  },

  async createImport(workspaceId: string, url: string): Promise<EmojiImport> {
    const body = await api.post<{ import: EmojiImport }>(`/api/workspaces/${workspaceId}/emoji-imports`, { url })
    return body.import
  },

  getImport(workspaceId: string, importId: string): Promise<EmojiImportState> {
    return api.get<EmojiImportState>(`/api/workspaces/${workspaceId}/emoji-imports/${importId}`)
  },

  confirmImport(workspaceId: string, importId: string, confirm: EmojiImportConfirm): Promise<EmojiImportConfirmed> {
    return api.post<EmojiImportConfirmed>(`/api/workspaces/${workspaceId}/emoji-imports/${importId}/confirm`, confirm)
  },
}
