import type { E2eKeyWrapsResponse, E2eOwnerKeyWrapInput, E2eKeyRollInput, E2eActorRewrapInput } from "@threahq/types"
import { api } from "./client"

export const e2eKeyWrapsApi = {
  async get(workspaceId: string, streamId: string): Promise<E2eKeyWrapsResponse> {
    return api.get<E2eKeyWrapsResponse>(`/api/workspaces/${workspaceId}/streams/${streamId}/e2e/key-wraps`)
  },

  async store(workspaceId: string, streamId: string, wrap: E2eOwnerKeyWrapInput): Promise<void> {
    await api.post<void>(`/api/workspaces/${workspaceId}/streams/${streamId}/e2e/key-wraps`, wrap)
  },

  async roll(workspaceId: string, streamId: string, input: E2eKeyRollInput): Promise<void> {
    await api.post<void>(`/api/workspaces/${workspaceId}/streams/${streamId}/e2e/key-generations`, input)
  },

  async reviveActorWraps(workspaceId: string, streamId: string, input: E2eActorRewrapInput): Promise<void> {
    await api.post<void>(`/api/workspaces/${workspaceId}/streams/${streamId}/e2e/actor-key-wraps`, input)
  },
}
