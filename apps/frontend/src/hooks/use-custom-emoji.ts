import { useMemo } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import { customEmojisApi } from "@/api"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { addCachedCustomEmoji, removeCachedCustomEmoji } from "@/sync/workspace-sync"
import { useSettingHref } from "@/hooks/use-setting-href"

export interface CustomEmojiViewer {
  /** False until the viewer's workspace user is cached. */
  known: boolean
  userId: string | null
  /** Members add custom emoji; guests cannot. */
  canAdd: boolean
}

export function useCustomEmojiViewer(workspaceId: string): CustomEmojiViewer {
  const viewer = useCurrentWorkspaceUser(workspaceId)
  return useMemo(
    () => ({
      known: viewer !== null,
      userId: viewer?.id ?? null,
      canAdd: viewer !== null && viewer.role !== WORKSPACE_ROLE_SLUGS.GUEST,
    }),
    [viewer]
  )
}

/** Where a picker's "Add emoji" link goes, or null when the viewer can't add one or there is no settings window. */
export function useAddCustomEmojiHref(workspaceId: string): string | null {
  const { canAdd } = useCustomEmojiViewer(workspaceId)
  const href = useSettingHref("custom-emoji-set")
  return canAdd ? href : null
}

export function useCreateCustomEmoji(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { name: string; file: File }) => customEmojisApi.create(workspaceId, input),
    onSuccess: (emoji) => addCachedCustomEmoji(queryClient, workspaceId, emoji),
  })
}

export function useDeleteCustomEmoji(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (emojiId: string) => customEmojisApi.delete(workspaceId, emojiId),
    onSuccess: (_result, emojiId) => removeCachedCustomEmoji(queryClient, workspaceId, emojiId),
  })
}
