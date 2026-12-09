import { OutboxRepository, type Querier } from "@threahq/backend-common"
import type { AuthorType, JSONContent } from "@threahq/types"
import { AuthorTypes } from "@threahq/types"

export interface NormalizedMessagePayload {
  workspaceId: string
  streamId: string
  event: {
    id: string
    sequence: string
    actorType: AuthorType
    actorId: string | null
    payload: {
      messageId: string
      contentMarkdown: string
      contentJson: JSONContent | null
      metadata: Record<string, string>
    }
  }
}

export interface RecordMessageEventBody {
  messageId: string
  contentMarkdown: string
  contentJson: JSONContent | null
  metadata?: Record<string, string>
}

export type RecordMessageCreatedPayload = {
  workspaceId: string
  streamId: string
  event: {
    id: string
    sequence: bigint | string
    actorType: AuthorType | null
    actorId: string | null
    payload: RecordMessageEventBody
  }
}

export type RecordMessageEditedPayload = {
  workspaceId: string
  streamId: string
  event: { payload: { messageId: string } }
}

export type RecordMessageDeletedPayload = {
  workspaceId: string
  streamId: string
  messageId: string
  deletedAt: string
}

export type RecordOutboxPayloadMap = {
  "message:created": RecordMessageCreatedPayload
  "message:edited": RecordMessageEditedPayload
  "message:deleted": RecordMessageDeletedPayload
}

export type RecordOutboxEntry = {
  [K in keyof RecordOutboxPayloadMap]: { eventType: K; payload: RecordOutboxPayloadMap[K] }
}[keyof RecordOutboxPayloadMap]

export const RecordOutboxRepository = {
  async insertMany(db: Querier, entries: RecordOutboxEntry[]): Promise<void> {
    await OutboxRepository.insertMany(db, entries)
  },
}

export function parseMessagePayload(payload: unknown): NormalizedMessagePayload | null {
  if (!payload || typeof payload !== "object") {
    return null
  }

  const p = payload as Record<string, unknown>

  if (typeof p.workspaceId !== "string" || typeof p.streamId !== "string") {
    return null
  }

  const event = p.event as Record<string, unknown> | undefined

  if (event && typeof event === "object") {
    const eventPayload = event.payload as Record<string, unknown> | undefined

    if (eventPayload && typeof eventPayload === "object" && typeof eventPayload.messageId === "string") {
      return {
        workspaceId: p.workspaceId,
        streamId: p.streamId,
        event: {
          id: (event.id as string) ?? "",
          sequence: (event.sequence as string) ?? "0",
          actorType: (event.actorType as AuthorType) ?? AuthorTypes.USER,
          actorId: (event.actorId as string | null) ?? null,
          payload: {
            messageId: eventPayload.messageId,
            contentMarkdown: (eventPayload.contentMarkdown as string) ?? "",
            contentJson:
              eventPayload.contentJson &&
              typeof eventPayload.contentJson === "object" &&
              !Array.isArray(eventPayload.contentJson)
                ? (eventPayload.contentJson as JSONContent)
                : null,
            metadata:
              eventPayload.metadata &&
              typeof eventPayload.metadata === "object" &&
              !Array.isArray(eventPayload.metadata)
                ? (eventPayload.metadata as Record<string, string>)
                : {},
          },
        },
      }
    }
  }

  return null
}
