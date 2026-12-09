import { api } from "./client"
import type { ContextIntent, ContextRef, ContextRefKind } from "@threahq/types"

export interface PrecomputedRefResult {
  kind: ContextRefKind
  refKey: string
  fingerprint: string
  tailMessageId: string | null
  status: "ready" | "inline"
  itemCount: number
  inlineChars: number
}

interface PrecomputeResponse {
  refs: PrecomputedRefResult[]
}

export interface PrecomputeInput {
  intent: ContextIntent
  refs: ContextRef[]
}

export interface ContextRefSource {
  streamId: string
  displayName: string | null
  slug: string | null
  type: string
  itemCount: number
}

export interface EnrichedContextRef {
  kind: ContextRefKind
  streamId: string
  conversationId: string | null
  fromMessageId: string | null
  toMessageId: string | null
  source: ContextRefSource
}

export interface StreamContextBagResponse {
  bag: { id: string; intent: ContextIntent } | null
  refs: EnrichedContextRef[]
}

export const contextBagApi = {
  async precompute(workspaceId: string, input: PrecomputeInput): Promise<PrecomputeResponse> {
    return api.post<PrecomputeResponse>(`/api/workspaces/${workspaceId}/context-bag/precompute`, input)
  },

  async getForStream(workspaceId: string, streamId: string): Promise<StreamContextBagResponse> {
    return api.get<StreamContextBagResponse>(`/api/workspaces/${workspaceId}/streams/${streamId}/context-bag`)
  },
}
