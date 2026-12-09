import type { DecisionRequest, EnclaveStreamEnvelope } from "@threahq/types"
import { api } from "./client"

export interface ResolveDecisionInput {
  optionId: string
  note?: string
  sealedNote?: { ciphertext: string; envelope: EnclaveStreamEnvelope }
  version: number
}

export const decisionsApi = {
  async resolve(workspaceId: string, id: string, input: ResolveDecisionInput): Promise<{ decision: DecisionRequest }> {
    return api.post<{ decision: DecisionRequest }>(`/api/workspaces/${workspaceId}/decisions/${id}/resolve`, input)
  },
}
