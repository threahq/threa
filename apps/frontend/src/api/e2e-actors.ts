import { api } from "./client"
import type { E2eActorKind, E2eActorMutationResponse } from "@threahq/types"

export const e2eActorsApi = {
  async invite(
    workspaceId: string,
    streamId: string,
    kind: E2eActorKind,
    actorId?: string
  ): Promise<E2eActorMutationResponse> {
    return api.post<E2eActorMutationResponse>(`/api/workspaces/${workspaceId}/streams/${streamId}/e2e/actors`, {
      kind,
      actorId,
    })
  },

  async revoke(
    workspaceId: string,
    streamId: string,
    kind: E2eActorKind,
    actorId: string
  ): Promise<E2eActorMutationResponse> {
    return api.delete<E2eActorMutationResponse>(
      `/api/workspaces/${workspaceId}/streams/${streamId}/e2e/actors/${kind}/${encodeURIComponent(actorId)}`
    )
  },
}
