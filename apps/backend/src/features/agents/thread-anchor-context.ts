import type { Querier } from "../../db"
import type { AuthorType, JSONContent, CallStartedEventPayload, DelegationCreatedEventPayload } from "@threahq/types"
import { MessageRepository, type Message } from "../messaging"
import { StreamEventRepository, type Stream } from "../streams"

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

export async function findThreadAnchorContext(db: Querier, stream: Stream): Promise<Message | null> {
  const anchorId = stream.parentAnchorId
  if (!anchorId) return null
  if (anchorId.startsWith("msg_"))
    return MessageRepository.findThreadRoot(db, stream.workspaceId, { parentAnchorId: anchorId })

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
