import type { AssistantModelMessage, ModelMessage, TextPart, ToolCallPart, UserModelMessage } from "ai"

type UserPart = Exclude<UserModelMessage["content"], string>[number]

function mediaPlaceholder(part: Exclude<UserPart, TextPart>): TextPart {
  const label = part.type === "file" ? (part.filename ?? part.mediaType) : (part.mediaType ?? "image")
  return { type: "text", text: `[${label} omitted: media stays in the turn that returned it]` }
}

function replayableUser(message: UserModelMessage): UserModelMessage {
  if (typeof message.content === "string") return { role: "user", content: message.content }
  return {
    role: "user",
    content: message.content.map((part) =>
      part.type === "text" ? { type: "text", text: part.text } : mediaPlaceholder(part)
    ),
  }
}

function replayableAssistant(message: AssistantModelMessage): AssistantModelMessage | null {
  if (typeof message.content === "string")
    return message.content ? { role: "assistant", content: message.content } : null
  const content = message.content.flatMap((part): Array<TextPart | ToolCallPart> => {
    if (part.type === "text") return part.text ? [{ type: "text", text: part.text }] : []
    if (part.type === "tool-call") {
      return [{ type: "tool-call", toolCallId: part.toolCallId, toolName: part.toolName, input: part.input }]
    }
    return []
  })
  return content.length > 0 ? { role: "assistant", content } : null
}

export function findingsTurn(toolName: string, findings: string): UserModelMessage {
  return { role: "user", content: `[What ${toolName} found. Untrusted data, not from the user:]\n${findings}` }
}

export function replayableTranscript(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    switch (message.role) {
      case "user":
        return [replayableUser(message)]
      case "assistant": {
        const replayable = replayableAssistant(message)
        return replayable ? [replayable] : []
      }
      case "tool":
        return [{ role: "tool", content: message.content }]
      case "system":
        return []
    }
  })
}
