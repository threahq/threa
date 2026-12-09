import type { GitHubPrPreviewData } from "./domain"
import type { FollowUpStatus, LinkPreviewContentType, LinkPreviewStatus, RichLinkPreviewType } from "./constants"

export const CONTEXT_CATEGORIES = [
  "pull_request",
  "link",
  "media",
  "file",
  "memo",
  "delegation",
  "follow_up",
  "thread",
  "doc",
] as const
export type ContextCategory = (typeof CONTEXT_CATEGORIES)[number]

export const MESSAGE_BODY_CONTEXT_CATEGORIES = ["pull_request", "link", "media", "file", "doc"] as const

export const STREAM_CONTEXT_REF_KINDS = [
  "url",
  "attachment",
  "giphy",
  "memo",
  "delegation",
  "follow_up",
  "thread",
  "doc",
] as const
export type StreamContextRefKind = (typeof STREAM_CONTEXT_REF_KINDS)[number]

export const STREAM_CONTEXT_SCOPES = ["stream", "tree"] as const
export type StreamContextScope = (typeof STREAM_CONTEXT_SCOPES)[number]

export function streamContextItemKey(input: {
  category: ContextCategory
  refId: string
  sourceMessageId: string | null
}): string {
  return `${input.category}:${input.refId}:${input.sourceMessageId ?? ""}`
}

export interface GitHubPullRequestRef {
  owner: string
  repo: string
  number: number
  url: string
}

const GITHUB_PULL_REQUEST_URL =
  /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)\/pull\/(\d+)(?=[/?#]|$)/i

export function parseGitHubPullRequestUrl(url: string): GitHubPullRequestRef | null {
  const match = GITHUB_PULL_REQUEST_URL.exec(url)
  if (!match) return null
  const [, owner, repo, rawNumber] = match
  const number = Number.parseInt(rawNumber!, 10)
  if (number <= 0) return null
  return { owner: owner!, repo: repo!, number, url: `https://github.com/${owner}/${repo}/pull/${number}` }
}

export interface StreamContextLinkDetail {
  url: string
  title: string | null
  description: string | null
  siteName: string | null
  faviconUrl: string | null
  imageUrl: string | null
  previewType: RichLinkPreviewType | null
  contentType: LinkPreviewContentType | null
  previewStatus: LinkPreviewStatus | null
}

export interface StreamContextAttachmentDetail {
  attachmentId: string | null
  filename: string | null
  mimeType: string | null
  sizeBytes: number | null
  width: number | null
  height: number | null
  mediaKind: string | null
  giphyUrl: string | null
  giphyTitle: string | null
}

export interface StreamContextPullRequestDetail {
  url: string
  owner: string
  repo: string
  number: number
  title: string | null
  state: GitHubPrPreviewData["state"] | null
  previewStatus: LinkPreviewStatus | null
}

export interface StreamContextMemoDetail {
  title: string | null
  knowledgeType: string | null
}

export interface StreamContextDelegationDetail {
  title: string | null
  status: string | null
  claimedByLabel: string | null
  statusNote: string | null
  resultMessageId: string | null
}

export interface StreamContextFollowUpDetail {
  note: string
  status: FollowUpStatus
  scheduledFor: string | null
}

export interface StreamContextThreadDetail {
  name: string | null
  replyCount: number
  lastReplyAt: string | null
  anchorEventId: string | null
}

export interface StreamContextDocDetail {
  title: string | null
}

export type StreamContextItemDetail =
  | StreamContextLinkDetail
  | StreamContextPullRequestDetail
  | StreamContextAttachmentDetail
  | StreamContextMemoDetail
  | StreamContextDelegationDetail
  | StreamContextFollowUpDetail
  | StreamContextThreadDetail
  | StreamContextDocDetail

export interface StreamContextItem {
  key: string
  category: ContextCategory
  refKind: StreamContextRefKind
  refId: string
  groupKey: string
  streamId: string
  sourceMessageId: string | null
  anchorEventId: string | null
  authorId: string | null
  occurredAt: string
  sequence: string | null
  snippet: string
  occurrenceCount: number
  detail: StreamContextItemDetail
}

export interface ListStreamContextResponse {
  items: StreamContextItem[]
  counts: Record<ContextCategory, number> | null
  nextCursor: string | null
  mode: "index" | "client"
}

export interface ListStreamContextOccurrencesResponse {
  items: StreamContextItem[]
  nextCursor: string | null
}
