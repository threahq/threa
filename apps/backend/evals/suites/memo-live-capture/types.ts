import type { KnowledgeType, MemoStatus } from "@threahq/types"

export type Speaker = "maja" | "theo"

export interface LiveMessage {
  author: Speaker
  content: string
}

/** A conversation captured before the live one starts, so the stream holds its memos. */
export interface SeedConversation {
  daysAgo: number
  messages: LiveMessage[]
}

export interface LiveCaptureInput {
  channel: string
  seeds: SeedConversation[]
  /** One capture step each: the step's messages post together, then the stream is drained. */
  steps: LiveMessage[][]
}

/** Steps are numbered from 1. Every field is optional; an absent one is not checked. */
export interface LiveCaptureExpected {
  /** Active memos from the live conversation never exceed this after any step. */
  maxActiveFromConversation?: number
  /** No memo from the live conversation is active after these steps. */
  noMemoAtSteps?: number[]
  /** At least one memo from the live conversation is active after this step. */
  memoByStep?: number
  /**
   * The single action item the seeds left active, at the end. `still_owed`
   * holds when it, or an action item that replaced it, is active: progress may
   * rewrite the item, but the work stays tracked.
   */
  seededActionItem?: "still_owed" | "not_active"
  /** The live conversation had an action item of its own active after some step, and none at the end. */
  ownActionItemSettled?: true
  /** Nothing is created or retired after this step. */
  quietAfterStep?: number
  /** Every memo the live conversation had active after this step is no longer active at the end. */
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
  /** The stream's active memos after this step. */
  active: CapturedMemo[]
  created: string[]
  /** Active before this step and not after. */
  retired: string[]
  uncaptured: number
}

export interface LiveCaptureOutput {
  liveConversationId: string
  seedConversationIds: string[]
  /** The stream's active memos once the seeds were captured. */
  seededActive: CapturedMemo[]
  seedUncaptured: number
  steps: CaptureStep[]
}
