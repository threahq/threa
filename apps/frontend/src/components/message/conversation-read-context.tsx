import { createContext, useCallback, useContext, useMemo, useRef } from "react"
import { toast } from "sonner"
import { useConversationService } from "@/contexts"
import { useWorkspaceStreamReadStates, useWorkspaceUnreadState, type CachedUnreadState } from "@/stores/workspace-store"
import { applyReadStateSnapshots } from "@/hooks/use-unread-counts"
import type { RowReadState } from "@/components/timeline/read-frontier-context"
import type { RenderableMessage } from "@/components/message/message-item"
import { isEffectivelyUnread } from "@/lib/board/ledger"

export interface ConversationRowRead {
  state: (streamId: string, messageId: string, sequence: string | undefined, createdAt: string | Date) => RowReadState
  markReadUpToHere: (messageId: string) => void
  markUnread: (messageId: string) => void
}

const ConversationReadContext = createContext<ConversationRowRead | null>(null)

const EMPTY_OVERLAY: readonly string[] = []

const pickReadInputs = (state: CachedUnreadState) => ({
  readMessageIds: state.readMessageIds,
  unreadCounts: state.unreadCounts,
})

export function useConversationRowRead(): ConversationRowRead | null {
  return useContext(ConversationReadContext)
}

export const ConversationReadProvider = ConversationReadContext.Provider

interface ReadFrontierRow {
  lastReadEventId: string | null
  lastReadSequence?: string | null
  lastReadAt: string | null
}

function deriveRowState(
  streamId: string,
  messageId: string,
  sequence: string | undefined,
  createdAt: string | Date,
  overlay: Record<string, string[]> | undefined,
  unreadCounts: Record<string, number> | undefined,
  frontierByStream: Map<string, ReadFrontierRow>
): RowReadState {
  if (overlay?.[streamId]?.includes(messageId)) return "read"

  if (unreadCounts?.[streamId] === 0) return "read"

  const frontier = frontierByStream.get(streamId)
  if (frontier) {
    if (sequence != null && frontier.lastReadSequence != null) {
      return BigInt(sequence) > BigInt(frontier.lastReadSequence) ? "unread" : "read"
    }
    if (sequence != null && frontier.lastReadEventId == null) return "unread"
    if (frontier.lastReadAt != null) {
      return new Date(createdAt).getTime() > new Date(frontier.lastReadAt).getTime() ? "unread" : "read"
    }
    return "ungated"
  }

  return "ungated"
}

export function useConversationReadController(
  workspaceId: string,
  conversationId: string,
  rootStreamId: string,
  currentUserId: string | null
): {
  value: ConversationRowRead
  hasUnread: (messages: RenderableMessage[]) => boolean
  markReadSilently: (messageId: string) => Promise<void>
  setExplicitUnreadListener: (listener: (() => void) | null) => void
  getReadTruth: (streamId: string) => { lastReadSequence: string | null; readMessageIds: readonly string[] }
} {
  const conversationService = useConversationService()
  const unreadState = useWorkspaceUnreadState(workspaceId, pickReadInputs)
  const overlay = unreadState?.readMessageIds
  const unreadCounts = unreadState?.unreadCounts
  const readStates = useWorkspaceStreamReadStates(workspaceId)

  const frontierByStream = useMemo(() => {
    const map = new Map<string, ReadFrontierRow>()
    for (const rs of readStates) {
      map.set(rs.streamId, {
        lastReadEventId: rs.lastReadEventId,
        lastReadSequence: rs.lastReadSequence,
        lastReadAt: rs.lastReadAt,
      })
    }
    return map
  }, [readStates])

  const state = useCallback<ConversationRowRead["state"]>(
    (streamId, messageId, sequence, createdAt) =>
      deriveRowState(streamId, messageId, sequence, createdAt, overlay, unreadCounts, frontierByStream),
    [overlay, unreadCounts, frontierByStream]
  )

  const markReadSilently = useCallback(
    (messageId: string) => {
      const startedAt = Date.now()
      return conversationService
        .markRead(workspaceId, conversationId, messageId)
        .then((res) => applyReadStateSnapshots(workspaceId, res.streams, startedAt))
    },
    [conversationService, workspaceId, conversationId]
  )

  const markReadUpToHere = useCallback(
    (messageId: string) => {
      markReadSilently(messageId).catch(() => toast.error("Couldn't mark as read"))
    },
    [markReadSilently]
  )

  const getReadTruth = useCallback(
    (streamId: string) => ({
      lastReadSequence: frontierByStream.get(streamId)?.lastReadSequence ?? null,
      readMessageIds: overlay?.[streamId] ?? EMPTY_OVERLAY,
    }),
    [frontierByStream, overlay]
  )

  const explicitUnreadListenerRef = useRef<(() => void) | null>(null)
  const setExplicitUnreadListener = useCallback((listener: (() => void) | null) => {
    explicitUnreadListenerRef.current = listener
  }, [])

  const markUnread = useCallback(
    (messageId: string) => {
      explicitUnreadListenerRef.current?.()
      const startedAt = Date.now()
      conversationService
        .markUnread(workspaceId, conversationId, messageId)
        .then((res) => applyReadStateSnapshots(workspaceId, res.streams, startedAt))
        .catch(() => toast.error("Couldn't mark as unread"))
    },
    [conversationService, workspaceId, conversationId]
  )

  const value = useMemo<ConversationRowRead>(
    () => ({ state, markReadUpToHere, markUnread }),
    [state, markReadUpToHere, markUnread]
  )

  const hasUnread = useCallback(
    (messages: RenderableMessage[]): boolean =>
      messages.some((m) => isEffectivelyUnread(m, { currentUserId, fallbackStreamId: rootStreamId, state })),
    [state, currentUserId, rootStreamId]
  )

  return { value, hasUnread, markReadSilently, setExplicitUnreadListener, getReadTruth }
}
