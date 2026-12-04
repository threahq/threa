import { api, postMultipartFile } from "./client"
import type { EmojiEntry } from "@threahq/types"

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
}
