import { StreamTypes } from "@threahq/types"

export function boardPostLastActiveStreamId(post: {
  recentMessages?: readonly { streamId: string }[]
  conversation: { streamId: string }
}): string {
  return post.recentMessages?.at(-1)?.streamId ?? post.conversation.streamId
}

export type BoardReplyPlan = { kind: "convertToThread"; parentMessageId: string } | { kind: "intoConversation" }

export function planBoardReply(input: {
  hostStreamType: string | undefined
  messageCount: number
  openingMessageId: string | null
}): BoardReplyPlan {
  const threadable = input.hostStreamType === StreamTypes.CHANNEL || input.hostStreamType === StreamTypes.DM
  if (threadable && input.messageCount <= 1 && input.openingMessageId) {
    return { kind: "convertToThread", parentMessageId: input.openingMessageId }
  }
  return { kind: "intoConversation" }
}
