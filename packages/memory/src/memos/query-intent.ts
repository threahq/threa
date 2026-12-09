export type MemoQueryIntent = "entity" | "temporal" | "general"

export interface MemoQueryIntentResult {
  intent: MemoQueryIntent
  keywordWeight: number
  semanticWeight: number
}

const HAS_DIGITS = /\p{Nd}/u

export function classifyMemoQueryIntent(query: string): MemoQueryIntentResult {
  const trimmed = query.trim()
  const tokens = trimmed.length === 0 ? [] : trimmed.split(/\s+/)

  if (HAS_DIGITS.test(trimmed)) {
    return { intent: "temporal", keywordWeight: 0.7, semanticWeight: 0.3 }
  }

  if (tokens.length > 0 && tokens.length <= 2) {
    return { intent: "entity", keywordWeight: 0.35, semanticWeight: 0.65 }
  }

  return { intent: "general", keywordWeight: 0.5, semanticWeight: 0.5 }
}
