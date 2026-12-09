import { api } from "./client"
import type { SyncCatchUpResponse } from "@threahq/types"

export const syncApi = {
  async catchUp(
    workspaceId: string,
    params: { after: string; limit?: number },
    signal?: AbortSignal
  ): Promise<SyncCatchUpResponse> {
    const query = new URLSearchParams({ after: params.after })
    if (params.limit !== undefined) query.set("limit", String(params.limit))
    return api.get<SyncCatchUpResponse>(`/api/workspaces/${workspaceId}/sync?${query.toString()}`, { signal })
  },
}
