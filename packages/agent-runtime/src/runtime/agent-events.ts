import type { AgentStepType, AgentToolEffect, TraceSource, AuthorType, ToolVerificationStatus } from "@threahq/types"

export interface NewMessageInfo {
  sequence: bigint
  messageId: string
  changeType: "message_created" | "message_edited" | "message_deleted"
  content: string
  authorId: string
  authorName: string
  authorType: AuthorType
  createdAt: string
}

export interface TraceContextMessage {
  messageId: string
  changeType?: "message_created" | "message_edited" | "message_deleted"
  content: string
  authorName: string
  authorType: AuthorType
  createdAt: string
  isTrigger?: boolean
}

export type AgentEvent =
  | { type: "session:start"; sessionId: string; inputSummary?: string }
  | { type: "thinking"; content: string; durationMs: number }
  | {
      type: "tool:start"
      toolCallId: string
      toolName: string
      stepType: AgentStepType
      input: unknown
      hidden?: boolean
    }
  | {
      type: "tool:progress"
      toolCallId: string
      toolName: string
      stepType: AgentStepType
      substep: string
    }
  | {
      type: "tool:verification"
      toolCallId: string
      toolName: string
      status: ToolVerificationStatus
      reason: string
      durationMs: number
    }
  | {
      type: "tool:complete"
      toolCallId: string
      toolName: string
      input: unknown
      output: string
      durationMs: number
      provenanceStreamIds?: string[]
      trace: {
        stepType: AgentStepType
        content: string
        sources?: TraceSource[]
        effects?: AgentToolEffect[]
      }
    }
  | { type: "tool:error"; toolCallId: string; toolName: string; error: string; durationMs: number }
  | { type: "message:sent"; messageId: string; content: string; sources?: TraceSource[] }
  | { type: "message:edited"; messageId: string; content: string; sources?: TraceSource[] }
  | { type: "response:kept"; reason: string }
  | {
      type: "context:received"
      messages: TraceContextMessage[]
      extras?: Record<string, unknown>
    }
  | { type: "reconsidering"; draft: string; newMessages: NewMessageInfo[] }
  | { type: "session:end"; messagesSent: number; sourceCount: number; lastContent?: string }
  | { type: "session:error"; error: string }
