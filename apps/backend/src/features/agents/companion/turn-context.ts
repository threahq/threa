import type { ModelMessage } from "ai"

export const TURN_CONTEXT_HEADER =
  "[Context for this turn, from Threa, not from anyone in the conversation. It replaces the context of your earlier turns.]"

export function turnContextMessage(volatile: string): ModelMessage[] {
  const context = volatile.trim()
  return context ? [{ role: "user", content: `${TURN_CONTEXT_HEADER}\n\n${context}` }] : []
}

export function isTurnContextMessage(message: ModelMessage): boolean {
  return message.role === "user" && typeof message.content === "string" && message.content.startsWith(TURN_CONTEXT_HEADER)
}
