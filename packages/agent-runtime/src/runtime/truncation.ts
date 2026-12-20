import type { ModelMessage } from "ai"
import { logger } from "../logger"

export const MAX_MESSAGE_CHARS = 400_000

export const MAX_SINGLE_MESSAGE_CHARS = 50_000

export const TRUNCATED_HISTORY_NOTE = "[Earlier messages are cut here to fit the context window.]"

export function messageChars(message: ModelMessage): number {
  if (message.role === "tool") {
    return message.content.reduce((sum, part) => {
      if (part.type === "tool-result" && "value" in part.output) {
        if (part.output.type === "text") return sum + part.output.value.length
        return sum + JSON.stringify(part.output.value).length
      }
      return sum
    }, 0)
  }

  const content = "content" in message ? message.content : ""
  if (typeof content === "string") return content.length
  if (Array.isArray(content)) {
    return content.reduce((sum: number, part) => {
      if ("text" in part && typeof part.text === "string") return sum + part.text.length
      if (part.type === "tool-call") return sum + JSON.stringify(part.input ?? null).length
      return sum
    }, 0)
  }
  return 0
}

function truncateSingleMessage(message: ModelMessage, maxChars: number): ModelMessage {
  const length = messageChars(message)
  if (length <= maxChars) return message

  logger.warn({ messageLength: length, maxChars, role: message.role }, "Truncating oversized message")

  if (message.role === "tool") {
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type === "tool-result" && "value" in part.output) {
          const resultStr = part.output.type === "text" ? part.output.value : JSON.stringify(part.output.value)
          if (resultStr.length > maxChars) {
            return {
              ...part,
              output: {
                type: "text" as const,
                value: resultStr.slice(0, maxChars) + "\n\n[... content truncated due to length ...]",
              },
            }
          }
        }
        return part
      }),
    }
  }

  const content = "content" in message ? message.content : ""

  if (typeof content === "string") {
    const truncated = content.slice(0, maxChars) + "\n\n[... content truncated due to length ...]"
    return { ...message, content: truncated } as ModelMessage
  }

  if (Array.isArray(content)) {
    let remainingChars = maxChars
    const truncatedParts = []

    for (const part of content) {
      if ("text" in part && typeof part.text === "string") {
        if (part.text.length <= remainingChars) {
          truncatedParts.push(part)
          remainingChars -= part.text.length
        } else {
          truncatedParts.push({
            ...part,
            text: part.text.slice(0, remainingChars) + "\n\n[... content truncated ...]",
          })
          remainingChars = 0
        }
      } else {
        truncatedParts.push(part)
      }
      if (remainingChars === 0) break
    }

    return { ...message, content: truncatedParts } as ModelMessage
  }

  return message
}

export function truncateMessages(messages: ModelMessage[], maxChars: number): ModelMessage[] {
  if (messages.length === 0) return messages

  const truncatedIndividual = messages.map((msg) => truncateSingleMessage(msg, MAX_SINGLE_MESSAGE_CHARS))

  let totalLength = 0
  for (const msg of truncatedIndividual) {
    totalLength += messageChars(msg)
  }

  if (totalLength <= maxChars) return truncatedIndividual

  logger.warn(
    { totalLength, maxChars, messageCount: truncatedIndividual.length },
    "Truncating messages to stay within context limit"
  )

  const kept: ModelMessage[] = []
  let keptLength = 0

  for (let i = truncatedIndividual.length - 1; i >= 0; i--) {
    const msg = truncatedIndividual[i]
    const msgLength = messageChars(msg)

    if (keptLength + msgLength > maxChars && kept.length > 0) {
      break
    }

    kept.unshift(msg)
    keptLength += msgLength
  }

  while (kept[0]?.role === "tool") kept.shift()
  if (kept[0] && kept[0].role !== "user") kept.unshift({ role: "user", content: TRUNCATED_HISTORY_NOTE })

  logger.info(
    { keptLength, keptCount: kept.length, droppedCount: truncatedIndividual.length - kept.length },
    "Messages truncated"
  )

  return kept
}
