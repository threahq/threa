import type { AgentSessionStartedPayload, JSONContent, MessagesMovedEventPayload } from "@threahq/types"
import type { Querier } from "../../db"
import type { MessageCreatedPayload, MessageEditedPayload } from "./event-service"
import { MessageRepository } from "./repository"

interface EventContent {
  eventType: string
  payload: unknown
}

export function contentMessageIds(event: EventContent): string[] {
  switch (event.eventType) {
    case "message_created":
    case "message_edited":
      return [(event.payload as MessageCreatedPayload | MessageEditedPayload).messageId]
    case "messages:moved":
      return (event.payload as MessagesMovedEventPayload).messages.map((message) => message.id)
    case "agent_session:started": {
      const editedMessageId = (event.payload as AgentSessionStartedPayload).rerunContext?.editedMessageId
      return editedMessageId ? [editedMessageId] : []
    }
    default:
      return []
  }
}

export function withoutDeletedContent<T extends EventContent>(event: T, deletedAtById: ReadonlyMap<string, Date>): T {
  if (!contentMessageIds(event).some((id) => deletedAtById.has(id))) return event
  switch (event.eventType) {
    case "messages:moved": {
      const payload = event.payload as MessagesMovedEventPayload
      const messages = payload.messages.map((message) =>
        deletedAtById.has(message.id) ? { ...message, contentMarkdown: "" } : message
      )
      return { ...event, payload: { ...payload, messages } }
    }
    case "agent_session:started": {
      const payload = event.payload as AgentSessionStartedPayload
      const rerunContext = { ...payload.rerunContext, editedMessageBefore: null, editedMessageAfter: null }
      return { ...event, payload: { ...payload, rerunContext } }
    }
    default: {
      const payload = event.payload as MessageCreatedPayload | MessageEditedPayload
      return {
        ...event,
        payload: {
          messageId: payload.messageId,
          contentJson: { type: "doc", content: [{ type: "paragraph" }] } satisfies JSONContent,
          contentMarkdown: "",
          revision: payload.revision,
          ...("clientMessageId" in payload && { clientMessageId: payload.clientMessageId }),
          ...("sessionId" in payload && { sessionId: payload.sessionId }),
          deletedAt: deletedAtById.get(payload.messageId)!.toISOString(),
        },
      }
    }
  }
}

export async function stripDeletedContent<T extends EventContent>(
  db: Querier,
  workspaceId: string,
  events: T[]
): Promise<T[]> {
  const deletedAtById = await MessageRepository.findDeletedAt(db, workspaceId, events.flatMap(contentMessageIds))
  return events.map((event) => withoutDeletedContent(event, deletedAtById))
}
