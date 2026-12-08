import { getDateKey } from "@threahq/backend-common"

// Prepared recall: before the first model call, the trigger message is matched
// against the memos this turn's audience may read and the decision model keeps
// the ones a reply should take into account. The ladder judges the bearing on
// a reply, not the match to a query: a peanut allergy does not answer "what
// should I bring to the picnic", but a reply that ignored it would be wrong.
// Deliberately free of cues about the content itself (INV-54).
export const PREPARED_RECALL_QUESTION = {
  instructions: (index: number) =>
    `How much should a reply to the message in "query" take candidate [${index}] in the candidates list into account?`,
  criteria: [
    "has no bearing on a reply to the message",
    "shares a topic with the message, but a good reply would not use it",
    "a good reply would take it into account",
    "a reply that ignored it would be wrong, unsafe, or contradict what the people involved have said",
  ],
} as const

export interface RecallAsker {
  name: string
  askedAt: Date
  timezone: string
}

/**
 * What the scorer judges candidates against. Bearing on a reply depends on who
 * asks and when: their own day off matters to their scheduling, a colleague's
 * leave only to the weeks it spans. The memo search embeds the bare message.
 */
export function preparedRecallScoringQuery(message: string, asker: RecallAsker | undefined): string {
  if (!asker) return message
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: asker.timezone, weekday: "long" }).format(asker.askedAt)
  return `${asker.name}, ${weekday} ${getDateKey(asker.askedAt, asker.timezone)}: ${message}`
}

/** Between the second and third rungs: a memo is kept only when a good reply would use it. */
export const PREPARED_RECALL_MIN_SCORE = 0.5
export const PREPARED_RECALL_CANDIDATE_LIMIT = 30
export const PREPARED_RECALL_MAX_MEMOS = 5
/** Long pastes carry their point early; the rest only dilutes the embedding. */
export const PREPARED_RECALL_QUERY_MAX_CHARS = 2000
/** The query embedding has no deadline of its own; scoring stops itself first. */
export const PREPARED_RECALL_TIMEOUT_MS = 5000
/**
 * The language-model scorer's budget for recall. It must end inside PREPARED_RECALL_TIMEOUT_MS, which also covers the
 * memo search: the recall deadline does not abort the scorer, so a longer budget pays for a call nobody waits for.
 */
export const PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS = 4000
