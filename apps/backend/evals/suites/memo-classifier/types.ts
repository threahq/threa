/**
 * Memo Classifier Evaluation Types
 */

import type { KnowledgeType } from "@threahq/types"

export interface EvalClassifierMessage {
  /** Stable id rendered in the prompt; generated when omitted. */
  id?: string
  authorId: string
  authorType: "user" | "persona"
  authorName: string
  contentMarkdown: string
  /** Minutes before "now" this message was sent. Defaults to spacing 2min apart. */
  minutesAgo?: number
}

export interface EvalExistingMemo {
  title: string
  abstract: string
  /** Age of the memo; defaults to 1 day. */
  createdDaysAgo?: number
  /** Defaults to context. */
  knowledgeType?: KnowledgeType
  ownerUserId?: string
}

export interface MemoClassifierInput {
  /** Conversation topic title, as boundary extraction would have set it. */
  topicSummary: string | null
  messages: EvalClassifierMessage[]
  /** Active memos already sourced from this conversation (revision path). */
  existingMemos?: EvalExistingMemo[]
  /** The stream's open action items from other conversations; always typed action_item. */
  openActionItems?: Omit<EvalExistingMemo, "knowledgeType">[]
  category?:
    | "chatter"
    | "news-reactions"
    | "logistics"
    | "knowledge"
    | "mixed"
    | "revision"
    | "transient"
    | "personal"
    | "settles"
}

export interface MemoClassifierOutput {
  input: MemoClassifierInput
  isKnowledgeWorthy: boolean
  shouldReviseExisting: boolean
  confidence: number
  settlesOpenActionItem: boolean
  error?: string
}

export interface MemoClassifierExpected {
  /** Unasserted when the case scores only settling: either answer sends a settling conversation to the memorizer. */
  expectKnowledgeWorthy?: boolean
  /** Only asserted when the case provides existingMemos. */
  expectReviseExisting?: boolean
  /** Only asserted when the case provides openActionItems. */
  expectSettlesOpenActionItem?: boolean
}
