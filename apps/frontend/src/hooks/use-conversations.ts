import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  useConversationService,
  useMessageService,
  useSocket,
  useSocketReconnectCount,
  createDraftPanelId,
} from "@/contexts"
import { db } from "@/db"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { seedBoardPosts, useBoardPost, mergeBoardConversation, putOptimisticBoardPost } from "@/stores/board-store"
import { seedBoardExclusions, putHidden, deleteHidden, putMuted, deleteMuted } from "@/stores/board-exclusions-store"
import type { BoardViewPost } from "./use-stable-board-view"
import { useDraftScratchpads } from "./use-draft-scratchpads"
import { useQueueDraftMessage } from "./use-queue-draft-message"
import { generateClientId } from "./use-stream-or-draft"
import { generateConversationId } from "@/lib/ids"
import { mergeConversationByTitleRevision } from "@/lib/title-merge"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { type AttachmentSummary } from "./create-optimistic-bootstrap"
import type { SplitGroupInput } from "@/api/conversations"
import { ApiError } from "@/api/client"
import { planBoardReply, type BoardReplyPlan } from "@/lib/board/reply-plan"
import { StreamTypes } from "@threahq/types"
import type {
  BoardLens,
  BoardPost,
  BoardScopeStreamType,
  CompanionMode,
  ConversationWithStaleness,
  ConversationStatus,
  JSONContent,
  StreamConversation,
} from "@threahq/types"

/**
 * Where a board post lands: an existing channel/DM the user picked, or a
 * brand-new scratchpad created for the post (`companionMode` distinguishes a
 * companion AI scratchpad from a plain quick note).
 */
export type BoardPostTarget =
  | { type: "stream"; streamId: string }
  | { type: "newScratchpad"; companionMode: CompanionMode }

export interface CreateBoardPostInput {
  target: BoardPostTarget
  contentJson: JSONContent
  attachmentIds?: string[]
  /** Full attachment summaries (not just ids) so the optimistic card renders
   *  thumbnails immediately instead of popping them in on refetch. */
  attachments?: AttachmentSummary[]
}

/** Shared stable empty list so a disabled/loading query returns one identity. */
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
  /** One workspace's board feed lists, whatever filters — the invalidation prefix. */
  workspaceLists: (workspaceId: string) => [...conversationKeysRoot, "workspaceList", workspaceId] as const,
  byId: (workspaceId: string, conversationId: string) =>
    [...conversationKeys.all, "detail", workspaceId, conversationId] as const,
  messages: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "messages"] as const,
  boardMessages: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "board-messages"] as const,
  boardPost: (workspaceId: string, conversationId: string) =>
    [...conversationKeysRoot, workspaceId, conversationId, "board-post"] as const,
}

interface ConversationCreatedPayload {
  workspaceId: string
  streamId: string
  conversation: ConversationWithStaleness
  /** For thread conversations, the parent channel's stream ID */
  parentStreamId?: string
  /** Omitted by emitters that don't read settling state (unchanged); `[]` means none settling. */
  settlingMessageIds?: string[]
}

interface ConversationUpdatedPayload {
  workspaceId: string
  streamId: string
  conversationId: string
  conversation: ConversationWithStaleness
  /** For thread conversations, the parent channel's stream ID */
  parentStreamId?: string
  /** Omitted by emitters that don't read settling state (unchanged); `[]` means none settling. */
  settlingMessageIds?: string[]
}

interface ConversationMessageAssignedPayload {
  workspaceId: string
  streamId: string
  messageId: string
  conversationId: string
  isPrimary: boolean
  reason: string
  /** For thread messages, the parent channel's stream ID. */
  parentStreamId?: string
  /** True when the placement is provisional (a warm-conversation attach awaiting the extractor). */
  settling?: boolean
}

interface ConversationMessageReassignedPayload {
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

/**
 * Cross-stream conversation feed for the workspace board, keyset-paginated.
 *
 * This is the board's FETCH/SEED engine, not its read authority: every fetched
 * page is written into the `conversations` IDB store (subscribe-then-fetch,
 * INV-53), and the board renders reactively from IDB via `useBoardPosts` — the
 * same rails the timeline rides. Live `conversation:*` events (gate-applied in
 * `registerWorkspaceSocketHandlers`) and optimistic writes re-sort the IDB feed
 * in place without a refetch; this query just keeps the head fresh on open and
 * pages older cards in. `refetchOnReconnect` is left ON as the catch-up backstop
 * for the unsynced board surface.
 */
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
  // Canonicalize the scopes for the query key: order-insensitive, and re-split
  // so the key holds stable primitive-derived arrays rather than the caller's
  // per-render array identities.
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

  // Seed IDB from whatever pages are loaded so the reactive board reflects the
  // server snapshot. `bulkPut` reconciles cards in place — it never clears rows
  // a page omits, so live/optimistic rows outside the fetched window survive.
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

/**
 * Author a board post through the STANDARD message send — a post is just a
 * message; there is no board-specific endpoint.
 *
 *  - Existing channel/DM: declare a fresh conversation
 *    (`conversation: { intent: "new" }`), which the backend creates synchronously
 *    in the send's transaction so the board reflects it immediately. The send
 *    carries a `clientMessageId` so a retried request can't double-post.
 *  - New scratchpad / quick note: reuse the same draft-scratchpad +
 *    promote-on-send components the sidebar uses (`createScratchpad` +
 *    `queueDraftMessage`). The server scratchpad row is born WITH its first
 *    message via `promoteDraft` — never created empty — and the durable queue
 *    keys the send by clientId (idempotent on retry). A fresh scratchpad's first
 *    message is trivially a new conversation, which the boundary extractor mints,
 *    so no directive is needed on this path.
 *
 * On success the board feed is invalidated so the just-created conversation
 * appears (the board has no socket subscription yet).
 */
export function useCreateBoardPost(workspaceId: string) {
  const messageService = useMessageService()
  const { createScratchpad } = useDraftScratchpads(workspaceId)
  const { queueDraftMessage, currentUserId } = useQueueDraftMessage(workspaceId)
  const queryClient = useQueryClient()
  const streams = useWorkspaceStreams(workspaceId)

  return useMutation({
    mutationFn: async ({ target, contentJson, attachmentIds, attachments }: CreateBoardPostInput) => {
      if (target.type === "newScratchpad") {
        const draftId = await createScratchpad(target.companionMode)
        // Mint the conversation id up front so the card can land the instant the
        // composer clears (below) and the send honors the same id — the card
        // reconciles by it, no promote+send wait, no temp-id swap.
        const conversationId = generateConversationId()
        const { clientId } = await queueDraftMessage(
          { contentJson, attachmentIds, attachments },
          {
            workspaceId,
            streamId: draftId,
            streamCreation: { type: StreamTypes.SCRATCHPAD, companionMode: target.companionMode },
            draftId,
            // Declare the fresh conversation with our client-minted id so the
            // promote-on-send backend assigns it synchronously (honoring the id)
            // instead of leaving it to the async extractor. `intent: "new"` because
            // an authored post is always a new topic boundary.
            conversation: { intent: "new", conversationId },
          }
        )

        // Slot the card at composer-clear, keyed by the minted conversation id —
        // a new scratchpad post appears immediately, like a timeline optimistic
        // message, rather than after the promote+send round-trips. It's a stub
        // under the DRAFT stream id (rootStreamType scratchpad); the queue drain
        // refines it with the real stream/message ids + server-resolved markdown
        // post-promotion, and the echo/refetch clears `_status` — all by the same
        // id. Best-effort: a local IDB failure must not fail the send. A cancelled
        // send drops the stub via `deleteOptimisticBoardPost` (see deleteMessage).
        if (currentUserId) {
          try {
            await putOptimisticBoardPost(workspaceId, {
              conversationId,
              messageId: clientId,
              streamId: draftId,
              authorId: currentUserId,
              contentMarkdown: serializeToMarkdown(contentJson),
              rootStreamId: draftId,
              rootStreamType: StreamTypes.SCRATCHPAD,
              createdAt: new Date().toISOString(),
              attachments,
            })
          } catch (err) {
            console.error("Failed to seed optimistic board post at composer-clear", err)
          }
        }
        return conversationId
      }

      const { message, conversationId } = await messageService.create(workspaceId, target.streamId, {
        streamId: target.streamId,
        contentJson,
        attachmentIds,
        clientMessageId: generateClientId(),
        conversation: { intent: "new" },
      })

      // Slot the card the instant the send returns, keyed by the real conversation
      // id the backend minted synchronously — so it's on screen as the composer
      // clears, not after the echo + board-head refetch. Reconciled in place by
      // both (same id, `_status` cleared). A channel/DM is its own effective root.
      // Best-effort: the message is already committed server-side, so a local IDB
      // write failure must not fail the send (which would risk a duplicate resend).
      const stream = streams.find((s) => s.id === target.streamId)
      if (conversationId && currentUserId && stream) {
        try {
          await putOptimisticBoardPost(workspaceId, {
            conversationId,
            messageId: message.id,
            streamId: target.streamId,
            authorId: currentUserId,
            // Server-resolved markdown (mentions → ids, INV-64), not a client
            // re-serialize that could show a bare `@slug` until reconcile — matches
            // the drain path.
            contentMarkdown: message.contentMarkdown,
            rootStreamId: stream.rootStreamId ?? stream.id,
            rootStreamType: stream.type as BoardScopeStreamType,
            createdAt: message.createdAt,
            attachments,
          })
        } catch (err) {
          console.error("Failed to seed optimistic board post", err)
        }
      }
      return conversationId
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...conversationKeys.all, "workspaceList", workspaceId] })
    },
  })
}

export interface ReplyToBoardPostInput {
  /** The post's conversation — supplies the host stream and the attach target. */
  conversation: Pick<ConversationWithStaleness, "id" | "streamId">
  /** The post's opening message id — the thread parent for a lone-message reply. */
  openingMessageId: string | null
  /** Host stream type (`channel` | `dm` | `scratchpad` | `thread` | undefined). */
  hostStreamType: string | undefined
  /** Count of messages in the conversation, deciding the lone-root case. */
  messageCount: number
  /**
   * The conversation's most-recently-active stream — its latest message's stream
   * (a conversation can span its root + threads, one root). A continuation targets
   * this, not the anchor: once a conversation has moved into a thread, replying in
   * the root would re-interleave the channel; continuation is recency-biased.
   * Omit to fall back to the conversation's anchor stream.
   */
  lastActiveStreamId?: string | null
  contentJson: JSONContent
  attachmentIds?: string[]
  /** Full attachment info for the optimistic event so files render in place. */
  attachments?: AttachmentSummary[]
  /** Queue for the linked session's next turn instead of delivering now (`/enqueue`). */
  enqueue?: true
}

/**
 * Reply to a board post from the feed, routed by {@link planBoardReply}. Eager
 * and offline-first: the reply is written as an optimistic `message_created`
 * event into the same `db.events` rail the card reads (and a durable pending row
 * the background queue drains), so it shows the instant the user sends — no
 * round-trip — exactly like a stream send. The server echo swaps the optimistic
 * event for the real one. Returns the resolved plan for the caller. Both kinds
 * render in place: a `convertToThread` reply lands in a thread off the opener but
 * joins the SAME conversation (no card swap), and an `intoConversation` reply
 * attaches to the conversation directly — each is tagged with the conversation so
 * it shows under the card that produced it (see `useQueueDraftMessage` /
 * `useBoardCardMessages`).
 */
export function useReplyToBoardPost(workspaceId: string) {
  const { queueDraftMessage } = useQueueDraftMessage(workspaceId)

  return useMutation({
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
        // Promote a draft thread off the opener, mirroring the timeline's
        // thread-reply path (`stream-panel.tsx`): the queue create-or-finds the
        // thread (idempotent server-side on (parentStreamId, parentMessageId))
        // then sends into it. The `threadFromMessage` directive attaches this reply
        // to the SAME source conversation as a cross-stream member (root opener +
        // thread reply, one root), so the board keeps one card and the reply renders
        // in place. A lone channel/DM root is never E2E, so no sealing.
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

      // Recency-biased continuation: target the conversation's most-recently-active
      // stream (the thread, if it has moved there), not its anchor — posting into
      // the anchor root would re-interleave the channel a convert avoided.
      // The same-root `existing` guard accepts a reply from
      // any stream under the conversation's root.
      await queueDraftMessage(input, {
        workspaceId,
        streamId: lastActiveStreamId ?? conversation.streamId,
        conversation: { intent: "existing", conversationId: conversation.id },
      })
      return { plan }
    },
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
  /** The post projection for the conversation panel, or null until it resolves. */
  post: BoardViewPost | null
  /** True only before any source (the reactive store or the by-id fetch) resolves. */
  isLoading: boolean
  /** The server answered 404 — gone, emptied, or not readable. Terminal; retrying won't help. */
  notFound: boolean
  /**
   * The fetch failed for any other reason (5xx, transport, auth blip). NOT
   * terminal: `retry: false` makes a single failure final for this query, so a
   * caller that destroys state on failure would do it on one bad response.
   */
  loadFailed: boolean
  refetch: () => void
}

/**
 * The board post backing the conversation side panel (Mechanism B), reachable by
 * id from any surface. Prefers the reactive board-store row — already live and
 * already feeding the board — and falls back to a by-id fetch when the panel is
 * opened without the board feed having seeded it (a `/s/:id` deep-link or the
 * in-stream conversation list). The fetched projection is held in query cache,
 * NOT seeded into the board store, so opening a conversation panel never surfaces
 * a spurious card / "N new" bump on the board. Either way the panel body reads
 * live message rows off the `db.events` rail (use-board-card-messages), so a
 * synthesized projection still fills in and patches in place.
 */
export function useConversationBoardPost(workspaceId: string, conversationId: string | null): ConversationBoardPost {
  const conversationService = useConversationService()
  const cached = useBoardPost(workspaceId, conversationId)
  // Fetch only once the store has resolved to genuinely no row (`null`, not the
  // still-loading `undefined`) — a card already on the board never round-trips.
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
  // Only a 404 (gone/empty/cross-workspace) is a verdict about the conversation.
  // Everything else is a failed request: callers that discard state on the answer
  // must not act on a 502 or a token-refresh blip.
  const failed = shouldFetch && isError
  const notFound = failed && ApiError.isApiError(error) && error.status === 404
  const isLoading = cached === undefined || (shouldFetch && fetchLoading)
  return { post: null, isLoading, notFound, loadFailed: failed && !notFound, refetch: () => void refetch() }
}

/** The stream a timeline's conversation membership comes from: a thread's root, a channel or DM itself, nothing for other types. */
export function conversationMembershipStreamId(
  stream: { id: string; type: string; rootStreamId?: string | null } | undefined
): string | null {
  if (!stream) return null
  if (stream.type === StreamTypes.THREAD) return stream.rootStreamId ?? null
  return stream.type === StreamTypes.CHANNEL || stream.type === StreamTypes.DM ? stream.id : null
}

function streamConversationsQuery(
  conversationService: ReturnType<typeof useConversationService>,
  workspaceId: string,
  streamId: string,
  filter: { status?: ConversationStatus; limit?: number }
) {
  return {
    queryKey: conversationKeys.list(workspaceId, streamId, filter),
    queryFn: () => conversationService.listByStream(workspaceId, streamId, filter),
    // Reconnect-driven refetch is owned by the INV-53 effect in
    // `useConversations`, which listens to socket reconnects (the authoritative
    // signal — a socket can resubscribe without `navigator.onLine` flipping).
    // Suppress TanStack's network-online refetch so a coincident wake-from-sleep
    // doesn't fire two HTTP requests for the same recovery.
    refetchOnReconnect: false,
  }
}

/** Only the unfiltered list is the stream's whole list, so only it is persisted and read back. */
function isWholeStreamList(filter: unknown): boolean {
  const { status, limit } = (filter ?? {}) as { status?: unknown; limit?: unknown }
  return status === undefined && limit === undefined
}

/**
 * Keeps `db.streamConversations` equal to each stream's whole list in the query
 * cache. Every write lands here — the fetch, the `conversation:*` handlers and
 * the mutations' `setQueryData` — so none of them writes the store itself.
 */
export function usePersistStreamConversations() {
  const queryClient = useQueryClient()
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") return
        const [root, kind, workspaceId, streamId, filter] = event.query.queryKey as readonly unknown[]
        if (root !== conversationKeysRoot[0] || kind !== "list" || !isWholeStreamList(filter)) return
        const conversations = event.query.state.data as StreamConversation[] | undefined
        if (!conversations) return
        void db.streamConversations.put({
          workspaceId: workspaceId as string,
          streamId: streamId as string,
          conversations,
          _cachedAt: Date.now(),
        })
      }),
    [queryClient]
  )
}

/**
 * Starts the whole-list fetch for the streams on screen alongside their
 * bootstraps, so an open with nothing cached is not waiting on a request that
 * only began when its timeline mounted.
 */
export function usePrefetchStreamConversations(workspaceId: string, streamIds: string[]) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const streams = useWorkspaceStreams(workspaceId)
  const targets = useMemo(() => {
    const onScreen = new Set(streamIds)
    const ids = streams
      .filter((stream) => onScreen.has(stream.id))
      .map((stream) => conversationMembershipStreamId(stream))
      .filter((id): id is string => id !== null)
    return [...new Set(ids)].sort().join(",")
  }, [streams, streamIds])
  useEffect(() => {
    if (!targets) return
    for (const streamId of targets.split(",")) {
      void queryClient.prefetchQuery(streamConversationsQuery(conversationService, workspaceId, streamId, {}))
    }
  }, [targets, workspaceId, queryClient, conversationService])
}

export function useConversations(workspaceId: string, streamId: string, options?: UseConversationsOptions) {
  const { status, limit, enabled = true } = options ?? {}
  const conversationService = useConversationService()
  const queryClient = useQueryClient()
  const socket = useSocket()
  const reconnectCount = useSocketReconnectCount()
  // Optional: conversation overlays can mount outside the workspace SyncEngine provider.
  const syncEngine = useOptionalSyncEngine()
  const queryEnabled = enabled && !!workspaceId && !!streamId

  // The persisted whole list stands in until the request answers, so the first
  // paint already has the membership the last session saw.
  const readsLocalCopy = queryEnabled && isWholeStreamList({ status, limit })
  const localCopyKey = `${workspaceId}:${streamId}`
  const [localCopy, setLocalCopy] = useState<{ key: string; conversations: StreamConversation[] | null } | null>(null)
  useEffect(() => {
    if (!readsLocalCopy) return
    if (queryClient.getQueryData(conversationKeys.list(workspaceId, streamId, {})) !== undefined) return
    let cancelled = false
    const settle = (conversations: StreamConversation[] | null) => {
      if (!cancelled) setLocalCopy({ key: `${workspaceId}:${streamId}`, conversations })
    }
    db.streamConversations.get([workspaceId, streamId]).then(
      (row) => settle(row?.conversations ?? null),
      (error) => {
        console.error("[useConversations] Reading the stream's cached conversation list failed", error)
        settle(null)
      }
    )
    return () => {
      cancelled = true
    }
  }, [readsLocalCopy, workspaceId, streamId, queryClient])
  const cachedConversations = localCopy?.key === localCopyKey ? localCopy.conversations : undefined

  const {
    data: list,
    isLoading,
    error,
    refetch,
    status: queryStatus,
    fetchStatus,
  } = useQuery({
    ...streamConversationsQuery(conversationService, workspaceId, streamId, { status, limit }),
    enabled: queryEnabled,
  })
  // The local copy also covers a failed or offline request. Stable empty
  // fallback: a fresh `[]` here would change identity every render while the
  // query is disabled/loading, defeating downstream `useMemo`s keyed on the
  // list (e.g. the overlay model rebuild) and re-rendering every consumer of
  // the derived map.
  const conversations = list ?? cachedConversations ?? EMPTY_CONVERSATIONS

  // Pending until there is a list to group by: the local copy, or the
  // request's answer when nothing is cached. A failed or paused (offline)
  // request with nothing cached has nothing more to wait for.
  const listPending =
    queryEnabled &&
    list === undefined &&
    !cachedConversations &&
    ((readsLocalCopy && cachedConversations === undefined) || (queryStatus !== "error" && fetchStatus !== "paused"))

  // INV-53: invalidate bootstrap on resubscribe (reconnect) so any events
  // missed during the disconnect are reconciled from the server.
  //
  // When a SyncEngine is mounted its workspace catch-up cursor replays the
  // missed conversation events (stream-scoped sync-log entries) through the
  // gate-registered handlers, so the blanket invalidation is redundant there.
  // Mounts outside the SyncEngine provider (no engine) keep this healing.
  useEffect(() => {
    if (reconnectCount === 0 || !workspaceId || !streamId || !enabled) return
    if (syncEngine) return
    queryClient.invalidateQueries({ queryKey: conversationKeys.list(workspaceId, streamId, { status, limit }) })
  }, [reconnectCount, workspaceId, streamId, status, limit, enabled, queryClient, syncEngine])

  useEffect(() => {
    if (!socket || !workspaceId || !streamId || !enabled) return

    const handleCreated = (payload: ConversationCreatedPayload) => {
      // Accept events for this stream OR thread conversations whose parent is this stream
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return

      const created: StreamConversation = {
        ...payload.conversation,
        settlingMessageIds: payload.settlingMessageIds ?? [],
      }
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, { status, limit }),
        (old: StreamConversation[] | undefined) => {
          // No list yet: a one-row list is not the stream's list, and the
          // store would persist it as the whole one.
          if (!old) return old
          if (old.some((c) => c.id === created.id)) return old
          return [...old, created]
        }
      )
    }

    const handleUpdated = (payload: ConversationUpdatedPayload) => {
      // Accept events for this stream OR thread conversations whose parent is this stream
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return

      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, { status, limit }),
        (old: StreamConversation[] | undefined) => {
          if (!old) return old
          // For thread conversations viewed from parent channel, add if not present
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

    // Per-message membership updates. The conversation aggregate (with the
    // updated messageIds/secondaryMessageIds arrays) already flows through
    // `conversation:updated` for the touched conv(s), so the list shape is
    // refreshed by `handleUpdated` above. These finer-grained events drive
    // the per-conv messages query — when a message is added or moved, the
    // expanded `ConversationMessages` panel needs to refetch so its row set
    // reflects the new membership.
    const handleMessageAssigned = (payload: ConversationMessageAssignedPayload) => {
      if (payload.streamId !== streamId && payload.parentStreamId !== streamId) return
      // Reflect the new membership in the list aggregate immediately so the
      // message→conversation map (and "Show in conversation") updates from this
      // per-message event, not only when the heavier `conversation:updated`
      // aggregate replace lands. Idempotent: skip when the id is already
      // present, append to the field its primacy selects.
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
    }

    const handleMessageReassigned = (payload: ConversationMessageReassignedPayload) => {
      if (payload.streamId !== streamId) return
      queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, payload.fromConversationId) })
      queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, payload.toConversationId) })
    }

    // In active sync mode, register through the engine's event gate so
    // these handlers receive catch-up replays and respect buffer-and-splice
    // ordering exactly like engine-owned handlers — conversation events are
    // stream-scoped sync-log entries, and a raw-socket registration would
    // never see them replayed after a gap.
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

/**
 * User correction from the conversation overlay: move a message's primary
 * membership to another conversation. The server response carries both
 * updated conversations, which are written straight into the list cache so
 * the overlay recolors immediately — the `conversation:updated` socket
 * events that follow are idempotent overwrites of the same rows.
 */
export function useReassignConversationMessage(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ messageId, toConversationId }: { messageId: string; toConversationId: string }) =>
      conversationService.reassignMessage(workspaceId, toConversationId, messageId),
    onSuccess: ({ conversation, previousConversation }) => {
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
      // Apply the returned aggregates to the board store now, so the board card /
      // panel re-file on the HTTP response instead of waiting for the socket echo
      // (which then lands as an idempotent overwrite). No-op for uncached rows.
      void mergeBoardConversation(workspaceId, conversation.id, conversation)
      if (previousConversation) void mergeBoardConversation(workspaceId, previousConversation.id, previousConversation)
      // The expanded per-conversation message panels refetch their row sets.
      queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, conversation.id) })
      if (previousConversation) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, previousConversation.id) })
      }
    },
  })
}

/**
 * The confirm half of the settling pair: "Keep here" settles the row where it
 * already sits. Nothing moves, so only the settling set changes — the returned
 * aggregate and set are written into the list cache, the board store and the
 * by-id post cache so the mark fades on the response rather than the socket
 * echo (which then lands as an idempotent overwrite). Success is silent
 * (INV-63): the mark fading IS the confirmation.
 */
export function useSettleConversationMessage(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ messageId, conversationId }: { messageId: string; conversationId: string }) =>
      conversationService.settleMessage(workspaceId, conversationId, messageId),
    onSuccess: ({ conversation, settlingMessageIds }) => {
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

/**
 * Batch counterpart of {@link useReassignConversationMessage}: reassign a set of
 * selected messages to another conversation, or split them into a new one
 * (`targetConversationId` omitted). The response carries the destination and
 * every source that lost messages; they're written straight into the list cache
 * so the overlay recolors immediately — a minted destination is appended if it
 * isn't already present. The `conversation:*` socket events that follow are
 * idempotent overwrites of the same rows.
 */
export function useReassignMessagesToConversation(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({
      messageIds,
      targetConversationId,
    }: {
      messageIds: string[]
      targetConversationId?: string | null
    }) => conversationService.reassignMessages(workspaceId, { streamId, messageIds, targetConversationId }),
    onSuccess: ({ conversation, sourceConversations }) => {
      const updatedById = new Map([conversation, ...sourceConversations].map((c) => [c.id, c]))
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) => {
          if (!old) return old
          const merged = old.map((c) => {
            const incoming = updatedById.get(c.id)
            return incoming ? mergeConversationByTitleRevision(c, incoming) : c
          })
          // A minted destination isn't in the list yet — append it.
          return old.some((c) => c.id === conversation.id) ? merged : [...merged, conversation]
        }
      )
      for (const id of [conversation.id, ...sourceConversations.map((c) => c.id)]) {
        queryClient.invalidateQueries({ queryKey: conversationKeys.messages(workspaceId, id) })
      }
    },
  })
}

/**
 * Ask the clustering model how a conversation should be split. Read-only — the
 * mutation returns the proposal and writes nothing; the caller renders it for
 * confirmation and applies it via {@link useApplySplit}.
 */
export function useProposeSplit(workspaceId: string) {
  const conversationService = useConversationService()
  return useMutation({
    mutationFn: (conversationId: string) => conversationService.proposeSplit(workspaceId, conversationId),
  })
}

/**
 * Apply a confirmed split proposal. Mirrors {@link useReassignMessagesToConversation}'s
 * cache handling: the re-titled source and every minted conversation are written
 * straight into the list cache (minted ones appended) so the board/overlay recolor
 * immediately; the `conversation:*` socket events that follow are idempotent
 * overwrites of the same rows. Messages for touched conversations are invalidated.
 */
export function useApplySplit(workspaceId: string, streamId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ conversationId, groups }: { conversationId: string; groups: SplitGroupInput[] }) =>
      conversationService.applySplit(workspaceId, conversationId, groups),
    onSuccess: ({ conversation, newConversations }) => {
      const updatedById = new Map([conversation, ...newConversations].map((c) => [c.id, c]))
      queryClient.setQueryData(
        conversationKeys.list(workspaceId, streamId, {}),
        (old: ConversationWithStaleness[] | undefined) => {
          if (!old) return old
          const merged = old.map((c) => {
            const incoming = updatedById.get(c.id)
            return incoming ? mergeConversationByTitleRevision(c, incoming) : c
          })
          // Minted conversations aren't in the list yet — append the new ones.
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

/**
 * Rename a conversation's topic and/or mark it resolved/reopened from the board
 * card or conversation panel. Optimistic + self-reconciling: the change shows the
 * instant it's dispatched and settles on the HTTP response, no socket wait.
 *
 * Patches WHICHEVER cache holds the row — the board-seeded IDB card
 * (`db.conversations`) AND/OR the by-id `boardPost` query cache a deep-linked
 * panel reads (that panel is deliberately not seeded into IDB, so a rename from
 * it would otherwise show nothing until a `conversation:updated` echo that, for a
 * private/DM/scratchpad conversation, is never broadcast workspace-wide). On
 * success `mergeBoardConversation` runs the same idempotent authoritative write
 * the socket echo would (clearing the optimistic `_status`); on error both caches
 * roll back and a single `toast.error` fires (INV-63 — success is silent).
 */
export function useUpdateConversation(workspaceId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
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
      const patch = {
        ...(topicSummary !== undefined ? { topicSummary } : {}),
        ...(status !== undefined ? { status } : {}),
      }
      const prevRow = await db.conversations.get([workspaceId, conversationId])
      if (prevRow) {
        await db.conversations.put({
          ...prevRow,
          conversation: { ...prevRow.conversation, ...patch },
          _status: "pending",
        })
      }
      const boardPostKey = conversationKeys.boardPost(workspaceId, conversationId)
      const prevQuery = queryClient.getQueryData<BoardPost>(boardPostKey)
      if (prevQuery) {
        queryClient.setQueryData<BoardPost>(boardPostKey, {
          ...prevQuery,
          conversation: { ...prevQuery.conversation, ...patch },
        })
      }
      return { prevRow, prevQuery, conversationId }
    },
    onError: (_error, _vars, ctx) => {
      if (ctx?.prevRow) void db.conversations.put(ctx.prevRow)
      if (ctx?.prevQuery)
        queryClient.setQueryData(conversationKeys.boardPost(workspaceId, ctx.conversationId), ctx.prevQuery)
      toast.error("Couldn't update the conversation")
    },
    onSuccess: ({ conversation }, { conversationId }) => {
      void mergeBoardConversation(workspaceId, conversationId, conversation)
      const boardPostKey = conversationKeys.boardPost(workspaceId, conversationId)
      if (queryClient.getQueryData(boardPostKey)) {
        queryClient.setQueryData<BoardPost>(boardPostKey, (prev) =>
          prev ? { ...prev, conversation: mergeConversationByTitleRevision(prev.conversation, conversation) } : prev
        )
      }
    },
  })
}

/**
 * Bootstrap the viewer's board exclusions (hidden cards + muted streams) into IDB
 * (subscribe-then-fetch, INV-53; `refetchOnReconnect` closes the gap after a drop).
 * The reactive store then drives the board filter live; socket `board:*` events
 * (workspace-sync) patch IDB between fetches.
 */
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

/**
 * Hide a conversation card from the board (snooze until it revives). Optimistic:
 * the exclusion store write drops the card immediately; the server `hiddenAt`
 * reconciles the watermark on success. No success toast — the card vanishing is
 * the signal (INV-63); errors roll back and `toast.error`.
 */
export function useHideConversation(workspaceId: string) {
  const conversationService = useConversationService()
  return useMutation({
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
    onSuccess: ({ hiddenAt }, conversationId) => {
      void putHidden(workspaceId, conversationId, Date.parse(hiddenAt))
    },
  })
}

export function useUnhideConversation(workspaceId: string) {
  const conversationService = useConversationService()
  return useMutation({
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
  return useMutation({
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
  return useMutation({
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

/**
 * Split a soft thread out of its parent conversation into its own topic (the
 * board seam gesture). The card visibly re-forms into a nested branch group, so
 * no success toast (INV-63); the board feed is invalidated so the new
 * conversation and the shrunken source re-project, and the
 * `conversation:created`/`updated` sync events converge the card in place. A
 * failure surfaces as an error toast — the gesture has no other on-screen signal.
 */
export function useSplitThread(workspaceId: string) {
  const conversationService = useConversationService()
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ conversationId, threadStreamId }: { conversationId: string; threadStreamId: string }) =>
      conversationService.splitThread(workspaceId, conversationId, threadStreamId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [...conversationKeys.all, "workspaceList", workspaceId] })
    },
    onError: () => {
      toast.error("Couldn't split the thread. Try again.")
    },
  })
}
