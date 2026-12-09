import type { ModelMessage } from "ai"

export interface ToolGuardianRequest {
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
