import type { AuthorType } from "@threahq/types"

export const MSG_AUTHOR_TAG = /^\[msg:(?<messageId>[^\s\]]+) author:(?<authorId>[^\s\]]+)\]\s*/

export function formatMsgAuthorTag(messageId: string, authorId: string): string {
  return `[msg:${messageId} author:${authorId}]`
}

export function formatRetrievedMessageTag(
  messageId: string,
  streamId: string,
  authorId: string,
  authorType: AuthorType
): string {
  return `[msg:${messageId} stream:${streamId} author:${authorId} type:${authorType}]`
}

export function formatAttachTag(attachmentId: string): string {
  return `attach:${attachmentId}`
}

export function formatAttachImageTag(attachmentId: string, imageIndex: number): string {
  return `attach:${attachmentId} #${imageIndex}`
}

export function formatAttachWithStreamTag(attachmentId: string, streamId?: string | null): string {
  return streamId ? `attach:${attachmentId} stream:${streamId}` : `attach:${attachmentId}`
}

export function formatMemoTag(memoId: string, location: string, streamId?: string | null): string {
  const streamSegment = streamId ? ` stream:${streamId}` : ""
  return `memo:${memoId} from ${location}${streamSegment}`
}

export function formatMsgRefToken(messageId: string): string {
  return `msg:${messageId}`
}
