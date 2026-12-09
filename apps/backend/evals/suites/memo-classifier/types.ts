import type { KnowledgeType } from "@threahq/types"

export interface EvalClassifierMessage {
  id?: string
  authorId: string
  authorType: "user" | "persona"
  authorName: string
  contentMarkdown: string
  minutesAgo?: number
}

export interface EvalExistingMemo {
  title: string
  abstract: string
  createdDaysAgo?: number
  knowledgeType?: KnowledgeType
  ownerUserId?: string
}

export interface MemoClassifierInput {
  topicSummary: string | null
  messages: EvalClassifierMessage[]
  existingMemos?: EvalExistingMemo[]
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
  expectKnowledgeWorthy?: boolean
  expectReviseExisting?: boolean
  expectSettlesOpenActionItem?: boolean
}
