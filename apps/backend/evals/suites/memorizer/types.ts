import type { KnowledgeType } from "@threahq/types"
import type { EvalClassifierMessage, EvalExistingMemo } from "../memo-classifier/types"

export interface MemorizerInput {
  messages: EvalClassifierMessage[]
  memoryContext?: EvalExistingMemo[]
  existingMemos?: EvalExistingMemo[]
  category?: "extraction" | "revision" | "selectivity" | "transient"
  timezone?: string
}

export interface MemorizerOutputMemo {
  title: string
  abstract: string
  knowledgeType: string
  keyPoints: string[]
  tags: string[]
  supersedesTitles: string[]
  ownerUserId: string | null
  dueAt: string | null
}

export interface MemorizerOutput {
  input: MemorizerInput
  memos: MemorizerOutputMemo[]
  retiresTitles: string[]
  error?: string
}

export interface MemorizerExpected {
  maxMemos?: number
  minMemos?: number
  mustCoverAny?: string[][]
  mustNotContain?: string[]
  conclusionMustState?: string
  conclusionMustNotState?: string
  expectSupersedes?: string | null
  expectRetires?: string | null
  survives?: { title: string; claim: string }
  expectKnowledgeTypes?: KnowledgeType[]
  forbidKnowledgeTypes?: KnowledgeType[]
  expectOwner?: string | null
  expectDueDate?: string | null
}
