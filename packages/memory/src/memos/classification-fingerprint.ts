import { createHash } from "node:crypto"
import type { RecordMessage as Message } from "@threahq/record"
import type { Conversation } from "../conversations/repository"
import type { Memo } from "./repository"

export function classificationFingerprint(
  conversation: Pick<Conversation, "status" | "topicSummary" | "participantIds" | "messageIds">,
  messages: Message[],
  existingMemos: Memo[],
  openActionItems: Memo[]
): string {
  const messageById = new Map(messages.map((m) => [m.id, m]))

  const parts = [
    `status:${conversation.status}`,
    `topic:${conversation.topicSummary ?? ""}`,
    `participants:${[...conversation.participantIds].sort().join(",")}`,
    ...conversation.messageIds.map((id) => {
      const message = messageById.get(id)
      if (!message) return `m:${id}:missing`
      return `m:${id}:${message.editedAt?.getTime() ?? 0}:${message.deletedAt?.getTime() ?? 0}`
    }),
    ...[...existingMemos].map((memo) => `memo:${memo.id}:${memo.version}`).sort(),
    ...openActionItems.map((memo) => `open:${memo.id}:${memo.cardVersion}`).sort(),
  ]

  return createHash("sha256").update(parts.join("\n")).digest("hex")
}
