import { useEffect, useMemo, useRef } from "react"
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { WORKSPACE_ROLE_SLUGS, type EmojiImportUpdatedPayload } from "@threahq/types"
import { customEmojisApi, type EmojiImportState } from "@/api"
import { useSocket, useSocketReconnectCount } from "@/contexts"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { addCachedCustomEmojis, removeCachedCustomEmoji } from "@/sync/workspace-sync"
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
    onSuccess: (emoji) => addCachedCustomEmojis(queryClient, workspaceId, [emoji]),
  })
}

export function useDeleteCustomEmoji(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (emojiId: string) => customEmojisApi.delete(workspaceId, emojiId),
    onSuccess: (_result, emojiId) => removeCachedCustomEmoji(queryClient, workspaceId, emojiId),
  })
}

export const emojiImportKeys = {
  all: (workspaceId: string) => ["emoji-imports", workspaceId] as const,
  detail: (workspaceId: string, importId: string) => ["emoji-imports", workspaceId, importId] as const,
}

/** Applies an update to the import's cached state; an import nobody has fetched is left to its first fetch. */
function applyEmojiImportUpdate(queryClient: QueryClient, payload: EmojiImportUpdatedPayload): void {
  const key = emojiImportKeys.detail(payload.workspaceId, payload.import.id)
  const state = queryClient.getQueryState(key)
  if (!state) return
  // A fetch in flight may have read the server before this change; its answer would overwrite the patch. A first
  // fetch has to be cancelled before it can be replaced: with no data yet, invalidating only joins it.
  if (state.fetchStatus === "fetching") {
    void queryClient
      .cancelQueries({ queryKey: key, exact: true })
      .then(() => queryClient.invalidateQueries({ queryKey: key, exact: true }))
  }
  queryClient.setQueryData<EmojiImportState>(key, (old) => {
    if (!old) return old
    const items = new Map(old.items.map((item) => [item.emojiId, item]))
    for (const item of payload.items) items.set(item.emojiId, item)
    return { import: payload.import, items: [...items.values()].sort((a, b) => a.position - b.position) }
  })
}

/** An import's server state, kept live by `emoji_import:updated` on the viewer's own room. */
export function useEmojiImport(workspaceId: string, importId: string) {
  const queryClient = useQueryClient()
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  const query = useQuery({
    queryKey: emojiImportKeys.detail(workspaceId, importId),
    queryFn: () => customEmojisApi.getImport(workspaceId, importId),
    // INV-53: nothing listens while the review is closed, so reopening it reads the import again.
    refetchOnMount: "always",
  })

  useEffect(() => {
    if (!socket) return
    const onUpdated = (payload: EmojiImportUpdatedPayload) => {
      if (payload.workspaceId === workspaceId) applyEmojiImportUpdate(queryClient, payload)
    }
    socket.on("emoji_import:updated", onUpdated)
    return () => {
      socket.off("emoji_import:updated", onUpdated)
    }
  }, [socket, workspaceId, queryClient])

  // INV-53: updates sent while disconnected are gone, so a reconnect reads the import again.
  const seenReconnect = useRef(reconnectCount)
  useEffect(() => {
    if (seenReconnect.current === reconnectCount) return
    seenReconnect.current = reconnectCount
    void queryClient.invalidateQueries({ queryKey: emojiImportKeys.detail(workspaceId, importId), exact: true })
  }, [reconnectCount, workspaceId, importId, queryClient])

  return query
}

export function useCreateEmojiImport(workspaceId: string) {
  return useMutation({
    mutationFn: (url: string) => customEmojisApi.createImport(workspaceId, url),
  })
}

export function useConfirmEmojiImport(workspaceId: string, importId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (items: { emojiId: string; name: string }[]) =>
      customEmojisApi.confirmImport(workspaceId, importId, items),
    onSuccess: (state) => queryClient.setQueryData(emojiImportKeys.detail(workspaceId, importId), state),
    // A refusal means this view is behind the server, whatever put it there; read the import again.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: emojiImportKeys.detail(workspaceId, importId), exact: true })
    },
  })
}
