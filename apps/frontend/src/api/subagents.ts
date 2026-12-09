import type { SubagentSummary } from "@threahq/types"
import { api } from "./client"

export const subagentsApi = {
  async get(workspaceId: string, id: string): Promise<SubagentSummary> {
    const { subagent } = await api.get<{ subagent: SubagentSummary }>(`/api/workspaces/${workspaceId}/subagents/${id}`)
    return subagent
  },

  async cancel(workspaceId: string, id: string): Promise<{ cancelled: boolean }> {
    return api.post<{ cancelled: boolean }>(`/api/workspaces/${workspaceId}/subagents/${id}/cancel`, {})
  },

  async requeue(workspaceId: string, id: string): Promise<{ requeued: boolean }> {
    return api.post<{ requeued: boolean }>(`/api/workspaces/${workspaceId}/subagents/${id}/requeue`, {})
  },
}
