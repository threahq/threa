import type { Querier } from "../../db"
import {
  StreamTypes,
  type AuthorType,
  type JSONContent,
  type CallStartedEventPayload,
  type DelegationCreatedEventPayload,
} from "@threahq/types"
import { anchorMessageId } from "@threahq/record"
import { StreamEventRepository, type Stream } from "../streams"
import { MessageRepository, type Message } from "./repository"

const MAX_BRIEF_CHARS = 800

function textDoc(text: string): JSONContent {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }
}

export function serializeThreadAnchorCard(eventType: string, payload: unknown): string | null {
  if (eventType === "delegation:created") {
    const p = payload as DelegationCreatedEventPayload
    const brief = p.brief.length > MAX_BRIEF_CHARS ? `${p.brief.slice(0, MAX_BRIEF_CHARS)}…` : p.brief
    return `Delegation: ${p.title}\n\n${brief}`
  }
  if (eventType === "call_started") {
    const p = payload as CallStartedEventPayload
    return `Call started (${p.mode === "audio_only" ? "audio" : "video"})`
  }
  return null
}

type AnchoredStream = Pick<Stream, "id" | "workspaceId" | "type" | "parentAnchorId">

export async function findThreadOpening(db: Querier, stream: AnchoredStream): Promise<Message | null> {
  return stream.type === StreamTypes.THREAD ? findAnchorOpening(db, stream) : null
}

export async function findAnchorOpening(
  db: Querier,
  stream: Pick<Stream, "id" | "workspaceId" | "parentAnchorId">
): Promise<Message | null> {
  const anchorId = stream.parentAnchorId
  if (!anchorId) return null
  if (anchorMessageId(stream)) return MessageRepository.findThreadRoot(db, stream.workspaceId, stream)

  const event = await StreamEventRepository.findById(db, stream.workspaceId, anchorId)
  if (!event) return null
  const text = serializeThreadAnchorCard(event.eventType, event.payload)
  if (!text) return null

  return {
    id: event.id,
    streamId: event.streamId,
    sequence: event.sequence,
    authorId: event.actorId ?? "",
    authorType: event.actorType ?? ("user" as AuthorType),
    contentJson: textDoc(text),
    contentMarkdown: text,
    replyCount: 0,
    clientMessageId: null,
    sentVia: null,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    editedAt: null,
    deletedAt: null,
    createdAt: event.createdAt,
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
}

export interface MessageWindow {
  opening: Message | null
  messages: Message[]
}

async function withOpening(db: Querier, stream: AnchoredStream, messages: Message[]): Promise<MessageWindow> {
  const opening = await findThreadOpening(db, stream)
  return { opening, messages: opening ? messages.filter((m) => m.id !== opening.id) : messages }
}

export const MessageWindows = {
  async latest(db: Querier, stream: AnchoredStream, limit: number): Promise<MessageWindow> {
    return withOpening(db, stream, await MessageRepository.list(db, stream.workspaceId, stream.id, { limit }))
  },

  async before(db: Querier, stream: AnchoredStream, beforeSequence: bigint, limit: number): Promise<MessageWindow> {
    const messages = await MessageRepository.list(db, stream.workspaceId, stream.id, { beforeSequence, limit })
    return withOpening(db, stream, messages)
  },

  async around(
    db: Querier,
    stream: AnchoredStream,
    messageId: string,
    messagesBefore: number,
    messagesAfter: number
  ): Promise<MessageWindow> {
    const messages = await MessageRepository.findSurrounding(
      db,
      stream.workspaceId,
      messageId,
      stream.id,
      messagesBefore,
      messagesAfter
    )
    return withOpening(db, stream, messages)
  },
}
