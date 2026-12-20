import type { CompanionInput, CompanionExpected } from "./cases"
import type { AgentStepType, SourceItem } from "@threahq/types"

export interface CompanionMessage {
  content: string
  sources?: SourceItem[]
}

export interface CompanionTrajectoryStep {
  stepType: AgentStepType
  completed: boolean
  sourceUrls: string[]
  sourceMemoIds: string[]
  sourceStreamIds: string[]
  sourceMessageIds: string[]
  durationMs: number | null
  content?: string | null
}

export interface CompanionTurn {
  message: string
  messages: CompanionMessage[]
  trajectory: CompanionTrajectoryStep[]
}

export interface CompanionOutput {
  input: CompanionInput
  messages: CompanionMessage[]
  responded: boolean
  toolCalls?: Array<{
    name: string
    args: Record<string, unknown>
  }>
  trajectory?: CompanionTrajectoryStep[]
  earlierTurns?: CompanionTurn[]
  firstReplyMs?: number
  recalledMemoIds?: string[]
  error?: string
}

export type { CompanionInput, CompanionExpected }
