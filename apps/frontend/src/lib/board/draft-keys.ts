export const BOARD_DRAFT_SCOPE_PREFIX = "board:"

const REPLY_PREFIX = "board:reply:"
const BRANCH_REPLY_PREFIX = "board:branch-reply:"
const SUBTOPIC_PREFIX = "board:subtopic:"

const PRE_RENAME_NEW_POST_DRAFT_KEY = "board:new-post"
export const NEW_MESSAGE_DRAFT_KEY = PRE_RENAME_NEW_POST_DRAFT_KEY

export function boardReplyDraftKey(conversationId: string): string {
  return `${REPLY_PREFIX}${conversationId}`
}

export function boardBranchReplyDraftKey(conversationId: string): string {
  return `${BRANCH_REPLY_PREFIX}${conversationId}`
}

export function boardSubtopicDraftKey(streamId: string, messageId: string): string {
  return `${SUBTOPIC_PREFIX}${streamId}:${messageId}`
}

export type ParsedBoardDraftKey =
  | { kind: "reply"; conversationId: string }
  | { kind: "branch-reply"; conversationId: string }
  | { kind: "subtopic"; streamId: string; messageId: string }

export function parseBoardDraftKey(key: string): ParsedBoardDraftKey | null {
  if (key.startsWith(REPLY_PREFIX)) {
    const conversationId = key.slice(REPLY_PREFIX.length)
    return conversationId ? { kind: "reply", conversationId } : null
  }
  if (key.startsWith(BRANCH_REPLY_PREFIX)) {
    const conversationId = key.slice(BRANCH_REPLY_PREFIX.length)
    return conversationId ? { kind: "branch-reply", conversationId } : null
  }
  if (key.startsWith(SUBTOPIC_PREFIX)) {
    const rest = key.slice(SUBTOPIC_PREFIX.length)
    const sep = rest.indexOf(":")
    if (sep <= 0 || sep >= rest.length - 1) return null
    return { kind: "subtopic", streamId: rest.slice(0, sep), messageId: rest.slice(sep + 1) }
  }
  return null
}
