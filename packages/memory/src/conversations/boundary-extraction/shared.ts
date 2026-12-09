import { StreamTypes } from "@threahq/types"
import type { ExtractionContext, ExtractionResult } from "./types"
import type { RecordMessage } from "@threahq/record"

export function cutText(text: string, max: number): string {
  const cut = text.slice(0, max)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}

export const SAME_MOMENT_MS = 60_000

export function formatRelativeAge(date: Date, reference: Date): string {
  const ageMs = reference.getTime() - date.getTime()
  if (ageMs < SAME_MOMENT_MS) return "just now"
  const minutes = Math.floor(ageMs / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

export function isColdStartThread(context: ExtractionContext): boolean {
  return context.streamType === StreamTypes.THREAD && context.activeConversations.length === 0
}

export function coldStartThreadResult(context: ExtractionContext): ExtractionResult {
  return {
    assignments: [{ conversationId: null, isPrimary: true }],
    newConversationTopic: truncateAsTopic(context.newMessage),
    confidence: 1.0,
  }
}

export function truncateAsTopic(message: RecordMessage): string {
  // oxlint-disable-next-line threa/no-regex-over-content-markdown -- deriving the topic from contentJson changes topic text; deferred (INV-58)
  const firstSentence = message.contentMarkdown.split(/[.!?\n]/)[0]?.trim()
  const text = firstSentence && firstSentence.length > 0 ? firstSentence : message.contentMarkdown.trim()

  if (text.length <= 100) {
    return text
  }

  const lastSpace = text.lastIndexOf(" ", 99)
  if (lastSpace > 20) {
    return text.slice(0, lastSpace) + "…"
  }

  return cutText(text, 99) + "…"
}
