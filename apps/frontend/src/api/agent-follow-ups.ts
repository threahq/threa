import { api } from "./client"

export const agentFollowUpsApi = {
  async cancel(workspaceId: string, id: string): Promise<{ cancelled: boolean }> {
    return api.post<{ cancelled: boolean }>(`/api/workspaces/${workspaceId}/agent-follow-ups/${id}/cancel`, {})
  },
}
