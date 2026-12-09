import type { KnowledgeType, MemoStatus } from "@threahq/types"

export type Speaker = "maja" | "theo"

export interface LiveMessage {
  author: Speaker
  content: string
}

export interface SeedConversation {
  daysAgo: number
  messages: LiveMessage[]
}

export interface LiveCaptureInput {
  channel: string
  seeds: SeedConversation[]
  steps: LiveMessage[][]
}

export interface LiveCaptureExpected {
  maxActiveFromConversation?: number
  noMemoAtSteps?: number[]
  memoByStep?: number
  seededActionItem?: "still_owed" | "not_active"
  ownActionItemSettled?: true
  quietAfterStep?: number
  supersededByEnd?: number
  conclusionMustState?: string
  conclusionMustNotState?: string
}

export interface CapturedMemo {
  id: string
  title: string
  abstract: string
  keyPoints: string[]
  knowledgeType: KnowledgeType
  sourceConversationId: string | null
  status: MemoStatus
}

export interface CaptureStep {
  step: number
  active: CapturedMemo[]
  created: string[]
  retired: string[]
  uncaptured: number
}

export interface LiveCaptureOutput {
  liveConversationId: string
  seedConversationIds: string[]
  seededActive: CapturedMemo[]
  seedUncaptured: number
  steps: CaptureStep[]
}
