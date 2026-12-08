/**
 * Memorizer Evaluation Types
 */

import type { KnowledgeType } from "@threahq/types"
import type { EvalClassifierMessage, EvalExistingMemo } from "../memo-classifier/types"

export interface MemorizerInput {
  messages: EvalClassifierMessage[]
  /** The stream's memos from other conversations: vocabulary context, and what a reversal may retire. */
  memoryContext?: EvalExistingMemo[]
  /** Existing memos for this conversation — presence selects the revision path. */
  existingMemos?: EvalExistingMemo[]
  category?: "extraction" | "revision" | "selectivity" | "transient"
}

export interface MemorizerOutputMemo {
  title: string
  abstract: string
  knowledgeType: string
  keyPoints: string[]
  tags: string[]
  /** Titles of the shown memos this memo explicitly retires (reversed/replaced conclusion). */
  supersedesTitles: string[]
}

export interface MemorizerOutput {
  input: MemorizerInput
  memos: MemorizerOutputMemo[]
  /** Titles of the shown action item memos the set retires with no successor (retiresMemoIds). */
  retiresTitles: string[]
  error?: string
}

export interface MemorizerExpected {
  /** Exact upper bound on returned memos. */
  maxMemos?: number
  /** At least this many memos. */
  minMemos?: number
  /**
   * Each inner list is an OR-group: some memo's title+abstract must contain at
   * least one of its words. All groups must be satisfied.
   */
  mustCoverAny?: string[][]
  /** No memo's title or abstract may contain any of these words. */
  mustNotContain?: string[]
  /**
   * LLM-judged semantic direction check: some memo must assert this conclusion.
   * Catches inversions that keyword checks can't (a memo can mention both sides
   * of a decision; what matters is which side it says WON).
   */
  conclusionMustState?: string
  /** LLM-judged: no memo may assert this conclusion (the abandoned/reversed side). */
  conclusionMustNotState?: string
  /** A title: memos must retire exactly that shown memo via supersedesMemoIds. null: none may retire anything. */
  expectSupersedes?: string | null
  /** A title: the set must retire exactly that shown action item via retiresMemoIds. null: it may retire nothing that way. */
  expectRetires?: string | null
  /** A shown memo and a claim of it the conversation left standing: retiring that memo requires some memo to restate the claim. */
  survives?: { title: string; claim: string }
  /** Multiset: the memos' knowledge types must include each entry, as many times as it is listed. */
  expectKnowledgeTypes?: KnowledgeType[]
  /** No memo may carry any of these knowledge types. */
  forbidKnowledgeTypes?: KnowledgeType[]
}
