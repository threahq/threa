import { StreamTypes } from "@threahq/types"
import type { ExtractionContext, ExtractionResult } from "./types"
import type { RecordMessage } from "@threahq/record"

/**
 * `text.slice(0, max)` that never ends on half of an emoji: providers reject a
 * request body carrying a lone surrogate as invalid JSON.
 */
export function cutText(text: string, max: number): string {
  const cut = text.slice(0, max)
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut
}

/**
 * Two messages sent within this of each other were sent at the same moment.
 * Placement shows context up to this long after the new message, and the
 * prompt renders anything that close as "just now".
 */
export const SAME_MOMENT_MS = 60_000

/**
 * Age of `date` relative to `reference` (the new message), rendered for the
 * prompt: "just now", "5m ago", "3h ago", "2d ago". Ages under
 * {@link SAME_MOMENT_MS}, including context sent just after the new message,
 * read "just now": that skew carries no boundary signal.
 */
export function formatRelativeAge(date: Date, reference: Date): string {
  const ageMs = reference.getTime() - date.getTime()
  if (ageMs < SAME_MOMENT_MS) return "just now"
  const minutes = Math.floor(ageMs / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  // Hours up to two days: "26h ago" carries the overnight-vs-full-day nuance
  // that "1d ago" would flatten, and that nuance is exactly what the model
  // weighs at session boundaries.
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/**
 * A thread whose first message has nothing to be classified against: no active
 * conversation. Every extractor answers this the same way, without a model call.
 */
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

/** The message's own opening, used as a topic when no model wrote one. */
export function truncateAsTopic(message: RecordMessage): string {
  // oxlint-disable-next-line threa/no-regex-over-content-markdown -- deriving the topic from contentJson changes topic text; deferred (INV-58)
  const firstSentence = message.contentMarkdown.split(/[.!?\n]/)[0]?.trim()
  const text = firstSentence && firstSentence.length > 0 ? firstSentence : message.contentMarkdown.trim()

  if (text.length <= 100) {
    return text
  }

  // Find last space before the limit to avoid cutting mid-word.
  const lastSpace = text.lastIndexOf(" ", 99)
  if (lastSpace > 20) {
    return text.slice(0, lastSpace) + "…"
  }

  return cutText(text, 99) + "…"
}
