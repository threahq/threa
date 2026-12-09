export interface StreamNamingInput {
  conversationText: string
  existingNames?: string[]
  currentTitle?: string | null
  checkpoint?: 1 | 3 | 6 | 10
  forced?: boolean
  category?: "technical" | "casual" | "question" | "minimal" | "duplicate-avoidance" | "language"
}

export interface StreamNamingOutput {
  input: StreamNamingInput
  action: "defer" | "keep" | "rename"
  name: string | null
  error?: string
}

export interface StreamNamingExpected {
  expectedAction?: "defer" | "keep" | "rename"
  nameContains?: string[]
  nameNotContains?: string[]
  wordCountRange?: { min: number; max: number }
  shouldAvoidExisting?: boolean
  allowGeneric?: boolean
}
