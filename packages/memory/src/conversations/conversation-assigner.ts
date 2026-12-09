import type { PoolClient } from "pg"
import { sql } from "@threahq/backend-common"
import { ConversationRepository } from "./repository"
import { RecordStreamRepository, type RecordMessage } from "@threahq/record"
import { emitAssignmentEvents } from "./assignment-events"
import { resolveEventAnchoredParentConversationId } from "./parent-conversation"
import { conversationId } from "@threahq/backend-common"
import {
  ConversationIntents,
  ConversationStatuses,
  StreamTypes,
  type AuthorType,
  type ConversationDirective,
} from "@threahq/types"
import { HttpError } from "@threahq/backend-common"
import { MessageConversationStateRepository } from "./settling-repository"
import { undeclaredSendPlacement, type PlacementStream } from "./extraction-eligibility"
import { assignThreadReply, lockThreadPlacement } from "./deterministic-assignment"
import type { MemoryHost } from "../host"

type AssignerHost = Pick<MemoryHost, "access" | "streams" | "context">

export const PROVISIONAL_ATTACH_WINDOW_MINUTES = 30

export const createConversationAssigner = (host: AssignerHost) => ({
  async assignInTransaction(
    client: PoolClient,
    {
      workspaceId,
      message,
      directive,
      stream,
      initiatingUserId,
    }: {
      workspaceId: string
      message: RecordMessage
      directive: ConversationDirective
      stream?: PlacementStream | null
      initiatingUserId?: string
    }
  ): Promise<string> {
    if (directive.intent === ConversationIntents.THREAD_FROM_MESSAGE) {
      const sourceId = await attachThreadReplyToSource(
        host,
        client,
        workspaceId,
        message,
        directive.sourceConversationId,
        initiatingUserId
      )
      if (sourceId) return sourceId
      return mintConversationForMessage(host, client, workspaceId, message, stream, undefined, initiatingUserId)
    }

    if (directive.intent === ConversationIntents.NEW_SUBTOPIC) {
      return mintOrAttachSubtopicConversation(host, client, workspaceId, message, stream, initiatingUserId)
    }

    if (directive.intent === ConversationIntents.NEW) {
      return mintConversationForMessage(
        host,
        client,
        workspaceId,
        message,
        stream,
        directive.conversationId,
        initiatingUserId
      )
    }

    const target = await ConversationRepository.findByIdForUpdate(client, workspaceId, directive.conversationId)
    if (!target) {
      throw new HttpError("Conversation not found", { status: 400, code: "CONVERSATION_NOT_FOUND" })
    }
    if (target.streamId !== message.streamId) {
      const [targetRoot, messageRoot] = await Promise.all([
        effectiveRootId(client, workspaceId, target.streamId),
        effectiveRootId(client, workspaceId, message.streamId),
      ])
      if (targetRoot !== messageRoot) {
        throw new HttpError("Conversation is in a different root stream", {
          status: 400,
          code: "CONVERSATION_NOT_IN_ROOT",
        })
      }
    }
    await ConversationRepository.addPrimaryMessage(client, workspaceId, target.id, message.id, message.authorId)
    await ConversationRepository.reactivateIfInactive(client, workspaceId, target.id)
    await ConversationRepository.bumpActivityForIds(client, workspaceId, [target.id])
    await emitAssignmentEvents(client, {
      workspaceId,
      message,
      conversationId: target.id,
      created: false,
      reason: "declared",
      initiatingUserId,
    })
    return target.id
  },

  async attachUndeclaredInTransaction(
    client: PoolClient,
    {
      workspaceId,
      message,
      stream,
      authorType,
      now,
    }: {
      workspaceId: string
      message: RecordMessage
      stream: PlacementStream | null
      authorType: AuthorType
      now: Date
    }
  ): Promise<string | null> {
    if (!stream) return null
    const placement = await undeclaredSendPlacement(client, host.streams, { workspaceId, stream, authorType })
    if (placement === "thread") {
      await lockThreadPlacement(client, workspaceId, stream)
      return (await assignThreadReply(client, { workspaceId, message, thread: stream, context: host.context })).id
    }
    if (placement !== "clustered") return null

    const candidate = await findProvisionalCandidate(client, workspaceId, stream, now)
    if (!candidate) return null

    const target = await ConversationRepository.findByIdForUpdate(client, workspaceId, candidate.id)
    if (!target || target.status !== ConversationStatuses.ACTIVE) return null

    await ConversationRepository.addPrimaryMessage(client, workspaceId, target.id, message.id, message.authorId)
    await MessageConversationStateRepository.insertSettling(client, {
      messageId: message.id,
      workspaceId,
      streamId: message.streamId,
      conversationId: target.id,
    })
    await ConversationRepository.bumpActivityForIds(client, workspaceId, [target.id])
    await emitAssignmentEvents(client, {
      workspaceId,
      message,
      conversationId: target.id,
      created: false,
      reason: "provisional",
      settling: true,
    })
    return target.id
  },
})

async function findProvisionalCandidate(
  client: PoolClient,
  workspaceId: string,
  stream: PlacementStream,
  now: Date
): Promise<{ id: string } | null> {
  if (stream.type === StreamTypes.THREAD) return null
  const activeSince = new Date(now.getTime() - PROVISIONAL_ATTACH_WINDOW_MINUTES * 60_000)
  return ConversationRepository.findLatestActiveByStream(client, workspaceId, stream.id, activeSince)
}

async function mintConversationForMessage(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  sendStream: PlacementStream | null | undefined,
  preferredId?: string,
  initiatingUserId?: string
): Promise<string> {
  const newId = preferredId ?? conversationId()
  const stream =
    sendStream !== undefined ? sendStream : await RecordStreamRepository.findById(client, workspaceId, message.streamId)
  await ConversationRepository.insert(client, {
    id: newId,
    streamId: message.streamId,
    workspaceId,
    confidence: 1,
    status: ConversationStatuses.ACTIVE,
    parentConversationId: await resolveEventAnchoredParentConversationId(client, host.context, stream),
  })
  await ConversationRepository.addPrimaryMessage(client, workspaceId, newId, message.id, message.authorId)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [newId])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: newId,
    created: true,
    reason: "declared",
    initiatingUserId,
  })
  return newId
}

async function mintOrAttachSubtopicConversation(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  stream: PlacementStream | null | undefined,
  initiatingUserId?: string
): Promise<string> {
  await client.query(
    sql`SELECT id FROM streams WHERE id = ${message.streamId} AND workspace_id = ${workspaceId} FOR UPDATE`
  )
  const active = (await ConversationRepository.findActiveByStream(client, workspaceId, message.streamId))[0]
  if (!active) {
    return mintConversationForMessage(host, client, workspaceId, message, stream, undefined, initiatingUserId)
  }
  await ConversationRepository.addPrimaryMessage(client, workspaceId, active.id, message.id, message.authorId)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [active.id])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: active.id,
    created: false,
    reason: "declared",
    initiatingUserId,
  })
  return active.id
}

async function attachThreadReplyToSource(
  host: AssignerHost,
  client: PoolClient,
  workspaceId: string,
  message: RecordMessage,
  sourceConversationId: string,
  initiatingUserId?: string
): Promise<string | null> {
  const thread = await RecordStreamRepository.findById(client, workspaceId, message.streamId)
  const source = await ConversationRepository.findByIdForUpdate(client, workspaceId, sourceConversationId)
  const anchorMessageId = thread?.parentAnchorId?.startsWith("msg_") ? thread.parentAnchorId : null
  if (
    !thread?.parentStreamId ||
    !anchorMessageId ||
    !source ||
    source.streamId !== thread.parentStreamId ||
    !source.messageIds.includes(anchorMessageId) ||
    !(await host.access.checkStreamAccess(client, source.streamId, workspaceId, message.authorId))
  ) {
    return null
  }
  await ConversationRepository.addPrimaryMessage(client, workspaceId, source.id, message.id, message.authorId)
  await ConversationRepository.reactivateIfInactive(client, workspaceId, source.id)
  await ConversationRepository.bumpActivityForIds(client, workspaceId, [source.id])
  await emitAssignmentEvents(client, {
    workspaceId,
    message,
    conversationId: source.id,
    created: false,
    reason: "declared",
    initiatingUserId,
  })
  return source.id
}

export async function effectiveRootId(client: PoolClient, workspaceId: string, streamId: string): Promise<string> {
  const stream = await RecordStreamRepository.findById(client, workspaceId, streamId)
  return stream?.rootStreamId ?? streamId
}
