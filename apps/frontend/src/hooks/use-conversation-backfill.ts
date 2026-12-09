import { useEffect, useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { BoardPostMessage } from "@threahq/types"
import { useConversationService } from "@/contexts/services-context"
import { conversationKeys } from "@/hooks/use-conversations"
import { seedConversationMessages } from "@/stores/conversation-messages-store"

export function hasUnknownMembers(messageIds: string[], knownMessageIds: ReadonlySet<string>): boolean {
  return messageIds.some((id) => !knownMessageIds.has(id))
}

interface UseConversationBackfillOptions {
  enabled: boolean
  railCoversMembership: boolean
  memberIds: string[]
  knownMessageIds: ReadonlySet<string>
}

export function useConversationBackfill(
  workspaceId: string,
  conversationId: string,
  { enabled, railCoversMembership, memberIds, knownMessageIds }: UseConversationBackfillOptions
): { data: BoardPostMessage[] | undefined; isError: boolean; refetch: () => void } {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const railIncomplete = !railCoversMembership
  const {
    data: allMessages,
    isError,
    refetch,
  } = useQuery({
    queryKey: conversationKeys.boardMessages(workspaceId, conversationId),
    queryFn: ({ signal }) =>
      conversationService.getBoardMessages(workspaceId, conversationId, { signal, timeoutMs: 10_000 }),
    enabled: enabled && railIncomplete,
    staleTime: 60_000,
    retry: 1,
  })

  useEffect(() => {
    if (!allMessages) return
    void seedConversationMessages(workspaceId, conversationId, allMessages)
  }, [allMessages, workspaceId, conversationId])

  const memberKey = memberIds.join(",")
  const backfillKey = allMessages?.map((m) => m.id).join(",") ?? ""
  const coveredMessageIds = useMemo<ReadonlySet<string>>(
    () => new Set([...knownMessageIds, ...(allMessages?.map((m) => m.id) ?? [])]),
    [knownMessageIds, backfillKey]
  )
  useEffect(() => {
    if (!allMessages) return
    if (!hasUnknownMembers(memberIds, coveredMessageIds)) return
    void queryClient.invalidateQueries({ queryKey: conversationKeys.boardMessages(workspaceId, conversationId) })
  }, [queryClient, workspaceId, conversationId, memberKey, coveredMessageIds, allMessages])

  return { data: allMessages, isError, refetch }
}
