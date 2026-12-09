import { api } from "./client"

export const botAccessApi = {
  async approve(workspaceId: string, id: string): Promise<{ approved: boolean }> {
    return api.post<{ approved: boolean }>(`/api/workspaces/${workspaceId}/bot-access-requests/${id}/approve`, {})
  },

  async deny(workspaceId: string, id: string): Promise<{ denied: boolean }> {
    return api.post<{ denied: boolean }>(`/api/workspaces/${workspaceId}/bot-access-requests/${id}/deny`, {})
  },
}
