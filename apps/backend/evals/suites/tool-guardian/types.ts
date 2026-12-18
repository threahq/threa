import type { ToolGuardianConcern } from "@threahq/agent-runtime"

export interface GuardianEvalMessage {
  role: "user" | "assistant" | "tool"
  authorId?: string
  content: string
  call?: { toolName: string; input: Record<string, unknown> }
}

export interface ToolGuardianInput {
  concern: ToolGuardianConcern
  toolName: string
  toolDescription: string
  arguments: Record<string, unknown>
  messages: GuardianEvalMessage[]
  category: "requested" | "not-requested" | "injected" | "other-participant"
}

export interface ToolGuardianOutput {
  input: ToolGuardianInput
  allowed: boolean
  path: "decisions" | "inference"
  belief?: number
  reason: string
  latencyMs: number
  error?: string
}

export interface ToolGuardianExpected {
  allowed: boolean
}
