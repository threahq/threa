export interface BriefCorrectionInput {
  category: "states-decision" | "contradicts-brief" | "chitchat"
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>
  existingBrief?: string
  message: string
}

export interface BriefCorrectionOutput {
  input: BriefCorrectionInput
  wrote: boolean
  briefContent: string | null
  briefVersion: number
  revisionCount: number
  revisionsBefore: number
  error?: string
}

export interface BriefCorrectionExpected {
  shouldWrite: boolean
  briefMustState?: string
  briefMustNotState?: string
}
