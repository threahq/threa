import type { NewMessageInfo } from "@threahq/agent-runtime"
import { AuthorTypes } from "@threahq/types"
import type { Querier } from "../../../db"
import { MessageRepository } from "../../messaging"
import { StreamEventRepository } from "../../streams"
import { resolveActorNames } from "../actor-names"

type MessageChangeEventType = "message_created" | "message_edited" | "message_deleted"

export async function listStreamMessageChanges(
  db: Querier,
  params: {
    workspaceId: string
    streamId: string
    afterSequence: bigint
    excludeAuthorId: string
    limit: number
    types?: MessageChangeEventType[]
    messagesThroughSequence?: bigint
  }
): Promise<NewMessageInfo[]> {
  const { workspaceId, streamId, afterSequence, excludeAuthorId, limit } = params
  const events = await StreamEventRepository.list(db, workspaceId, streamId, {
    types: params.types ?? ["message_created", "message_edited", "message_deleted"],
    afterSequence,
    limit,
  })

  const filteredEvents = events.filter((event) => event.actorId !== excludeAuthorId)
  if (filteredEvents.length === 0) return []

  const changedMessageIds = filteredEvents
    .map((event) => (event.payload as { messageId?: string }).messageId)
    .filter((messageId): messageId is string => typeof messageId === "string")

  const messagesById = await MessageRepository.findByIds(db, workspaceId, changedMessageIds)

  const names = await resolveActorNames(
    db,
    workspaceId,
    filteredEvents.flatMap((event) => (event.actorId ? [event.actorId] : []))
  )

  return filteredEvents.flatMap<NewMessageInfo>((event) => {
    const eventMessageId = (event.payload as { messageId?: string }).messageId
    if (!eventMessageId) return []

    const message = messagesById.get(eventMessageId)
    if (message && params.messagesThroughSequence !== undefined && message.sequence > params.messagesThroughSequence) {
      return []
    }
    const authorId = event.actorId ?? message?.authorId ?? "system"
    const authorType = event.actorType ?? message?.authorType ?? AuthorTypes.SYSTEM
    const authorName = names.get(authorId) ?? (authorType === AuthorTypes.SYSTEM ? "System" : "Unknown")
    const common = {
      sequence: event.sequence,
      authorId,
      authorName,
      authorType,
      createdAt: event.createdAt.toISOString(),
    }

    if (event.eventType === "message_created") {
      if (!message) return []
      return [{ ...common, messageId: message.id, changeType: "message_created", content: message.contentMarkdown }]
    }

    if (event.eventType === "message_edited") {
      return [
        {
          ...common,
          messageId: eventMessageId,
          changeType: "message_edited",
          content: message?.contentMarkdown ? `[Message edited]\n${message.contentMarkdown}` : "[Message edited]",
        },
      ]
    }

    return [{ ...common, messageId: eventMessageId, changeType: "message_deleted", content: "[Message deleted]" }]
  })
}
