import { getDateKey } from "@threahq/backend-common"

export const PREPARED_RECALL_QUESTION = {
  instructions: (index: number) =>
    `How much should a reply to the latest message in "query" take candidate [${index}] in the candidates list into account?`,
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

export interface RecallConversation {
  topic: string | null
  messages: Array<{ author: string; content: string }>
}

export function preparedRecallScoringQuery(
  message: string,
  asker: RecallAsker | undefined,
  conversation: RecallConversation | undefined
): string {
  let latest = message
  if (asker) {
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone: asker.timezone, weekday: "long" }).format(
      asker.askedAt
    )
    latest = `${asker.name}, ${weekday} ${getDateKey(asker.askedAt, asker.timezone)}: ${message}`
  }
  if (!conversation) return latest
  const heading = conversation.topic
    ? `Earlier in the conversation (topic: ${conversation.topic}):`
    : "Earlier in the conversation:"
  const earlier = conversation.messages
    .map((m) => `${m.author}: ${[...m.content].slice(0, PREPARED_RECALL_CONVERSATION_MESSAGE_MAX_CHARS).join("")}`)
    .join("\n")
  return `${heading}\n${earlier}\n\nLatest message:\n${latest}`
}

export const PREPARED_RECALL_CONVERSATION_MESSAGES = 3
export const PREPARED_RECALL_CONVERSATION_MESSAGE_MAX_CHARS = 400
export const PREPARED_RECALL_MIN_SCORE = 0.5
export const PREPARED_RECALL_CANDIDATE_LIMIT = 30
export const PREPARED_RECALL_MAX_MEMOS = 5
export const PREPARED_RECALL_QUERY_MAX_CHARS = 2000
export const PREPARED_RECALL_TIMEOUT_MS = 5000
export const PREPARED_RECALL_LLM_SCORER_TIMEOUT_MS = 4000
