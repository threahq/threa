import { useEffect } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useConversationService, useSocket, useSocketReconnectCount } from "@/contexts"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { deviceTimezone } from "@/lib/dates"
import { useStoredQueryAnswer } from "./use-stored-query-answer"
import {
  conversationKeys,
  type ConversationCreatedPayload,
  type ConversationMessageAssignedPayload,
  type ConversationMessageReassignedPayload,
  type ConversationUpdatedPayload,
} from "./use-conversations"
import type { ConversationMapConversation, StreamConversationMap } from "@threahq/types"

const CONVERSATION_MAP_REFRESH_DELAY_MS = 1_000

function withNewerTitle(
  row: ConversationMapConversation,
  other: { topicSummary: string | null; topicSummaryRevision?: number }
): ConversationMapConversation {
  if (other.topicSummaryRevision === undefined || other.topicSummaryRevision <= row.topicSummaryRevision) return row
  return { ...row, topicSummary: other.topicSummary, topicSummaryRevision: other.topicSummaryRevision }
}

function keepNewerTitles(
  fetched: StreamConversationMap,
  cached: StreamConversationMap | undefined
): StreamConversationMap {
  if (!cached) return fetched
  const cachedById = new Map(cached.conversations.map((c) => [c.id, c]))
  return {
    ...fetched,
    conversations: fetched.conversations.map((c) => {
      const known = cachedById.get(c.id)
      return known ? withNewerTitle(c, known) : c
    }),
  }
}

export function useConversationMap(workspaceId: string, streamId: string, options?: { enabled?: boolean }) {
  const { enabled = true } = options ?? {}
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  const syncEngine = useOptionalSyncEngine()
  const timezone = deviceTimezone()
  const queryEnabled = enabled && !!workspaceId && !!streamId
  const queryKey = conversationKeys.streamMap(workspaceId, streamId, timezone)

  const { awaitingStoredAnswer } = useStoredQueryAnswer(queryKey, queryEnabled)
  const {
    data: map,
    error,
    status: queryStatus,
    fetchStatus,
  } = useQuery({
    queryKey,
    queryFn: async () =>
      keepNewerTitles(
        await conversationService.getStreamMap(workspaceId, streamId, timezone),
        queryClient.getQueryData<StreamConversationMap>(queryKey)
      ),
    enabled: queryEnabled,
    refetchOnReconnect: false,
    meta: { storeAnswer: true },
  })

  const requestCanStillAnswer = queryStatus !== "error" && fetchStatus !== "paused"
  const mapPending = queryEnabled && map === undefined && (awaitingStoredAnswer || requestCanStillAnswer)

  useEffect(() => {
    if (reconnectCount === 0 || !queryEnabled || syncEngine) return
    void queryClient.invalidateQueries({ queryKey: conversationKeys.streamMap(workspaceId, streamId, timezone) })
  }, [reconnectCount, queryEnabled, syncEngine, queryClient, workspaceId, streamId, timezone])

  useEffect(() => {
    if (!socket || !queryEnabled) return
    const mapKey = conversationKeys.streamMap(workspaceId, streamId, timezone)
    let refreshTimer: ReturnType<typeof setTimeout> | null = null

    const scheduleRefresh = () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        void queryClient.invalidateQueries({ queryKey: mapKey })
      }, CONVERSATION_MAP_REFRESH_DELAY_MS)
    }

    const concernsStream = (payload: { streamId: string; parentStreamId?: string }) =>
      payload.streamId === streamId || payload.parentStreamId === streamId

    const handleCreated = (payload: ConversationCreatedPayload) => {
      if (concernsStream(payload)) scheduleRefresh()
    }

    const handleUpdated = (payload: ConversationUpdatedPayload) => {
      if (!concernsStream(payload)) return
      const current = queryClient
        .getQueryData<StreamConversationMap>(mapKey)
        ?.conversations.find((c) => c.id === payload.conversationId)
      if (!current) {
        scheduleRefresh()
        return
      }
      const { status, lastActivityAt } = payload.conversation
      queryClient.setQueryData<StreamConversationMap>(mapKey, (old) =>
        old
          ? {
              ...old,
              conversations: old.conversations.map((c) =>
                c.id === payload.conversationId
                  ? withNewerTitle({ ...c, status, lastActivityAt }, payload.conversation)
                  : c
              ),
            }
          : old
      )
      if (payload.conversation.messageIds.length !== current.messageCount) scheduleRefresh()
    }

    const handleMessageAssigned = (payload: ConversationMessageAssignedPayload) => {
      if (payload.isPrimary && concernsStream(payload)) scheduleRefresh()
    }

    const handleMessageReassigned = (payload: ConversationMessageReassignedPayload) => {
      const known = queryClient
        .getQueryData<StreamConversationMap>(mapKey)
        ?.conversations.some((c) => c.id === payload.fromConversationId || c.id === payload.toConversationId)
      if (payload.streamId === streamId || known) scheduleRefresh()
    }

    const eventSource = syncEngine?.getLiveEventSource() ?? socket
    eventSource.on("conversation:created", handleCreated)
    eventSource.on("conversation:updated", handleUpdated)
    eventSource.on("conversation:message_assigned", handleMessageAssigned)
    eventSource.on("conversation:message_reassigned", handleMessageReassigned)

    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer)
      eventSource.off("conversation:created", handleCreated)
      eventSource.off("conversation:updated", handleUpdated)
      eventSource.off("conversation:message_assigned", handleMessageAssigned)
      eventSource.off("conversation:message_reassigned", handleMessageReassigned)
    }
  }, [socket, syncEngine, queryEnabled, queryClient, workspaceId, streamId, timezone])

  return { map, mapPending, error }
}
