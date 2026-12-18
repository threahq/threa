import { useEffect, useState } from "react"
import { toast } from "sonner"
import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
  type UseQueryResult,
} from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { useConversationService, useSocket, useSocketReconnectCount, createDraftPanelId } from "@/contexts"
import { db } from "@/db"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { seedBoardPosts, useBoardPost, mergeBoardConversation } from "@/stores/board-store"
import { seedBoardExclusions, putHidden, deleteHidden, putMuted, deleteMuted } from "@/stores/board-exclusions-store"
import type { BoardViewPost } from "./use-stable-board-view"
import { useQueueDraftMessage } from "./use-queue-draft-message"
import { isOlderTitleRevision, mergeConversationByTitleRevision } from "@/lib/title-merge"
import { type AttachmentSummary } from "./create-optimistic-bootstrap"
import type { SplitGroupInput } from "@/api/conversations"
import { ApiError } from "@/api/client"
import { planBoardReply, type BoardReplyPlan } from "@/lib/board/reply-plan"
import { StreamTypes } from "@threahq/types"
import type {
  BoardLens,
  BoardPost,
  BoardScopeStreamType,
  ConversationWithStaleness,
  ConversationStatus,
  JSONContent,
  StreamConversation,
  StreamConversationMap,
} from "@threahq/types"

const EMPTY_CONVERSATIONS: StreamConversation[] = []

const conversationKeysRoot = ["conversations"] as const

export const conversationKeys = {
  all: conversationKeysRoot,
  list: (workspaceId: string, streamId: string, options?: { status?: string; limit?: number }) =>
    [...conversationKeys.all, "list", workspaceId, streamId, options ?? {}] as const,
  workspaceList: (
    workspaceId: string,
    options?: {
      status?: string
      lens?: string
      streams?: string[]
      types?: string[]
      excludeStreams?: string[]
      excludeTypes?: string[]
      labels?: string[]
      excludeLabels?: string[]
      showArchived?: boolean
      limit?: number
    }
  ) => [...conversationKeys.all, "workspaceList", workspaceId, options ?? {}] as const,
  workspaceLists: (workspaceId: string) => [...conversationKeysRoot, "workspaceList", workspaceId] as const,
  byId: (workspaceId: string, conversationId: string) =>
    [...conversationKeys.all, "detail", workspaceId, conversationId] as const,
  messages: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "messages"] as const,
  boardMessages: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "board-messages"] as const,
  boardPost: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "board-post"] as const,
  streamMap: (workspaceId: string, streamId: string, timezone: string) =>
    [...conversationKeysRoot, workspaceId, streamId, "stream-map", timezone] as const,
}

export interface ConversationCreatedPayload {
  workspaceId: string
  streamId: string
  conversation: ConversationWithStaleness
  parentStreamId?: string
  settlingMessageIds?: string[]
}

export interface ConversationUpdatedPayload {
  workspaceId: string
  streamId: string
  conversationId: string
  conversation: ConversationWithStaleness
  parentStreamId?: string
  settlingMessageIds?: string[]
}

export interface ConversationMessageAssignedPayload {
  workspaceId: string
  streamId: string
  messageId: string
  conversationId: string
  isPrimary: boolean
  reason: string
  parentStreamId?: string
  settling?: boolean
}

export interface ConversationMessageReassignedPayload {
  workspaceId: string
  streamId: string
  messageId: string
  fromConversationId: string
  toConversationId: string
  reason: string
}

interface UseConversationsOptions {
  status?: ConversationStatus
  limit?: number
  enabled?: boolean
}

export function useWorkspaceConversations(
  workspaceId: string,
  options?: {
    status?: ConversationStatus
    lens?: BoardLens
    streams?: string[]
    types?: BoardScopeStreamType[]
    excludeStreams?: string[]
    excludeTypes?: BoardScopeStreamType[]
    labels?: string[]
    excludeLabels?: string[]
    showArchived?: boolean
    limit?: number
  }
) {
  const conversationService = useConversationService()
  const { status, lens, limit, showArchived } = options ?? {}
  const canonList = (list: string[] | undefined): string[] | undefined =>
    list && list.length > 0 ? [...list].sort().join(",").split(",") : undefined
  const streams = canonList(options?.streams)
  const types = canonList(options?.types) as BoardScopeStreamType[] | undefined
  const excludeStreams = canonList(options?.excludeStreams)
  const excludeTypes = canonList(options?.excludeTypes) as BoardScopeStreamType[] | undefined
  const labels = canonList(options?.labels)
  const excludeLabels = canonList(options?.excludeLabels)

  const query = useInfiniteQuery({
    queryKey: conversationKeys.workspaceList(workspaceId, {
      status,
      lens,
      streams,
      types,
      excludeStreams,
      excludeTypes,
      labels,
      excludeLabels,
      showArchived,
      limit,
    }),
    queryFn: ({ pageParam }) =>
      conversationService.listByWorkspace(workspaceId, {
        status,
        lens,
        streams,
        types,
        excludeStreams,
        excludeTypes,
        labels,
        excludeLabels,
        showArchived,
        limit,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
    enabled: !!workspaceId,
  })

  const { data } = query
  useEffect(() => {
    if (!data) return
    void seedBoardPosts(
      workspaceId,
      data.pages.flatMap((page) => page.posts)
    )
  }, [data, workspaceId])

  return query
}

export interface ReplyToBoardPostInput {
  conversation: Pick<ConversationWithStaleness, "id" | "streamId">
  openingMessageId: string | null
  hostStreamType: string | undefined
  messageCount: number
  lastActiveStreamId?: string | null
  contentJson: JSONContent
  attachmentIds?: string[]
  attachments?: AttachmentSummary[]
  enqueue?: true
}

export function useReplyToBoardPost(workspaceId: string) {
  const { queueDraftMessage } = useQueueDraftMessage(workspaceId)

  return useActionMutation({
    mutationFn: async ({
      conversation,
      openingMessageId,
      hostStreamType,
      messageCount,
      lastActiveStreamId,
      contentJson,
      attachmentIds,
      attachments,
      enqueue,
    }: ReplyToBoardPostInput): Promise<{ plan: BoardReplyPlan }> => {
      const input = {
        contentJson,
        attachmentIds: attachmentIds && attachmentIds.length > 0 ? attachmentIds : undefined,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
        enqueue,
      }

      const plan = planBoardReply({ hostStreamType, messageCount, openingMessageId })

      if (plan.kind === "convertToThread") {
        const panelId = createDraftPanelId(conversation.streamId, plan.parentMessageId)
        await queueDraftMessage(input, {
          workspaceId,
          streamId: panelId,
          streamCreation: {
            type: StreamTypes.THREAD,
            parentStreamId: conversation.streamId,
            parentAnchorId: plan.parentMessageId,
          },
          draftId: panelId,
          conversation: { intent: "threadFromMessage", sourceConversationId: conversation.id },
        })
        return { plan }
      }

      await queueDraftMessage(input, {
        workspaceId,
        streamId: lastActiveStreamId ?? conversation.streamId,
        conversation: { intent: "existing", conversationId: conversation.id },
      })
      return { plan }
    },
    resultShownBy: "mutationFn queues the reply as an optimistic event in IndexedDB",
  })
}

function toBoardViewPost(workspaceId: string, post: BoardPost): BoardViewPost {
  const ms = Date.parse(post.conversation.lastActivityAt)
  return {
    ...post,
    id: post.conversation.id,
    workspaceId,
    _lastActivityMs: Number.isNaN(ms) ? 0 : ms,
    _cachedAt: Date.now(),
  }
}

export interface ConversationBoardPost {
  post: BoardViewPost | null
  isLoading: boolean
  notFound: boolean
  loadFailed: boolean
  refetch: () => void
}

export function useConversationBoardPost(workspaceId: string, conversationId: string | null): ConversationBoardPost {
  const conversationService = useConversationService()
  const cached = useBoardPost(workspaceId, conversationId)
  const shouldFetch = !!conversationId && cached === null

  const {
    data: fetched,
    isLoading: fetchLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: conversationKeys.boardPost(workspaceId, conversationId || "none"),
    queryFn: () => conversationService.getBoardPost(workspaceId, conversationId!),
    enabled: shouldFetch,
    staleTime: 60_000,
  })

  if (cached)
    return { post: cached, isLoading: false, notFound: false, loadFailed: false, refetch: () => void refetch() }
  if (fetched)
    return {
      post: toBoardViewPost(workspaceId, fetched),
      isLoading: false,
      notFound: false,
      loadFailed: false,
      refetch: () => void refetch(),
    }
  const failed = shouldFetch && isError
  const notFound = failed && ApiError.isApiError(error) && error.status === 404
  const isLoading = cached === undefined || (shouldFetch && fetchLoading)
  return { post: null, isLoading, notFound, loadFailed: failed && !notFound, refetch: () => void refetch() }
}

export function conversationMembershipStreamId(
  stream: { id: string; type: string; rootStreamId?: string | null } | undefined
): string | null {
  if (!stream) return null
  if (stream.type === StreamTypes.THREAD) return stream.rootStreamId ?? null
  return stream.type === StreamTypes.CHANNEL || stream.type === StreamTypes.DM ? stream.id : null
}

function isWholeStreamList(filter: { status?: string; limit?: number }): boolean {
  return filter.status === undefined && filter.limit === undefined
}

type StreamListKey = ReturnType<typeof conversationKeys.list>

function isStreamListKey(key: readonly unknown[]): key is StreamListKey {
  return key[0] === conversationKeysRoot[0] && key[1] === "list"
}

const listsFromStore = new WeakSet<StreamConversation[]>()

export function usePersistStreamConversations() {
  const queryClient = useQueryClient()
  useEffect(() => {
    const lastWritten = new WeakMap<object, StreamConversation[]>()
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return
      const { query } = event
      if (!isStreamListKey(query.queryKey)) return
      const [, , workspaceId, streamId, filter] = query.queryKey
      if (!isWholeStreamList(filter)) return
      const conversations = query.state.data as StreamConversation[] | undefined
      if (!conversations || listsFromStore.has(conversations) || lastWritten.get(query) === conversations) return
      lastWritten.set(query, conversations)
      void db.streamConversations.put({ workspaceId, streamId, conversations, _cachedAt: Date.now() })
    })
  }, [queryClient])
}

export function useConversations(workspaceId: string, streamId: string, options?: UseConversationsOptions) {
  const { status, limit, enabled = true } = options ?? {}
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  const syncEngine = useOptionalSyncEngine()
  const queryEnabled = enabled && !!workspaceId && !!streamId

  const readsLocalCopy = queryEnabled && isWholeStreamList({ status, limit })
  const localCopyKey = `${workspaceId}:${streamId}`
  const [localCopyReadFor, setLocalCopyReadFor] = useState<string | null>(null)
  useEffect(() => {
    if (!readsLocalCopy) return
    const listKey = conversationKeys.list(workspaceId, streamId, {})
    if (queryClient.getQueryData(listKey) !== undefined) return
    let cancelled = false
    db.streamConversations
      .get([workspaceId, streamId])
      .then((row) => {
        if (cancelled || !row || queryClient.getQueryData(listKey) !== undefined) return
        listsFromStore.add(row.conversations)
        queryClient.setQueryData(listKey, row.conversations, { updatedAt: row._cachedAt })
      })
      .catch((error) => console.error("[useConversations] Reading the stream's cached conversation list failed", error))
      .finally(() => {
        if (!cancelled) setLocalCopyReadFor(localCopyKey)
      })
    return () => {
      cancelled = true
    }
  }, [readsLocalCopy, workspaceId, streamId, localCopyKey, queryClient])
  const localCopyRead = localCopyReadFor === localCopyKey

  const {
    data: list,
    isLoading,
    error,
    refetch,
    status: queryStatus,
    fetchStatus,
  } = useQuery({
    queryKey: conversationKeys.list(workspaceId, streamId, { status, limit }),
    queryFn: () => conversationService.listByStream(workspaceId, streamId, { status, limit }),
    enabled: queryEnabled,
    refetchOnReconnect: false,
  })
  const conversations = list ?? EMPTY_CONVERSATIONS

  const awaitingLocalCopy = readsLocalCopy && !localCopyRead
  const requestCanStillAnswer = queryStatus !== "error" && fetchStatus !== "paused"
  const listPending = queryEnabled && list === undefined && (awaitingLocalCopy || requestCanStillAnswer)

  useEffect(() => {
    if (reconnectCount === 0 || !workspaceId || !streamId || !enabled) return
    if (syncEngine) return
    queryClient.invalidateQueries({ queryKey: conversationKeys.list(workspaceId, streamId, { status, limit }) })
  }, [reconnectCount, workspaceId, streamId, status, limit, enabled, queryClient, syncEngine])

  useEffect(() => {
    if (!socket || !workspaceId || !streamId || !enabled) return

    const handleCreated = (payload: ConversationCreatedPayload) => {
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return

      const created: StreamConversation = {
        ...payload.conversation,
        settlingMessageIds: payload.settlingMessageIds ?? [],
      }
      const listKey = conversationKeys.list(workspaceId, streamId, { status, limit })
      if (queryClient.getQueryData(listKey) === undefined) {
        void queryClient.invalidateQueries({ queryKey: listKey }, { cancelRefetch: false })
        return
      }
      queryClient.setQueryData(listKey, (old: StreamConversation[] | undefined) => {
        if (!old || old.some((c) => c.id === created.id)) return old
        return [...old, created]
      })
    }

    const handleUpdated = (payload: ConversationUpdatedPayload) => {
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return

      queryClient.setQueryData(
        conversationKeys.byId(workspaceId, payload.conversationId),
        (old: ConversationWithStaleness | undefined) =>
          old ? mergeConversationByTitleRevision(old, payload.conversation) : old
      )
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, { status, limit }),
        (old: StreamConversation[] | undefined) => {
          if (!old) return old
          const exists = old.some((c) => c.id === payload.conversationId)
          if (!exists) {
            return [...old, { ...payload.conversation, settlingMessageIds: payload.settlingMessageIds ?? [] }]
          }
          return old.map((c) =>
            c.id === payload.conversationId
              ? mergeConversationByTitleRevision(c, {
                  ...payload.conversation,
                  settlingMessageIds: payload.settlingMessageIds ?? c.settlingMessageIds,
                })
              : c
          )
        }
      )
    }

    const handleMessageAssigned = (payload: ConversationMessageAssignedPayload) => {
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, { status, limit }),
        (old: StreamConversation[] | undefined) =>
          old?.map((c) => {
            if (c.id !== payload.conversationId) return c
            const field = payload.isPrimary ? "messageIds" : "secondaryMessageIds"
            const members = c[field].includes(payload.messageId) ? c[field] : [...c[field], payload.messageId]
            const settlingMessageIds =
              payload.settling && !c.settlingMessageIds.includes(payload.messageId)
                ? [...c.settlingMessageIds, payload.messageId]
                : c.settlingMessageIds
            if (members === c[field] && settlingMessageIds === c.settlingMessageIds) return c
            return { ...c, [field]: members, settlingMessageIds }
          })
      )
      queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, payload.conversationId) })
      queryClient.invalidateQueries({ queryKey: conversationKeys.byId(workspaceId, payload.conversationId) })
    }

    const handleMessageReassigned = (payload: ConversationMessageReassignedPayload) => {
      if (payload.streamId !== streamId) return
      for (const conversationId of [payload.fromConversationId, payload.toConversationId]) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, conversationId) })
        queryClient.invalidateQueries({ queryKey: conversationKeys.byId(workspaceId, conversationId) })
      }
    }

    const eventSource = syncEngine?.getLiveEventSource() ?? socket
    eventSource.on("conversation:created", handleCreated)
    eventSource.on("conversation:updated", handleUpdated)
    eventSource.on("conversation:message_assigned", handleMessageAssigned)
    eventSource.on("conversation:message_reassigned", handleMessageReassigned)

    return () => {
      eventSource.off("conversation:created", handleCreated)
      eventSource.off("conversation:updated", handleUpdated)
      eventSource.off("conversation:message_assigned", handleMessageAssigned)
      eventSource.off("conversation:message_reassigned", handleMessageReassigned)
    }
  }, [socket, syncEngine, workspaceId, streamId, status, limit, enabled, queryClient])

  return {
    conversations,
    isLoading,
    listPending,
    error,
    refetch,
  }
}

const MAX_CONVERSATION_READS_IN_FLIGHT = 4

function presentConversations(results: UseQueryResult<ConversationWithStaleness>[]) {
  return {
    conversations: results.flatMap((result) => (result.data ? [result.data] : [])),
    failedReads: results.filter((result) => result.status === "error").length,
  }
}

export function useConversationsById(
  workspaceId: string,
  conversationIds: readonly string[],
  options?: { enabled?: boolean }
): ConversationWithStaleness[] {
  const { enabled = true } = options ?? {}
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const reconnectCount = useSocketReconnectCount()
  const syncEngine = useOptionalSyncEngine()
  const queryEnabled = enabled && !!workspaceId

  const states = conversationIds.map((conversationId) => {
    const state = queryClient.getQueryState(conversationKeys.byId(workspaceId, conversationId))
    if (state?.fetchStatus === "fetching") return "fetching"
    return state?.data !== undefined || state?.status === "error" ? "settled" : "waiting"
  })
  let requestSlots = MAX_CONVERSATION_READS_IN_FLIGHT - states.filter((state) => state === "fetching").length
  const { conversations } = useQueries({
    queries: conversationIds.map((conversationId, index) => ({
      queryKey: conversationKeys.byId(workspaceId, conversationId),
      queryFn: () => conversationService.getById(workspaceId, conversationId),
      enabled: queryEnabled && (states[index] !== "waiting" || requestSlots-- > 0),
      staleTime: Infinity,
      refetchOnReconnect: false,
    })),
    combine: presentConversations,
  })

  const idsKey = conversationIds.join(",")
  useEffect(() => {
    if (reconnectCount === 0 || !queryEnabled || syncEngine || idsKey === "") return
    for (const conversationId of idsKey.split(",")) {
      void queryClient.invalidateQueries({ queryKey: conversationKeys.byId(workspaceId, conversationId) })
    }
  }, [reconnectCount, queryEnabled, syncEngine, idsKey, queryClient, workspaceId])

  return queryEnabled ? conversations : EMPTY_CONVERSATIONS
}

export function useReassignConversationMessage(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ messageId, toConversationId }: { messageId: string; toConversationId: string }) =>
      conversationService.reassignMessage(workspaceId, toConversationId, messageId),
    showResult: ({ conversation, previousConversation }) => {
      const updatedById = new Map(
        [conversation, ...(previousConversation ? [previousConversation] : [])].map((c) => [c.id, c])
      )
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) =>
          old?.map((c) => {
            const incoming = updatedById.get(c.id)
            return incoming ? mergeConversationByTitleRevision(c, incoming) : c
          })
      )
      void mergeBoardConversation(workspaceId, conversation.id, conversation)
      if (previousConversation) void mergeBoardConversation(workspaceId, previousConversation.id, previousConversation)
      queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, conversation.id) })
      if (previousConversation) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, previousConversation.id) })
      }
    },
  })
}

export function useSettleConversationMessage(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ messageId, conversationId }: { messageId: string; conversationId: string }) =>
      conversationService.settleMessage(workspaceId, conversationId, messageId),
    showResult: ({ conversation, settlingMessageIds }) => {
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) =>
          old?.map((c) => (c.id === conversation.id ? mergeConversationByTitleRevision(c, conversation) : c))
      )
      void mergeBoardConversation(workspaceId, conversation.id, conversation, settlingMessageIds)
      const boardPostKey = conversationKeys.boardPost(workspaceId, conversation.id)
      if (queryClient.getQueryData(boardPostKey)) {
        queryClient.setQueryData<BoardPost>(boardPostKey, (prev) =>
          prev
            ? {
                ...prev,
                conversation: mergeConversationByTitleRevision(prev.conversation, conversation),
                settlingMessageIds,
              }
            : prev
        )
      }
    },
  })
}

export function useReassignMessagesToConversation(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({
      messageIds,
      targetConversationId,
    }: {
      messageIds: string[]
      targetConversationId?: string | null
    }) => conversationService.reassignMessages(workspaceId, { streamId, messageIds, targetConversationId }),
    showResult: ({ conversation, sourceConversations }) => {
      const updatedById = new Map([conversation, ...sourceConversations].map((c) => [c.id, c]))
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) => {
          if (!old) return old
          const merged = old.map((c) => {
            const incoming = updatedById.get(c.id)
            return incoming ? mergeConversationByTitleRevision(c, incoming) : c
          })
          return old.some((c) => c.id === conversation.id) ? merged : [...merged, conversation]
        }
      )
      for (const id of [conversation.id, ...sourceConversations.map((c) => c.id)]) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, id) })
      }
    },
  })
}

export function useProposeSplit(workspaceId: string) {
  const conversationService = useConversationService()
  return useActionMutation({
    mutationFn: (conversationId: string) => conversationService.proposeSplit(workspaceId, conversationId),
    resultShownBy: "the caller renders the returned proposal for confirmation",
  })
}

export function useApplySplit(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ conversationId, groups }: { conversationId: string; groups: SplitGroupInput[] }) =>
      conversationService.applySplit(workspaceId, conversationId, groups),
    showResult: ({ conversation, newConversations }) => {
      const updatedById = new Map([conversation, ...newConversations].map((c) => [c.id, c]))
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) => {
          if (!old) return old
          const merged = old.map((c) => {
            const incoming = updatedById.get(c.id)
            return incoming ? mergeConversationByTitleRevision(c, incoming) : c
          })
          const present = new Set(old.map((c) => c.id))
          return [...merged, ...newConversations.filter((c) => !present.has(c.id))]
        }
      )
      for (const id of [conversation.id, ...newConversations.map((c) => c.id)]) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, id) })
      }
    },
  })
}

type ConversationPatch = { topicSummary?: string; status?: "active" | "resolved" }
type PatchableConversation = Partial<
  Pick<ConversationWithStaleness, "topicSummary" | "topicSummaryRevision" | "status">
>

function patchConversation<T extends PatchableConversation>(
  conversation: T,
  { topicSummary, status }: ConversationPatch
): T {
  return {
    ...conversation,
    ...(topicSummary !== undefined
      ? { topicSummary, topicSummaryRevision: (conversation.topicSummaryRevision ?? 0) + 1 }
      : {}),
    ...(status !== undefined ? { status } : {}),
  }
}

function unpatchConversation<T extends PatchableConversation>(current: T, before: T, patch: ConversationPatch): T {
  const patched = patchConversation(before, patch)
  const titleIsPatched =
    current.topicSummary === patched.topicSummary && current.topicSummaryRevision === patched.topicSummaryRevision
  return {
    ...current,
    ...(titleIsPatched ? { topicSummary: before.topicSummary, topicSummaryRevision: before.topicSummaryRevision } : {}),
    ...(current.status === patched.status ? { status: before.status } : {}),
  }
}

function updateRow<T extends { id: string }>(rows: T[], conversationId: string, update: (row: T) => T): T[] {
  return rows.map((row) => (row.id === conversationId ? update(row) : row))
}

const streamMapQueries = (workspaceId: string) => ({
  predicate: (query: Query) => query.queryKey[1] === workspaceId && query.queryKey[3] === "stream-map",
})

export function useUpdateConversation(workspaceId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({
      conversationId,
      topicSummary,
      status,
    }: {
      conversationId: string
      topicSummary?: string
      status?: "active" | "resolved"
    }) => conversationService.updateConversation(workspaceId, conversationId, { topicSummary, status }),
    onMutate: async ({ conversationId, topicSummary, status }) => {
      const optimistic = <T extends PatchableConversation>(conversation: T): T =>
        patchConversation(conversation, { topicSummary, status })
      const listsKey = [...conversationKeysRoot, "list", workspaceId] as const
      const byIdKey = conversationKeys.byId(workspaceId, conversationId)
      await Promise.all([
        queryClient.cancelQueries({ queryKey: listsKey }),
        queryClient.cancelQueries({ queryKey: byIdKey }),
        queryClient.cancelQueries(streamMapQueries(workspaceId)),
      ])
      const prevLists = queryClient.getQueriesData<StreamConversation[]>({ queryKey: listsKey })
      queryClient.setQueriesData<StreamConversation[]>(
        { queryKey: listsKey },
        (old) => old && updateRow(old, conversationId, optimistic)
      )
      const prevMaps = queryClient.getQueriesData<StreamConversationMap>(streamMapQueries(workspaceId))
      queryClient.setQueriesData<StreamConversationMap>(
        streamMapQueries(workspaceId),
        (old) => old && { ...old, conversations: updateRow(old.conversations, conversationId, optimistic) }
      )
      const prevById = queryClient.getQueryData<ConversationWithStaleness>(byIdKey)
      if (prevById) queryClient.setQueryData(byIdKey, optimistic(prevById))
      const prevRow = await db.conversations.get([workspaceId, conversationId])
      if (prevRow) {
        await db.conversations.put({
          ...prevRow,
          conversation: optimistic(prevRow.conversation),
          _status: "pending",
        })
      }
      const boardPostKey = conversationKeys.boardPost(workspaceId, conversationId)
      const prevQuery = queryClient.getQueryData<BoardPost>(boardPostKey)
      if (prevQuery) {
        queryClient.setQueryData<BoardPost>(boardPostKey, {
          ...prevQuery,
          conversation: optimistic(prevQuery.conversation),
        })
      }
      return { prevRow, prevQuery, prevLists, prevMaps, prevById, conversationId }
    },
    onError: (_error, { conversationId, topicSummary, status }, ctx) => {
      if (ctx?.prevRow) void db.conversations.put(ctx.prevRow)
      if (ctx?.prevQuery)
        queryClient.setQueryData(conversationKeys.boardPost(workspaceId, conversationId), ctx.prevQuery)
      const undo =
        <T extends PatchableConversation & { id: string }>(rows: T[] | undefined) =>
        (current: T): T => {
          const before = rows?.find((row) => row.id === conversationId)
          return before ? unpatchConversation(current, before, { topicSummary, status }) : current
        }
      for (const [key, list] of ctx?.prevLists ?? []) {
        queryClient.setQueryData<StreamConversation[]>(key, (old) => old && updateRow(old, conversationId, undo(list)))
      }
      for (const [key, map] of ctx?.prevMaps ?? []) {
        queryClient.setQueryData<StreamConversationMap>(
          key,
          (old) =>
            old && { ...old, conversations: updateRow(old.conversations, conversationId, undo(map?.conversations)) }
        )
      }
      void queryClient.invalidateQueries(streamMapQueries(workspaceId))
      const prevById = ctx?.prevById
      if (prevById) {
        queryClient.setQueryData<ConversationWithStaleness>(
          conversationKeys.byId(workspaceId, conversationId),
          (old) => old && undo([prevById])(old)
        )
      }
      toast.error("Couldn't update the conversation")
    },
    showResult: ({ conversation }, { conversationId }) => {
      void mergeBoardConversation(workspaceId, conversationId, conversation)
      const revision = conversation.topicSummaryRevision
      if (revision !== undefined) {
        queryClient.setQueriesData<StreamConversationMap>(
          streamMapQueries(workspaceId),
          (old) =>
            old && {
              ...old,
              conversations: updateRow(old.conversations, conversationId, (row) =>
                isOlderTitleRevision(revision, row.topicSummaryRevision)
                  ? row
                  : { ...row, topicSummary: conversation.topicSummary, topicSummaryRevision: revision }
              ),
            }
        )
      }
      const boardPostKey = conversationKeys.boardPost(workspaceId, conversationId)
      if (queryClient.getQueryData(boardPostKey)) {
        queryClient.setQueryData<BoardPost>(boardPostKey, (prev) =>
          prev ? { ...prev, conversation: mergeConversationByTitleRevision(prev.conversation, conversation) } : prev
        )
      }
    },
  })
}

export function useBoardExclusions(workspaceId: string) {
  const conversationService = useConversationService()
  const query = useQuery({
    queryKey: [...conversationKeys.all, "exclusions", workspaceId] as const,
    queryFn: () => conversationService.getBoardExclusions(workspaceId),
    refetchOnReconnect: true,
    staleTime: 60_000,
  })
  useEffect(() => {
    if (query.data) void seedBoardExclusions(workspaceId, query.data)
  }, [query.data, workspaceId])
  return query
}

export function useHideConversation(workspaceId: string) {
  const conversationService = useConversationService()
  return useActionMutation({
    mutationFn: (conversationId: string) => conversationService.hideConversation(workspaceId, conversationId),
    onMutate: async (conversationId: string) => {
      const prev = await db.boardHiddenConversations.get([workspaceId, conversationId])
      await putHidden(workspaceId, conversationId, Date.now())
      return { conversationId, prev }
    },
    onError: (_error, conversationId, ctx) => {
      if (ctx?.prev) void putHidden(workspaceId, conversationId, ctx.prev.hiddenAt)
      else void deleteHidden(workspaceId, conversationId)
      toast.error("Couldn't hide from the board")
    },
    showResult: ({ hiddenAt }, conversationId) => {
      void putHidden(workspaceId, conversationId, Date.parse(hiddenAt))
    },
  })
}

export function useUnhideConversation(workspaceId: string) {
  const conversationService = useConversationService()
  return useActionMutation({
    mutationFn: (conversationId: string) => conversationService.unhideConversation(workspaceId, conversationId),
    onMutate: async (conversationId: string) => {
      const prev = await db.boardHiddenConversations.get([workspaceId, conversationId])
      await deleteHidden(workspaceId, conversationId)
      return { conversationId, prev }
    },
    onError: (_error, conversationId, ctx) => {
      if (ctx?.prev) void putHidden(workspaceId, conversationId, ctx.prev.hiddenAt)
      toast.error("Couldn't unhide")
    },
  })
}

export function useMuteStream(workspaceId: string) {
  const conversationService = useConversationService()
  return useActionMutation({
    mutationFn: (streamId: string) => conversationService.muteStream(workspaceId, streamId),
    onMutate: (streamId: string) => {
      void putMuted(workspaceId, streamId)
      return { streamId }
    },
    onError: (_error, streamId) => {
      void deleteMuted(workspaceId, streamId)
      toast.error("Couldn't mute the stream")
    },
  })
}

export function useUnmuteStream(workspaceId: string) {
  const conversationService = useConversationService()
  return useActionMutation({
    mutationFn: (streamId: string) => conversationService.unmuteStream(workspaceId, streamId),
    onMutate: (streamId: string) => {
      void deleteMuted(workspaceId, streamId)
      return { streamId }
    },
    onError: (_error, streamId) => {
      void putMuted(workspaceId, streamId)
      toast.error("Couldn't unmute the stream")
    },
  })
}

export function useSplitThread(workspaceId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ conversationId, threadStreamId }: { conversationId: string; threadStreamId: string }) =>
      conversationService.splitThread(workspaceId, conversationId, threadStreamId),
    resultShownBy: "refetch: onSuccess invalidates the board feed; conversation events converge the card",
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...conversationKeys.all, "workspaceList", workspaceId] })
    },
    onError: () => {
      toast.error("Couldn't split the thread. Try again.")
    },
  })
}
