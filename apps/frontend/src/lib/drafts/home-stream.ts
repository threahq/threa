import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import { isAsideDraftScope } from "./aside-scope"

export interface HomeStreamBoardPost {
  conversation: { streamId: string }
}

export interface HomeStreamRow {
  rootStreamId?: string | null
  parentAnchorId?: string | null
  parentMessageId?: string | null
}

export interface DraftHomeContext {
  streamById: ReadonlyMap<string, HomeStreamRow>
  boardPostByConversationId: ReadonlyMap<string, HomeStreamBoardPost>
  threadAnchorStreamById: ReadonlyMap<string, { streamId: string }>
}

export interface DraftPileContext extends DraftHomeContext {
  conversationIdByMessageId: ReadonlyMap<string, string>
  parentConversationIdByBranchId: ReadonlyMap<string, string>
}

export function resolveDraftHomeStream(scope: string, context: DraftHomeContext): string | null {
  const root = (streamId: string): string => context.streamById.get(streamId)?.rootStreamId ?? streamId

  if (isAsideDraftScope(scope)) return null

  if (scope.startsWith("stream:")) {
    const streamId = scope.slice("stream:".length)
    return streamId ? root(streamId) : null
  }
  if (scope.startsWith("thread:")) {
    const anchorId = scope.slice("thread:".length)
    const info = anchorId ? context.threadAnchorStreamById.get(anchorId) : undefined
    return info ? root(info.streamId) : null
  }

  const board = parseBoardDraftKey(scope)
  if (!board) return null
  if (board.kind === "subtopic") return root(board.streamId)

  const post = context.boardPostByConversationId.get(board.conversationId)
  return post ? root(post.conversation.streamId) : null
}

export function resolveDraftConversation(scope: string, context: DraftPileContext): string | null {
  if (scope.startsWith("thread:")) {
    const anchorId = scope.slice("thread:".length)
    return anchorId ? (context.conversationIdByMessageId.get(anchorId) ?? null) : null
  }
  if (scope.startsWith("stream:")) {
    const streamId = scope.slice("stream:".length)
    if (!streamId) return null
    const row = context.streamById.get(streamId)
    const anchorId = row?.parentAnchorId ?? row?.parentMessageId
    return anchorId ? (context.conversationIdByMessageId.get(anchorId) ?? null) : null
  }

  const board = parseBoardDraftKey(scope)
  if (!board) return null
  if (board.kind === "reply") return board.conversationId
  if (board.kind === "branch-reply") {
    return context.parentConversationIdByBranchId.get(board.conversationId) ?? board.conversationId
  }
  return context.conversationIdByMessageId.get(board.messageId) ?? null
}

export function isTopLevelDraftScope(scope: string, context: DraftHomeContext): boolean {
  if (scope.startsWith("stream:")) {
    const streamId = scope.slice("stream:".length)
    if (!streamId) return false
    return !context.streamById.get(streamId)?.rootStreamId
  }
  return parseBoardDraftKey(scope)?.kind === "reply"
}

export function isDraftInHostPile(hostScope: string, draftScope: string, context: DraftPileContext): boolean {
  if (draftScope === hostScope) return true

  const home = resolveDraftHomeStream(hostScope, context)
  if (!home || resolveDraftHomeStream(draftScope, context) !== home) return false

  const hostConversationId = resolveDraftConversation(hostScope, context)
  const draftConversationId = resolveDraftConversation(draftScope, context)
  if (hostConversationId && draftConversationId) return hostConversationId === draftConversationId
  if (isTopLevelDraftScope(draftScope, context)) return true
  if (draftConversationId) return isTopLevelDraftScope(hostScope, context)
  return false
}
