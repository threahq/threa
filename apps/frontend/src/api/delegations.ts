import type { DelegationSummary, ListDelegationsResponse } from "@threahq/types"
import { api } from "./client"

export const delegationsApi = {
  async list(workspaceId: string, streamId: string): Promise<ListDelegationsResponse> {
    const params = new URLSearchParams({ streamId })
    return api.get<ListDelegationsResponse>(`/api/workspaces/${workspaceId}/delegations?${params.toString()}`)
  },

  async get(workspaceId: string, id: string): Promise<DelegationSummary> {
    return api.get<DelegationSummary>(`/api/workspaces/${workspaceId}/delegations/${id}`)
  },

  async requeue(workspaceId: string, id: string): Promise<{ requeued: boolean }> {
    return api.post<{ requeued: boolean }>(`/api/workspaces/${workspaceId}/delegations/${id}/requeue`, {})
  },

  async cancel(workspaceId: string, id: string): Promise<{ cancelled: boolean }> {
    return api.post<{ cancelled: boolean }>(`/api/workspaces/${workspaceId}/delegations/${id}/cancel`, {})
  },

  async markDone(workspaceId: string, id: string): Promise<{ completed: boolean }> {
    return api.post<{ completed: boolean }>(`/api/workspaces/${workspaceId}/delegations/${id}/done`, {})
  },
}
