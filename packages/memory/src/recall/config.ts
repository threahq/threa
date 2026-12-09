import { getDateKey } from "@threahq/backend-common"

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

export function preparedRecallScoringQuery(message: string, asker: RecallAsker | undefined): string {
  if (!asker) return message
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: asker.timezone, weekday: "long" }).format(asker.askedAt)
  return `${asker.name}, ${weekday} ${getDateKey(asker.askedAt, asker.timezone)}: ${message}`
}

export const PREPARED_RECALL_MIN_SCORE = 0.5
export const PREPARED_RECALL_CANDIDATE_LIMIT = 30
export const PREPARED_RECALL_MAX_MEMOS = 5
export const PREPARED_RECALL_QUERY_MAX_CHARS = 2000
export const PREPARED_RECALL_TIMEOUT_MS = 5000
export const PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS = 4000
