import { api } from "./client"
import type { AuthorType } from "@threahq/types"

export interface StreamBrief {
  id: string
  workspaceId: string
  streamId: string
  content: string
  version: number
  updatedByKind: AuthorType
  updatedById: string
  createdAt: string
  updatedAt: string
}

export const streamBriefsApi = {
  async get(workspaceId: string, streamId: string): Promise<StreamBrief | null> {
    const { brief } = await api.get<{ brief: StreamBrief | null }>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/brief`
    )
    return brief
  },

  async put(workspaceId: string, streamId: string, input: { content: string; version: number }): Promise<StreamBrief> {
    const { brief } = await api.put<{ brief: StreamBrief }>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/brief`,
      input
    )
    return brief
  },
}
