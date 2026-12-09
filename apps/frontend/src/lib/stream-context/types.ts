import type {
  AttachmentCategory,
  ContextCategory,
  DelegationStatus,
  FollowUpStatus,
  GitHubPrPreviewData,
  KnowledgeType,
} from "@threahq/types"

interface ContextItemBase {
  key: string
  category: ContextCategory
  createdAt: string
  sourceMessageId: string | null
  snippet: string
}

export interface LinkContextItem extends ContextItemBase {
  category: "link"
  url: string
  title: string | null
  siteName: string | null
  faviconUrl: string | null
  imageUrl: string | null
  previewKind: "github" | "linear" | "in-app" | "generic"
  badge: string | null
  refCount: number
}

export interface PullRequestContextItem extends ContextItemBase {
  category: "pull_request"
  url: string
  owner: string
  repo: string
  number: number
  title: string | null
  state: GitHubPrPreviewData["state"] | null
  refCount: number
}

export interface MediaContextItem extends ContextItemBase {
  category: "media"
  mediaKind: "image" | "video" | "gif"
  attachmentId: string | null
  giphyUrl: string | null
  filename: string
  sizeBytes?: number
  width?: number
  height?: number
}

export interface FileContextItem extends ContextItemBase {
  category: "file"
  attachmentId: string
  fileCategory: AttachmentCategory
  mimeType: string
  filename: string
  sizeBytes: number
}

export interface MemoContextItem extends ContextItemBase {
  category: "memo"
  memoId: string
  title: string
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
}

export interface DelegationContextItem extends ContextItemBase {
  category: "delegation"
  delegationId: string
  title: string
  status: DelegationStatus
  claimedByLabel: string | null
  statusNote: string | null
  resultMessageId: string | null
}

export interface FollowUpContextItem extends ContextItemBase {
  category: "follow_up"
  followUpId: string
  note: string
  status: FollowUpStatus
  scheduledFor: string | null
}

export interface ThreadContextItem extends ContextItemBase {
  category: "thread"
  threadId: string
  replyCount: number
  lastReplyPreview: string | null
}

export interface DocContextItem extends ContextItemBase {
  category: "doc"
  docId: string
  title: string | null
  refCount: number
}

export type ContextItem =
  | PullRequestContextItem
  | LinkContextItem
  | MediaContextItem
  | FileContextItem
  | MemoContextItem
  | DelegationContextItem
  | FollowUpContextItem
  | ThreadContextItem
  | DocContextItem

export interface DerivedStreamContext {
  items: ContextItem[]
  counts: Record<ContextCategory, number>
  total: number
}
