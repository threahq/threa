import {
  AuthorTypes,
  type EnclaveSealedStreamMessage,
  type EnclaveSealedThreadOpening,
  type EnclaveStreamEnvelope,
} from "@threahq/types"
import type { Message } from "../messaging"

type SealedHistoryItem = EnclaveSealedThreadOpening & { sequence: string }

function sealedRole(message: Message, replySenderId: string): "user" | "assistant" {
  return message.authorId === replySenderId ? "assistant" : "user"
}

export function toSealedHistory(messages: Message[], replySenderId: string): SealedHistoryItem[] {
  return messages
    .filter((m) => m.ciphertext && m.envelope)
    .map((m) => ({
      ciphertext: m.ciphertext!.toString("base64"),
      envelope: m.envelope as EnclaveStreamEnvelope,
      role: sealedRole(m, replySenderId),
      sequence: m.sequence.toString(),
    }))
}

export function toSealedThreadOpening(
  opening: Message | null,
  replySenderId: string
): EnclaveSealedThreadOpening | undefined {
  if (!opening?.ciphertext || !opening.envelope) return undefined
  return {
    ciphertext: opening.ciphertext.toString("base64"),
    envelope: opening.envelope as EnclaveStreamEnvelope,
    role: sealedRole(opening, replySenderId),
  }
}

export function toEnclaveSealedMessage(
  message: Message,
  authorNames: ReadonlyMap<string, string>
): EnclaveSealedStreamMessage | undefined {
  if (!message.ciphertext || !message.envelope) return undefined
  return {
    ciphertext: message.ciphertext.toString("base64"),
    envelope: message.envelope as EnclaveStreamEnvelope,
    messageId: message.id,
    ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
    authorId: message.authorId,
    authorType: message.authorType,
    authorName: authorNames.get(message.authorId) ?? (message.authorType === AuthorTypes.SYSTEM ? "System" : "Unknown"),
    createdAt: message.createdAt.toISOString(),
  }
}
