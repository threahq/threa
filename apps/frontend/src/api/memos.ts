import type { AuthorType, KnowledgeType, Memo, MemoScope, MemoStatus, MemoType } from "@threahq/types"
import { api } from "./client"

export interface MemoExplorerStreamRef {
  id: string
  type: string
  name: string | null
}

export interface MemoExplorerResult {
  memo: Memo
  distance: number
  sourceStream: MemoExplorerStreamRef | null
  rootStream: MemoExplorerStreamRef | null
}

export interface MemoExplorerSourceMessage {
  id: string
  streamId: string
  streamName: string
  authorId: string
  authorType: AuthorType
  authorName: string
  content: string
  createdAt: string
}

export interface MemoExplorerDetail extends MemoExplorerResult {
  sourceMessages: MemoExplorerSourceMessage[]
  successorMemoId: string | null
  capturedByPersonaName: string | null
}

export interface MemoSearchFilters {
  in?: string[]
  memoType?: MemoType[]
  knowledgeType?: KnowledgeType[]
  tags?: string[]
  status?: MemoStatus[]
  scope?: MemoScope
  before?: string
  after?: string
}

export interface MemoUpdateRequest {
  title?: string
  abstract?: string
  keyPoints?: string[]
  tags?: string[]
}

export interface MemoSearchRequest {
  query?: string
  exact?: boolean
  limit?: number
  anchorStreamId?: string
  filters?: MemoSearchFilters
}

export interface MemoSearchResponse {
  results: MemoExplorerResult[]
}

export interface MemoDetailResponse {
  memo: MemoExplorerDetail
}

export async function searchMemos(workspaceId: string, request: MemoSearchRequest): Promise<MemoSearchResponse> {
  const body = {
    query: request.query ?? "",
    exact: request.exact,
    limit: request.limit,
    anchorStreamId: request.anchorStreamId,
    in: request.filters?.in,
    memoType: request.filters?.memoType,
    knowledgeType: request.filters?.knowledgeType,
    tags: request.filters?.tags,
    status: request.filters?.status,
    scope: request.filters?.scope,
    before: request.filters?.before,
    after: request.filters?.after,
  }

  return api.post<MemoSearchResponse>(`/api/workspaces/${workspaceId}/memos/search`, body)
}

export async function getMemo(workspaceId: string, memoId: string): Promise<MemoDetailResponse> {
  return api.get<MemoDetailResponse>(`/api/workspaces/${workspaceId}/memos/${memoId}`)
}

export async function updateMemo(
  workspaceId: string,
  memoId: string,
  request: MemoUpdateRequest
): Promise<MemoDetailResponse> {
  return api.patch<MemoDetailResponse>(`/api/workspaces/${workspaceId}/memos/${memoId}`, request)
}

export async function archiveMemo(workspaceId: string, memoId: string): Promise<MemoDetailResponse> {
  return api.post<MemoDetailResponse>(`/api/workspaces/${workspaceId}/memos/${memoId}/archive`, {})
}

export async function unarchiveMemo(workspaceId: string, memoId: string): Promise<MemoDetailResponse> {
  return api.post<MemoDetailResponse>(`/api/workspaces/${workspaceId}/memos/${memoId}/unarchive`, {})
}

export async function deleteMemo(workspaceId: string, memoId: string): Promise<{ ok: true }> {
  return api.delete<{ ok: true }>(`/api/workspaces/${workspaceId}/memos/${memoId}`)
}
