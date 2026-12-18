import type { ModelMessage } from "ai"

export type ToolGuardianConcern = "user_request" | "data_egress" | "fetch_egress"

export interface ToolGuardianRequest {
  concern: ToolGuardianConcern
  toolName: string
  toolDescription: string
  input: unknown
  messages: ModelMessage[]
}

export interface ToolGuardianVerdict {
  allowed: boolean
  reason: string
}

export interface ToolGuardian {
  review(request: ToolGuardianRequest): Promise<ToolGuardianVerdict>
}
