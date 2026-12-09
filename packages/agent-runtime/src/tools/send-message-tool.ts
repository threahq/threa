import { tool } from "ai"
import type { Tool } from "ai"
import { z } from "zod"
import type { SourceItem } from "@threahq/types"

const SendMessageSchema = z.object({
  content: z.string().describe("The message content to send"),
})

export type SendMessageInput = z.infer<typeof SendMessageSchema>

export interface SendMessageInputWithSources extends SendMessageInput {
  sources?: SourceItem[]
}

export interface SendMessageResult {
  messageId: string
  content: string
}

export function createSendMessageTool(): Tool<SendMessageInput, never> {
  return tool({
    description: "Send a message to the conversation. You can call this multiple times to send multiple messages.",
    inputSchema: SendMessageSchema,
  })
}
