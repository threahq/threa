import { api, postMultipartFile } from "./client"
import type { EmojiEntry, EmojiImport, EmojiImportItem } from "@threahq/types"

export interface EmojiImportState {
  import: EmojiImport
  items: EmojiImportItem[]
}

/** The import as a confirm left it, with the emoji that confirm created. */
export interface EmojiImportConfirmed extends EmojiImportState {
  emojis: EmojiEntry[]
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

  async createImport(workspaceId: string, url: string): Promise<EmojiImport> {
    const body = await api.post<{ import: EmojiImport }>(`/api/workspaces/${workspaceId}/emoji-imports`, { url })
    return body.import
  },

  getImport(workspaceId: string, importId: string): Promise<EmojiImportState> {
    return api.get<EmojiImportState>(`/api/workspaces/${workspaceId}/emoji-imports/${importId}`)
  },

  confirmImport(
    workspaceId: string,
    importId: string,
    items: { emojiId: string; name: string }[]
  ): Promise<EmojiImportConfirmed> {
    return api.post<EmojiImportConfirmed>(`/api/workspaces/${workspaceId}/emoji-imports/${importId}/confirm`, { items })
  },
}
