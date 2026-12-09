import { api } from "./client"
import type { MemoExplorerResult } from "./memos"
import type {
  AuthorType,
  ConversationStatus,
  SearchClickKind,
  SearchClusterMatch,
  SearchRefinement,
  StreamType,
} from "@threahq/types"

export type ArchiveStatus = "active" | "archived"

export interface SearchFilters {
  from?: string
  with?: string[]
  in?: string[]
  type?: StreamType[]
  status?: ArchiveStatus[]
  before?: string
  after?: string
}

export interface SearchRequest {
  query?: string
  phrases?: string[]
  limit?: number
  filters?: SearchFilters
  exact?: boolean
  refine?: SearchRefinement[]
}

export interface SearchRefineOutcome {
  applied: boolean
  note: string | null
}

export interface SearchResultItem {
  id: string
  streamId: string
  content: string
  authorId: string
  authorType: AuthorType
  createdAt: string
  rank: number
}

export interface SearchClusterConversation {
  id: string
  streamId: string
  topicSummary: string | null
  summary: string | null
  status: ConversationStatus
  messageCount: number
  participantIds: string[]
  firstMessageId: string | null
  firstMessageAt: string | null
  lastMessageAt: string | null
}

export interface SearchCluster {
  conversation: SearchClusterConversation | null
  streamId: string
  matchedVia: SearchClusterMatch[]
  hits: SearchResultItem[]
  memoIds: string[]
  score: number
}

export interface SearchResponse {
  results: SearchResultItem[]
  clusters: SearchCluster[]
  memos: MemoExplorerResult[]
  queryLogId: string | null
  refine: SearchRefineOutcome | null
}

export interface SearchClickTarget {
  kind: SearchClickKind
  id: string
}

export async function searchMessages(workspaceId: string, request: SearchRequest): Promise<SearchResponse> {
  const body = {
    query: request.query ?? "",
    phrases: request.phrases,
    from: request.filters?.from,
    with: request.filters?.with,
    in: request.filters?.in,
    type: request.filters?.type,
    status: request.filters?.status,
    before: request.filters?.before,
    after: request.filters?.after,
    exact: request.exact,
    limit: request.limit,
    refine: request.refine,
  }

  return api.post<SearchResponse>(`/api/workspaces/${workspaceId}/search`, body)
}

export async function recordSearchClick(
  workspaceId: string,
  queryLogId: string,
  target: SearchClickTarget
): Promise<void> {
  await api.post<void>(`/api/workspaces/${workspaceId}/search/log/${queryLogId}/click`, target)
}
