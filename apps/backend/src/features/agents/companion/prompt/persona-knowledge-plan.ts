import type { PersonaAttachmentContextMode } from "@threahq/types"
import { PERSONA_ATTACHMENT_BLOCK_MAX_CHARS, PERSONA_ATTACHMENT_INLINE_FULLTEXT_MAX_CHARS } from "../../config"

export const PERSONA_KNOWLEDGE_PROCESSING_NOTE = "(processing — content not yet available)"

export const PERSONA_KNOWLEDGE_FAILURE_NOTE = "(extraction failed — content unavailable)"

export const PERSONA_KNOWLEDGE_TRUNCATION_MARKER = "…[truncated]"

export interface PersonaKnowledgeLengths {
  fullTextChars: number | null
  summaryChars: number | null
  extractionFailed?: boolean
}

export type PersonaKnowledgeSource = "fullText" | "summary" | "processingNote" | "failureNote" | "marker"

export interface PersonaKnowledgePlan {
  mode: PersonaAttachmentContextMode
  truncated: boolean
  source: PersonaKnowledgeSource
  truncateAt: number | null
}

const MODE_BY_SOURCE: Record<Exclude<PersonaKnowledgeSource, "marker">, PersonaAttachmentContextMode> = {
  fullText: "full",
  summary: "summary",
  processingNote: "name_only",
  failureNote: "name_only",
}

function hasContent(chars: number | null): boolean {
  return chars != null && chars > 0
}

interface Candidate {
  source: Exclude<PersonaKnowledgeSource, "marker">
  len: number
}

function candidatesFor(item: PersonaKnowledgeLengths): Candidate[] {
  const candidates: Candidate[] = []
  if (hasContent(item.fullTextChars) && item.fullTextChars! <= PERSONA_ATTACHMENT_INLINE_FULLTEXT_MAX_CHARS) {
    candidates.push({ source: "fullText", len: item.fullTextChars! })
  }
  if (hasContent(item.summaryChars)) {
    candidates.push({ source: "summary", len: item.summaryChars! })
  }
  if (candidates.length === 0) {
    candidates.push(
      item.extractionFailed
        ? { source: "failureNote", len: PERSONA_KNOWLEDGE_FAILURE_NOTE.length }
        : { source: "processingNote", len: PERSONA_KNOWLEDGE_PROCESSING_NOTE.length }
    )
  }
  return candidates
}

export function planPersonaKnowledge(items: PersonaKnowledgeLengths[]): PersonaKnowledgePlan[] {
  const plans: PersonaKnowledgePlan[] = []
  let usedChars = 0

  for (const item of items) {
    const remaining = PERSONA_ATTACHMENT_BLOCK_MAX_CHARS - usedChars
    if (remaining <= 0) {
      plans.push({ mode: "name_only", truncated: false, source: "marker", truncateAt: null })
      continue
    }

    const candidates = candidatesFor(item)
    const whole = candidates.find((candidate) => candidate.len <= remaining)
    if (whole) {
      usedChars += whole.len
      plans.push({ mode: MODE_BY_SOURCE[whole.source], truncated: false, source: whole.source, truncateAt: null })
      continue
    }

    const smallest = candidates.reduce((a, b) => (b.len < a.len ? b : a))
    usedChars = PERSONA_ATTACHMENT_BLOCK_MAX_CHARS
    plans.push({
      mode: MODE_BY_SOURCE[smallest.source],
      truncated: true,
      source: smallest.source,
      truncateAt: remaining,
    })
  }

  return plans
}
