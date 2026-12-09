import { useEffect, useMemo, useRef } from "react"
import { replaceEqualDeep, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import {
  WORKSPACE_ROLE_SLUGS,
  type EmojiImportItemStatus,
  type EmojiImportStatus,
  type EmojiImportUpdatedPayload,
} from "@threahq/types"
import { customEmojisApi, type EmojiImportConfirm, type EmojiImportState } from "@/api"
import { useSocket, useSocketReconnectCount } from "@/contexts"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import { changeCachedCustomEmojis } from "@/sync/workspace-sync"
import { useSettingHref } from "@/hooks/use-setting-href"

export interface CustomEmojiViewer {
  known: boolean
  userId: string | null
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

export function useAddCustomEmojiHref(workspaceId: string): string | null {
  const { canAdd } = useCustomEmojiViewer(workspaceId)
  const href = useSettingHref("custom-emoji-set")
  return canAdd ? href : null
}

export function useCreateCustomEmoji(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: { name: string; file: File }) => customEmojisApi.create(workspaceId, input),
    showResult: (emoji) => changeCachedCustomEmojis(queryClient, workspaceId, { added: [emoji] }),
  })
}

export function useDeleteCustomEmoji(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (emojiId: string) => customEmojisApi.delete(workspaceId, emojiId),
    showResult: (_result, emojiId) => changeCachedCustomEmojis(queryClient, workspaceId, { removedIds: [emojiId] }),
  })
}

export function useRemoveEmojiPack(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (url: string) => customEmojisApi.removePack(workspaceId, url),
    showResult: (removedIds) => changeCachedCustomEmojis(queryClient, workspaceId, { removedIds }),
  })
}

export const emojiImportKeys = {
  all: (workspaceId: string) => ["emoji-imports", workspaceId] as const,
  detail: (workspaceId: string, importId: string) => ["emoji-imports", workspaceId, importId] as const,
}

const IMPORT_PROGRESS: Record<EmojiImportStatus, number> = { reading: 0, review: 1, failed: 1 }
const ITEM_PROGRESS: Record<EmojiImportItemStatus, number> = {
  pending: 0,
  staged: 1,
  failed: 1,
  unchanged: 1,
  imported: 2,
}

function keepProgress(old: EmojiImportState | undefined, next: EmojiImportState): EmojiImportState {
  if (!old) return next
  if (IMPORT_PROGRESS[old.import.status] > IMPORT_PROGRESS[next.import.status]) return old
  const cached = new Map(old.items.map((item) => [item.emojiId, item]))
  const items = next.items.map((item) => {
    const had = cached.get(item.emojiId)
    return had && ITEM_PROGRESS[had.status] > ITEM_PROGRESS[item.status] ? had : item
  })
  return replaceEqualDeep(old, { import: next.import, items })
}

function readEmojiImportAgain(queryClient: QueryClient, key: ReturnType<typeof emojiImportKeys.detail>): void {
  const filters = { queryKey: key, exact: true }
  const state = queryClient.getQueryState<EmojiImportState>(key)
  if (state?.data === undefined && state?.fetchStatus === "fetching") {
    void queryClient
      .refetchQueries(filters)
      .then(() => queryClient.invalidateQueries(filters, { cancelRefetch: false }))
    return
  }
  void queryClient.invalidateQueries(filters)
}

function applyEmojiImportUpdate(queryClient: QueryClient, payload: EmojiImportUpdatedPayload): void {
  const key = emojiImportKeys.detail(payload.workspaceId, payload.import.id)
  if (queryClient.getQueryData<EmojiImportState>(key) === undefined) {
    readEmojiImportAgain(queryClient, key)
    return
  }
  queryClient.setQueryData<EmojiImportState>(key, (old) => {
    if (!old) return old
    const items = new Map(old.items.map((item) => [item.emojiId, item]))
    for (const item of payload.items) items.set(item.emojiId, item)
    return { import: payload.import, items: [...items.values()].sort((a, b) => a.position - b.position) }
  })
}

export function useEmojiImport(workspaceId: string, importId: string) {
  const queryClient = useQueryClient()
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  const query = useQuery({
    queryKey: emojiImportKeys.detail(workspaceId, importId),
    queryFn: () => customEmojisApi.getImport(workspaceId, importId),
    refetchOnMount: "always",
    structuralSharing: (old, next) => keepProgress(old as EmojiImportState | undefined, next as EmojiImportState),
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

  const seenReconnect = useRef(reconnectCount)
  useEffect(() => {
    if (seenReconnect.current === reconnectCount) return
    seenReconnect.current = reconnectCount
    readEmojiImportAgain(queryClient, emojiImportKeys.detail(workspaceId, importId))
  }, [reconnectCount, workspaceId, importId, queryClient])

  return query
}

export function useCreateEmojiImport(workspaceId: string) {
  return useActionMutation({
    mutationFn: (url: string) => customEmojisApi.createImport(workspaceId, url),
    resultShownBy: "the caller opens the import review from the answer's id",
  })
}

export function useConfirmEmojiImport(workspaceId: string, importId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (confirm: EmojiImportConfirm) => customEmojisApi.confirmImport(workspaceId, importId, confirm),
    showResult: async ({ emojis, removedEmojiIds, ...state }) => {
      const key = emojiImportKeys.detail(workspaceId, importId)
      await queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData<EmojiImportState>(key, state)
      await changeCachedCustomEmojis(queryClient, workspaceId, { added: emojis, removedIds: removedEmojiIds })
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: emojiImportKeys.detail(workspaceId, importId), exact: true })
    },
  })
}
