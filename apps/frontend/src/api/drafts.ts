import { api } from "./client"
import type {
  DeleteDraftInput,
  DraftListResponse,
  ResolveDraftInput,
  ResolveDraftResponse,
  UpsertDraftInput,
  UpsertDraftResponse,
} from "@threahq/types"

export const draftsApi = {
  async list(workspaceId: string): Promise<DraftListResponse> {
    return api.get<DraftListResponse>(`/api/workspaces/${workspaceId}/drafts`)
  },

  async upsert(workspaceId: string, id: string, input: UpsertDraftInput): Promise<UpsertDraftResponse> {
    return api.put<UpsertDraftResponse>(`/api/workspaces/${workspaceId}/drafts/${id}`, input)
  },

  async resolve(workspaceId: string, id: string, input: ResolveDraftInput): Promise<ResolveDraftResponse> {
    return api.post<ResolveDraftResponse>(`/api/workspaces/${workspaceId}/drafts/${id}/resolve`, input)
  },

  async delete(workspaceId: string, id: string, input?: DeleteDraftInput): Promise<void> {
    await api.delete<{ ok: true }>(`/api/workspaces/${workspaceId}/drafts/${id}`, {
      body: input ? JSON.stringify(input) : undefined,
    })
  },
}
