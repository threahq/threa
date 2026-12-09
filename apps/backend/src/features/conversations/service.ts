import { Pool } from "pg"
import { withClient, withTransaction, type Querier } from "../../db"
import {
  ConversationRepository,
  distinctAuthors,
  type Conversation,
  MessageConversationStateRepository,
  emitSettledConversationUpdates,
  effectiveRootId,
  resolveEventAnchoredParentConversationId,
  resolveConversationDelivery,
  addStalenessFields,
  type ConversationWithStaleness,
  MemoRepository,
} from "@threahq/memory"
import { ConversationFeedbackRepository } from "./feedback-repository"
import { ConversationBoardRepository } from "./board-repository"
import { MessageRepository, type Message } from "../messaging"
import {
  assertStreamWritable,
  assertStreamsWritable,
  StreamRepository,
  applySparseRead,
  applySparseUnread,
  type ReadStateSnapshot,
} from "../streams"
import { ActivityRepository } from "../activity"
import { AttachmentRepository, hydrateAttachmentSummaries } from "../attachments"
import { LinkPreviewRepository, toLinkPreviewSummary } from "../link-previews"
import { resolveMemoEmbedSummariesForMessages, threaContextEnrichment } from "../memos"
import { OutboxRepository } from "../../lib/outbox"
import { conversationFeedbackId, conversationId as generateConversationId } from "../../lib/id"
import { HttpError } from "../../lib/errors"
import { logger } from "../../lib/logger"
import { DynamicNamingStateRepository } from "../dynamic-naming"
import { findSharedTree } from "../stream-connections"
import {
  BOARD_TAIL_MAX_ROWS,
  ConversationStatuses,
  StreamTypes,
  type AttachmentSummary,
  type BoardLens,
  type BoardScopeStreamType,
  type ConversationStatus,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
  TitleSources,
} from "@threahq/types"

export interface ListConversationsOptions {
  status?: ConversationStatus
  limit?: number
}

export interface ListWorkspaceConversationsOptions extends ListConversationsOptions {
  lens?: BoardLens
  scopeStreamIds?: string[]
  scopeStreamTypes?: string[]
  excludeStreamIds?: string[]
  excludeStreamTypes?: string[]
  scopeLabelIds?: string[]
  excludeLabelIds?: string[]
  showArchived?: boolean
  cursor?: { lastActivityAt: string; id: string }
}

export interface BoardPostMessage {
  id: string
  streamId: string
  authorId: string
  authorType: Message["authorType"]
  contentMarkdown: string
  reactions: Record<string, string[]>
  attachments: AttachmentSummary[]
  linkPreviews: LinkPreviewSummary[]
  createdAt: Date
  editedAt: Date | null
  deletedAt: Date | null
}

export interface StreamConversation extends ConversationWithStaleness {
  settlingMessageIds: string[]
}

export interface BoardPost {
  conversation: ConversationWithStaleness
  openingMessage: BoardPostMessage | null
  recentMessages: BoardPostMessage[]
  totalReplies: number
  streamIds: string[]
  hasCapturedMemo: boolean
  settlingMessageIds: string[]
  isMine: boolean
  rootStreamId: string
  rootStreamType: BoardScopeStreamType | undefined
  rootArchived: boolean
}

export interface ReassignMessageParams {
  workspaceId: string
  conversationId: string
  messageId: string
  userId: string
}

export interface ReassignMessageResult {
  conversation: ConversationWithStaleness
  previousConversation: ConversationWithStaleness | null
}

export interface SettleMessageParams {
  workspaceId: string
  conversationId: string
  messageId: string
  userId: string
}

export interface SettleMessageResult {
  conversation: ConversationWithStaleness
  previousConversation: null
  settlingMessageIds: string[]
}

export interface SplitThreadParams {
  workspaceId: string
  conversationId: string
  threadStreamId: string
  actorUserId: string
}

export interface SplitThreadResult {
  conversation: ConversationWithStaleness
  sourceConversation: ConversationWithStaleness
}

export type ReassignMessagesTarget = { kind: "existing"; conversationId: string } | { kind: "new" }

export interface ReassignMessagesParams {
  workspaceId: string
  streamId: string
  messageIds: string[]
  target: ReassignMessagesTarget
  actorUserId: string
}

export interface ReassignMessagesResult {
  conversation: ConversationWithStaleness
  sourceConversations: ConversationWithStaleness[]
}

export interface ApplySplitGroup {
  title: string
  summary?: string
  messageIds: string[]
}

export interface ApplySplitParams {
  workspaceId: string
  streamId: string
  conversationId: string
  groups: ApplySplitGroup[]
  actorUserId: string
}

export interface ApplySplitResult {
  conversation: ConversationWithStaleness
  newConversations: ConversationWithStaleness[]
}

class StaleMessagePlacementError extends Error {}

export class ConversationService {
  constructor(private pool: Pool) {}

  async getById(workspaceId: string, conversationId: string): Promise<ConversationWithStaleness | null> {
    const conversation = await ConversationRepository.findById(this.pool, workspaceId, conversationId)
    if (!conversation) return null
    return addStalenessFields(conversation)
  }

  async listByStream(
    workspaceId: string,
    streamId: string,
    options?: ListConversationsOptions
  ): Promise<StreamConversation[]> {
    const conversations = await ConversationRepository.findByStreamIncludingThreads(
      this.pool,
      workspaceId,
      streamId,
      options
    )
    const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
      this.pool,
      workspaceId,
      conversations.map((c) => c.id)
    )
    return conversations.map((conversation) => ({
      ...addStalenessFields(conversation),
      settlingMessageIds: settlingByConversation.get(conversation.id) ?? [],
    }))
  }

  async listByWorkspace(
    workspaceId: string,
    userId: string,
    options?: ListWorkspaceConversationsOptions
  ): Promise<{ posts: BoardPost[]; nextCursor: string | null }> {
    const limit = options?.limit ?? 50
    const rows = await ConversationBoardRepository.findByWorkspaceForViewer(this.pool, workspaceId, userId, {
      ...options,
      limit,
    })
    const conversations = rows.map(addStalenessFields)

    const posts = await this.buildBoardPosts(workspaceId, conversations, userId)

    const last = conversations.length === limit ? conversations[conversations.length - 1] : null
    const nextCursor = last ? `${last.lastActivityAt.toISOString()}|${last.id}` : null
    return { posts, nextCursor }
  }

  async getBoardPostById(workspaceId: string, conversationId: string, userId: string): Promise<BoardPost | null> {
    const conversation = await ConversationRepository.findById(this.pool, workspaceId, conversationId)
    if (!conversation || conversation.messageIds.length === 0) return null
    const [post] = await this.buildBoardPosts(workspaceId, [addStalenessFields(conversation)], userId)
    return post ?? null
  }

  private async buildBoardPosts(
    workspaceId: string,
    conversations: ConversationWithStaleness[],
    userId: string
  ): Promise<BoardPost[]> {
    if (conversations.length === 0) return []

    const streamIds = [...new Set(conversations.map((c) => c.streamId))]
    const streamById = new Map(
      (await StreamRepository.findByIds(this.pool, workspaceId, streamIds)).map((s) => [s.id, s])
    )
    const missingRootIds = [
      ...new Set(
        [...streamById.values()]
          .map((s) => s.rootStreamId)
          .filter((id): id is string => Boolean(id) && !streamById.has(id!))
      ),
    ]
    for (const root of await StreamRepository.findByIds(this.pool, workspaceId, missingRootIds)) {
      streamById.set(root.id, root)
    }
    const sealedAnchorIds = new Set(
      await StreamRepository.filterEffectivelyArchivedIds(this.pool, workspaceId, streamIds)
    )

    const memberIdsToFetch = new Set<string>()
    for (const conversation of conversations) {
      const stream = streamById.get(conversation.streamId)
      const anchorMessageId = stream?.parentAnchorId?.startsWith("msg_") ? stream.parentAnchorId : null
      if (stream?.type === StreamTypes.THREAD && anchorMessageId) memberIdsToFetch.add(anchorMessageId)
      for (const id of conversation.messageIds) memberIdsToFetch.add(id)
    }
    const memberIds = [...memberIdsToFetch]
    const messageById: Map<string, Message> =
      memberIds.length > 0 ? await MessageRepository.findByIds(this.pool, workspaceId, memberIds) : new Map()

    const planByConversation = new Map<
      string,
      { originId: string | undefined; recentIds: string[]; totalReplies: number }
    >()
    const hydrateIds = new Set<string>()
    for (const conversation of conversations) {
      const stream = streamById.get(conversation.streamId)
      const anchorMessageId = stream?.parentAnchorId?.startsWith("msg_") ? stream.parentAnchorId : null
      let originId: string | undefined
      let replyIds: string[]
      if (stream?.type === StreamTypes.THREAD && anchorMessageId) {
        originId = anchorMessageId
        replyIds = conversation.messageIds
      } else {
        originId = conversation.messageIds[0]
        replyIds = conversation.messageIds.slice(1)
      }
      const orderedReplyIds = [...replyIds].sort(
        (a, b) =>
          (messageById.get(a)?.createdAt.getTime() ?? Infinity) - (messageById.get(b)?.createdAt.getTime() ?? Infinity)
      )
      const recentIds = orderedReplyIds.slice(Math.max(0, orderedReplyIds.length - BOARD_TAIL_MAX_ROWS))
      planByConversation.set(conversation.id, { originId, recentIds, totalReplies: replyIds.length })
      if (originId) hydrateIds.add(originId)
      for (const id of recentIds) hydrateIds.add(id)
    }
    const hydratedById = await this.hydrateBoardMessages(
      workspaceId,
      [...hydrateIds].map((id) => messageById.get(id)).filter((m): m is Message => Boolean(m))
    )

    const conversationIdsWithMemos = await MemoRepository.findConversationIdsWithMemos(
      this.pool,
      workspaceId,
      conversations.map((c) => c.id)
    )

    const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
      this.pool,
      workspaceId,
      conversations.map((c) => c.id)
    )

    const mentionedMessageIds = await ActivityRepository.findMentionedMessageIds(this.pool, workspaceId, userId, [
      ...new Set(conversations.flatMap((c) => c.messageIds)),
    ])

    const posts: BoardPost[] = conversations.map((conversation) => {
      const plan = planByConversation.get(conversation.id)!
      const opening = plan.originId ? hydratedById.get(plan.originId) : undefined
      const recentMessages = plan.recentIds
        .map((id) => hydratedById.get(id))
        .filter((m): m is BoardPostMessage => Boolean(m))
      const streamIds = [
        ...new Set([
          conversation.streamId,
          ...(opening ? [opening.streamId] : []),
          ...recentMessages.map((m) => m.streamId),
        ]),
      ]
      const rootStreamId = streamById.get(conversation.streamId)?.rootStreamId ?? conversation.streamId
      return {
        conversation,
        openingMessage: opening ?? null,
        recentMessages,
        totalReplies: plan.totalReplies,
        streamIds,
        hasCapturedMemo: conversationIdsWithMemos.has(conversation.id),
        settlingMessageIds: settlingByConversation.get(conversation.id) ?? [],
        isMine:
          conversation.participantIds.includes(userId) ||
          conversation.messageIds.some((id) => mentionedMessageIds.has(id)),
        rootStreamId,
        rootStreamType: streamById.get(rootStreamId)?.type as BoardScopeStreamType | undefined,
        rootArchived: sealedAnchorIds.has(conversation.streamId),
      }
    })

    return posts
  }

  private async hydrateBoardMessages(workspaceId: string, messages: Message[]): Promise<Map<string, BoardPostMessage>> {
    const byId = new Map<string, BoardPostMessage>()
    const ids = messages.filter((m) => m.deletedAt == null).map((m) => m.id)
    if (ids.length === 0) {
      for (const message of messages) byId.set(message.id, toBoardPostMessage(message, [], []))
      return byId
    }
    const attachmentsByMessage = await AttachmentRepository.findByMessageIds(this.pool, workspaceId, ids)
    const linkPreviewsByMessage = await LinkPreviewRepository.findByMessageIds(this.pool, workspaceId, ids)
    const summariesByMessage = await hydrateAttachmentSummaries(this.pool, workspaceId, attachmentsByMessage)
    const memoEmbedsByMessage = await resolveMemoEmbedSummariesForMessages(
      this.pool,
      workspaceId,
      messages.filter((m) => m.deletedAt == null)
    )
    for (const message of messages) {
      const attachments = summariesByMessage.get(message.id) ?? []
      const linkPreviews = (linkPreviewsByMessage.get(message.id) ?? [])
        .filter((p) => p.status === "completed")
        .map((p, i) => toLinkPreviewSummary(p, i))
      byId.set(message.id, toBoardPostMessage(message, attachments, linkPreviews, memoEmbedsByMessage.get(message.id)))
    }
    return byId
  }

  async getBoardMessages(workspaceId: string, conversationId: string): Promise<BoardPostMessage[]> {
    const conversation = await ConversationRepository.findById(this.pool, workspaceId, conversationId)
    if (!conversation || conversation.messageIds.length === 0) return []
    const messagesMap = await MessageRepository.findByIds(this.pool, workspaceId, conversation.messageIds)
    const ordered = conversation.messageIds.map((id) => messagesMap.get(id)).filter((m): m is Message => Boolean(m))
    const hydratedById = await this.hydrateBoardMessages(workspaceId, ordered)
    return [...hydratedById.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  }

  async listByMessage(workspaceId: string, messageId: string): Promise<ConversationWithStaleness[]> {
    const conversations = await ConversationRepository.findByMessageId(this.pool, workspaceId, messageId)
    return conversations.map(addStalenessFields)
  }

  async getMessages(workspaceId: string, conversationId: string): Promise<Message[]> {
    return withClient(this.pool, async (client) => {
      const conversation = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!conversation || conversation.messageIds.length === 0) return []

      const messagesMap = await MessageRepository.findByIds(client, workspaceId, conversation.messageIds)

      return conversation.messageIds.map((id) => messagesMap.get(id)).filter((m): m is Message => m !== undefined)
    })
  }

  async reassignMessage(params: ReassignMessageParams): Promise<ReassignMessageResult> {
    const { workspaceId, conversationId, messageId, userId } = params

    for (let attempt = 0; attempt < 3; attempt++) {
      let attemptedStreamId: string | null = null
      try {
        return await withTransaction(this.pool, async (client) => {
          const target = await ConversationRepository.findById(client, workspaceId, conversationId)
          if (!target) {
            throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
          }

          const messageSnapshot = await MessageRepository.findById(client, workspaceId, messageId)
          attemptedStreamId = messageSnapshot?.streamId ?? null
          if (!messageSnapshot) {
            throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
          }
          await assertStreamsWritable(client, {
            workspaceId,
            streamIds: [messageSnapshot.streamId, target.streamId],
            principal: { kind: "user", userId },
          })
          const message = await MessageRepository.findByIdForUpdate(client, workspaceId, messageId)
          if (!message) throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
          if (message.streamId !== messageSnapshot.streamId) throw new StaleMessagePlacementError()
          if (message.streamId !== target.streamId) {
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

          const previous = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, messageId)
          if (previous?.id === target.id) {
            return { conversation: addStalenessFields(target), previousConversation: null }
          }

          if (previous) {
            await ConversationRepository.removePrimaryMessage(client, workspaceId, previous.id, messageId)
            await ConversationRepository.resolveIfEmpty(client, workspaceId, previous.id)
          }
          await ConversationRepository.addPrimaryMessage(client, workspaceId, target.id, messageId, message.authorId)
          await ConversationRepository.reactivateIfInactive(client, workspaceId, target.id)

          await ConversationFeedbackRepository.insert(client, {
            id: conversationFeedbackId(),
            workspaceId,
            streamId: message.streamId,
            messageId,
            fromConversationId: previous?.id ?? null,
            toConversationId: target.id,
            userId,
          })

          await MessageConversationStateRepository.settleForConversationTarget(
            client,
            workspaceId,
            messageId,
            target.id,
            "user"
          )

          const touchedIds = previous ? [previous.id, target.id] : [target.id]
          await ConversationRepository.bumpActivityForIds(client, workspaceId, touchedIds)

          const deliveryByStreamId = new Map<string, Awaited<ReturnType<typeof resolveConversationDelivery>>>()
          const deliveryFor = async (streamId: string) => {
            let resolved = deliveryByStreamId.get(streamId)
            if (!resolved) {
              const stream = await StreamRepository.findById(client, workspaceId, streamId)
              resolved = await resolveConversationDelivery(client, stream)
              deliveryByStreamId.set(streamId, resolved)
            }
            return resolved
          }

          const touched = await ConversationRepository.findByIds(client, workspaceId, touchedIds)
          const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
            client,
            workspaceId,
            touchedIds
          )
          for (const conv of touched) {
            const { parentStreamId, streamVisibility } = await deliveryFor(conv.streamId)
            await OutboxRepository.insert(client, "conversation:updated", {
              workspaceId,
              streamId: conv.streamId,
              conversationId: conv.id,
              conversation: addStalenessFields(conv),
              parentStreamId,
              streamVisibility,
              settlingMessageIds: settlingByConversation.get(conv.id) ?? [],
            })
          }

          if (previous) {
            await OutboxRepository.insert(client, "conversation:message_reassigned", {
              workspaceId,
              streamId: message.streamId,
              messageId,
              initiatingUserId: userId,
              fromConversationId: previous.id,
              toConversationId: target.id,
              reason: "user_correction",
            })
          } else {
            await OutboxRepository.insert(client, "conversation:message_assigned", {
              workspaceId,
              streamId: message.streamId,
              parentStreamId: (await deliveryFor(message.streamId)).parentStreamId,
              messageId,
              initiatingUserId: userId,
              conversationId: target.id,
              isPrimary: true,
              reason: "user_correction",
            })
          }

          const findTouched = (id: string): Conversation | undefined => touched.find((c) => c.id === id)
          const updatedTarget = findTouched(target.id)
          if (!updatedTarget) {
            throw new Error(`Conversation ${target.id} disappeared during reassignment`)
          }
          const updatedPrevious = previous ? findTouched(previous.id) : undefined

          return {
            conversation: addStalenessFields(updatedTarget),
            previousConversation: updatedPrevious ? addStalenessFields(updatedPrevious) : null,
          }
        })
      } catch (error) {
        if (attempt === 2) throw error
        if (error instanceof StaleMessagePlacementError) continue
        const current = await MessageRepository.findById(this.pool, workspaceId, messageId)
        if (!current || current.streamId === attemptedStreamId) throw error
      }
    }
    throw new Error("Unreachable")
  }

  async settleMessage(params: SettleMessageParams): Promise<SettleMessageResult> {
    const { workspaceId, conversationId, messageId, userId } = params

    for (let attempt = 0; attempt < 3; attempt++) {
      let attemptedStreamId: string | null = null
      try {
        return await withTransaction(this.pool, async (client) => {
          const conversation = await ConversationRepository.findById(client, workspaceId, conversationId)
          if (!conversation) {
            throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
          }

          const message = await MessageRepository.findById(client, workspaceId, messageId)
          attemptedStreamId = message?.streamId ?? null
          if (!message || !conversation.messageIds.includes(messageId)) {
            throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
          }

          await assertStreamWritable(client, {
            workspaceId,
            streamId: message.streamId,
            principal: { kind: "user", userId },
          })
          const lockedMessage = await MessageRepository.findByIdForUpdate(client, workspaceId, messageId)
          if (!lockedMessage || lockedMessage.streamId !== message.streamId) throw new StaleMessagePlacementError()
          const lockedConversation = await ConversationRepository.findByIdForUpdate(client, workspaceId, conversationId)
          if (!lockedConversation || !lockedConversation.messageIds.includes(messageId)) {
            throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
          }

          const settled = await MessageConversationStateRepository.settle(client, workspaceId, [messageId], "user")
          if (settled.length > 0) {
            await ConversationFeedbackRepository.insert(client, {
              id: conversationFeedbackId(),
              workspaceId,
              streamId: message.streamId,
              messageId,
              fromConversationId: conversation.id,
              toConversationId: conversation.id,
              userId,
            })
            await emitSettledConversationUpdates(client, workspaceId, settled)
          }

          const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
            client,
            workspaceId,
            [conversation.id]
          )

          return {
            conversation: addStalenessFields(lockedConversation),
            previousConversation: null,
            settlingMessageIds: settlingByConversation.get(conversation.id) ?? [],
          }
        })
      } catch (error) {
        if (attempt === 2) throw error
        if (error instanceof StaleMessagePlacementError) continue
        const current = await MessageRepository.findById(this.pool, workspaceId, messageId)
        if (!current || current.streamId === attemptedStreamId) throw error
      }
    }
    throw new Error("Unreachable")
  }

  async regenerateTitle(params: {
    workspaceId: string
    conversationId: string
    actorUserId: string
  }): Promise<{ conversation: ConversationWithStaleness; deferred: false }> {
    const { workspaceId, conversationId } = params
    return withTransaction(this.pool, async (client) => {
      const snapshot = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!snapshot) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      await assertStreamWritable(client, {
        workspaceId,
        streamId: snapshot.streamId,
        principal: { kind: "user", userId: params.actorUserId },
      })
      const locked = await ConversationRepository.findByIdForUpdate(client, workspaceId, conversationId)
      if (!locked) throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      const stream = await StreamRepository.findById(client, locked.workspaceId, locked.streamId)
      if (!stream || stream.type === StreamTypes.SCRATCHPAD || stream.e2eEnabled) {
        throw new HttpError("Conversation title regeneration is not supported for this stream", {
          status: 400,
          code: "CONVERSATION_TYPE_INVALID",
        })
      }
      const source = locked.topicSummarySource ?? (locked.topicSummary ? TitleSources.LEGACY : null)
      if (!locked.topicSummary || (source !== TitleSources.EXPLICIT && source !== TitleSources.LEGACY)) {
        throw new HttpError("Only protected titles can be regenerated", {
          status: 409,
          code: "TITLE_REGENERATION_NOT_ALLOWED",
        })
      }
      const updated = await ConversationRepository.updateTopicSummary(client, {
        workspaceId,
        conversationId,
        topicSummary: locked.topicSummary,
        source: TitleSources.GENERATED,
        sharedRootStreamId: undefined,
        expectedRevision: locked.topicSummaryRevision ?? 0,
        expectedSource: source,
      })
      if (!updated) throw new Error("Regeneration title CAS failed under conversation lock")
      const state = await DynamicNamingStateRepository.ensure(client, {
        workspaceId,
        targetKind: "conversation",
        targetId: conversationId,
      })
      const reset = await DynamicNamingStateRepository.resetForRegeneration(client, {
        workspaceId,
        targetKind: "conversation",
        targetId: conversationId,
        expectedVersion: state.version,
      })
      if (!reset) throw new Error("Regeneration state CAS failed")

      const { parentStreamId, streamVisibility } = await resolveConversationDelivery(client, stream)
      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        [updated.id]
      )
      const projected = addStalenessFields(updated)
      await OutboxRepository.insert(client, "conversation:updated", {
        workspaceId,
        streamId: updated.streamId,
        conversationId: updated.id,
        conversation: projected,
        parentStreamId,
        streamVisibility,
        settlingMessageIds: settlingByConversation.get(updated.id) ?? [],
      })
      await OutboxRepository.insert(client, "dynamic_naming:requested", {
        workspaceId,
        targetKind: "conversation",
        targetId: conversationId,
        deferred: false,
        initiatingUserId: params.actorUserId,
      })
      logger.info({ workspaceId, targetKind: "conversation", source }, "Dynamic title regeneration requested")
      return { conversation: projected, deferred: false }
    })
  }

  async updateConversation(params: {
    workspaceId: string
    conversationId: string
    topicSummary?: string
    status?: ConversationStatus
    actorUserId?: string
  }): Promise<{ conversation: ConversationWithStaleness }> {
    const { workspaceId, conversationId, topicSummary, status, actorUserId } = params
    return withTransaction(this.pool, async (client) => {
      const snapshot = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!snapshot) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      if (!actorUserId) throw new Error("actorUserId is required for conversation mutation")
      await assertStreamWritable(client, {
        workspaceId,
        streamId: snapshot.streamId,
        principal: { kind: "user", userId: actorUserId },
      })
      let updated = await ConversationRepository.update(client, workspaceId, conversationId, {
        status,
        statusLockedByUser: status !== undefined ? true : undefined,
      })
      if (!updated) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      if (topicSummary !== undefined) {
        const ownerStream = await StreamRepository.findById(client, updated.workspaceId, updated.streamId)
        if (ownerStream?.type === StreamTypes.SCRATCHPAD) {
          throw new HttpError("Rename the scratchpad instead", {
            status: 400,
            code: "SCRATCHPAD_TITLE_OWNED_BY_STREAM",
          })
        }
        updated = await ConversationRepository.updateTopicSummary(client, {
          workspaceId,
          conversationId,
          topicSummary,
          source: TitleSources.EXPLICIT,
          sharedRootStreamId: (await findSharedTree(client, workspaceId, updated.streamId))?.rootStreamId ?? null,
          updatedByUserId: actorUserId,
        })
        if (!updated) throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      const stream = await StreamRepository.findById(client, updated.workspaceId, updated.streamId)
      const { parentStreamId, streamVisibility } = await resolveConversationDelivery(client, stream)
      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        [updated.id]
      )
      await OutboxRepository.insert(client, "conversation:updated", {
        workspaceId,
        streamId: updated.streamId,
        conversationId: updated.id,
        conversation: addStalenessFields(updated),
        parentStreamId,
        streamVisibility,
        settlingMessageIds: settlingByConversation.get(updated.id) ?? [],
      })
      return { conversation: addStalenessFields(updated) }
    })
  }

  async splitThreadIntoConversation(params: SplitThreadParams): Promise<SplitThreadResult> {
    const { workspaceId, conversationId, threadStreamId, actorUserId } = params

    return withTransaction(this.pool, async (client) => {
      const snapshot = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!snapshot) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      await assertStreamsWritable(client, {
        workspaceId,
        streamIds: [snapshot.streamId, threadStreamId],
        principal: { kind: "user", userId: actorUserId },
      })
      const source = await ConversationRepository.findByIdForUpdate(client, workspaceId, conversationId)
      if (!source) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }

      const threadStream = await StreamRepository.findById(client, workspaceId, threadStreamId)
      if (!threadStream || threadStream.type !== StreamTypes.THREAD) {
        throw new HttpError("Split target is not a thread", { status: 400, code: "NOT_A_THREAD" })
      }

      const sourceStream = await StreamRepository.findById(client, source.workspaceId, source.streamId)
      const threadRoot = threadStream.rootStreamId ?? threadStream.id
      const sourceRoot = sourceStream?.rootStreamId ?? source.streamId
      if (threadRoot !== sourceRoot) {
        throw new HttpError("Thread is in a different root stream", {
          status: 400,
          code: "CONVERSATION_NOT_IN_ROOT",
        })
      }

      const forkMessageId = threadStream.parentAnchorId?.startsWith("msg_") ? threadStream.parentAnchorId : null
      if (!forkMessageId || !source.messageIds.includes(forkMessageId)) {
        throw new HttpError("Thread's fork message is not in the conversation", {
          status: 400,
          code: "FORK_MESSAGE_NOT_MEMBER",
        })
      }

      const subtreeIds = new Set(await StreamRepository.listSelfAndDescendantIds(client, workspaceId, threadStreamId))
      const memberMessages = await MessageRepository.findByIds(client, workspaceId, source.messageIds)
      const moveIds = source.messageIds.filter((id) => {
        const streamId = memberMessages.get(id)?.streamId
        return streamId != null && subtreeIds.has(streamId)
      })
      if (moveIds.length === 0) {
        throw new HttpError("Thread has no messages in this conversation", {
          status: 400,
          code: "NO_THREAD_MEMBERS",
        })
      }

      await MessageRepository.findByIdsForUpdate(client, workspaceId, moveIds)

      const movedSet = new Set(moveIds)
      const remainingIds = source.messageIds.filter((id) => !movedSet.has(id))
      const movedAuthors = distinctAuthors(moveIds, memberMessages)
      const remainingAuthors = distinctAuthors(remainingIds, memberMessages)

      const newId = generateConversationId()
      await ConversationRepository.insert(client, {
        id: newId,
        streamId: threadStreamId,
        workspaceId,
        confidence: 1,
        status: ConversationStatuses.ACTIVE,
        parentConversationId: await resolveEventAnchoredParentConversationId(
          client,
          threaContextEnrichment,
          threadStream
        ),
      })

      await ConversationRepository.removePrimaryMessages(client, workspaceId, source.id, moveIds, remainingAuthors)
      await ConversationRepository.addPrimaryMessages(client, workspaceId, newId, moveIds, movedAuthors)
      await MessageConversationStateRepository.settleForConversationTargets(client, workspaceId, moveIds, newId, "user")
      await ConversationRepository.bumpActivityForIds(client, workspaceId, [source.id, newId])

      await ConversationFeedbackRepository.insertMany(
        client,
        moveIds.map((messageId) => ({
          id: conversationFeedbackId(),
          workspaceId,
          streamId: memberMessages.get(messageId)!.streamId,
          messageId,
          fromConversationId: source.id,
          toConversationId: newId,
          userId: actorUserId,
        }))
      )

      const newConversation = await ConversationRepository.findById(client, workspaceId, newId)
      const updatedSource = await ConversationRepository.findById(client, workspaceId, source.id)
      if (!newConversation || !updatedSource) {
        throw new Error(`Conversation vanished during split of ${source.id}`)
      }

      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        [newConversation.id, updatedSource.id]
      )
      const threadDelivery = await resolveConversationDelivery(client, threadStream)
      await OutboxRepository.insert(client, "conversation:created", {
        workspaceId,
        streamId: newConversation.streamId,
        conversationId: newConversation.id,
        conversation: addStalenessFields(newConversation),
        parentStreamId: threadDelivery.parentStreamId,
        streamVisibility: threadDelivery.streamVisibility,
        settlingMessageIds: settlingByConversation.get(newConversation.id) ?? [],
      })

      const sourceDelivery = await resolveConversationDelivery(client, sourceStream)
      await OutboxRepository.insert(client, "conversation:updated", {
        workspaceId,
        streamId: updatedSource.streamId,
        conversationId: updatedSource.id,
        conversation: addStalenessFields(updatedSource),
        parentStreamId: sourceDelivery.parentStreamId,
        streamVisibility: sourceDelivery.streamVisibility,
        settlingMessageIds: settlingByConversation.get(updatedSource.id) ?? [],
      })

      for (const messageId of moveIds) {
        await OutboxRepository.insert(client, "conversation:message_reassigned", {
          workspaceId,
          streamId: memberMessages.get(messageId)!.streamId,
          messageId,
          initiatingUserId: actorUserId,
          fromConversationId: source.id,
          toConversationId: newId,
          reason: "user_correction",
        })
      }

      return {
        conversation: addStalenessFields(newConversation),
        sourceConversation: addStalenessFields(updatedSource),
      }
    })
  }

  async reassignMessagesToConversation(params: ReassignMessagesParams): Promise<ReassignMessagesResult> {
    const { workspaceId, streamId, messageIds, target, actorUserId } = params

    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, {
        workspaceId,
        streamId,
        principal: { kind: "user", userId: actorUserId },
      })

      const uniqueIds = [...new Set(messageIds)]

      const preReadPrimaries = await ConversationRepository.findPrimariesByMessageIds(client, workspaceId, uniqueIds)

      const existingDestinationId = target.kind === "existing" ? target.conversationId : null
      const lockOrder = [
        ...new Set([
          ...(existingDestinationId ? [existingDestinationId] : []),
          ...[...preReadPrimaries.values()].map((c) => c.id),
        ]),
      ].sort()
      const lockedConversations = new Map<string, Conversation>()
      for (const id of lockOrder) {
        const row = await ConversationRepository.findByIdForUpdate(client, workspaceId, id)
        if (row) lockedConversations.set(id, row)
      }

      let destination: Conversation | null = null
      if (existingDestinationId) {
        const existing = lockedConversations.get(existingDestinationId)
        if (!existing) {
          throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
        }
        if (existing.streamId !== streamId) {
          throw new HttpError("Conversation is not in this stream", {
            status: 400,
            code: "CONVERSATION_NOT_IN_STREAM",
          })
        }
        destination = existing
      }

      const sourceRows = new Map<string, Conversation>()
      for (const [id, row] of lockedConversations) {
        if (id !== destination?.id) sourceRows.set(id, row)
      }

      const lockedMessages = await MessageRepository.findByIdsForUpdate(client, workspaceId, uniqueIds)
      if (lockedMessages.length !== uniqueIds.length) {
        throw new HttpError("Some selected messages were not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
      }
      const messageById = new Map(lockedMessages.map((m) => [m.id, m]))
      for (const message of lockedMessages) {
        if (message.streamId !== streamId) {
          throw new HttpError("All selected messages must belong to the same stream", {
            status: 400,
            code: "MESSAGE_NOT_IN_STREAM",
          })
        }
      }
      const orderedIds = lockedMessages.map((m) => m.id)

      const primaries = await ConversationRepository.findPrimariesByMessageIds(client, workspaceId, orderedIds)
      const existingDestId = destination?.id ?? null
      const moveIds = orderedIds.filter((id) => {
        const currentId = primaries.get(id)?.id
        if (existingDestId !== null && currentId === existingDestId) return false
        return currentId == null || sourceRows.has(currentId)
      })
      if (moveIds.length === 0) {
        if (destination) {
          const fresh = await ConversationRepository.findById(client, workspaceId, destination.id)
          if (!fresh) throw new Error(`Conversation ${destination.id} disappeared during reassignment`)
          return { conversation: addStalenessFields(fresh), sourceConversations: [] }
        }
        throw new HttpError("The selected messages are no longer available to move", {
          status: 409,
          code: "NO_MESSAGES_TO_MOVE",
        })
      }

      if (!destination) {
        destination = await ConversationRepository.insert(client, {
          id: generateConversationId(),
          streamId,
          workspaceId,
          confidence: 1,
          status: ConversationStatuses.ACTIVE,
          parentConversationId: await resolveEventAnchoredParentConversationId(
            client,
            threaContextEnrichment,
            await StreamRepository.findById(client, workspaceId, streamId)
          ),
        })
      }
      const dest = destination

      const movedBySource = new Map<string, string[]>()
      for (const id of moveIds) {
        const sourceId = primaries.get(id)?.id
        if (!sourceId) continue
        const list = movedBySource.get(sourceId)
        if (list) list.push(id)
        else movedBySource.set(sourceId, [id])
      }

      const authorLookupIds = new Set<string>(moveIds)
      for (const row of sourceRows.values()) for (const id of row.messageIds) authorLookupIds.add(id)
      for (const id of destination.messageIds) authorLookupIds.add(id)
      const memberMessages = await MessageRepository.findByIds(client, workspaceId, [...authorLookupIds])

      for (const [sourceId, movedFromSource] of movedBySource) {
        const source = sourceRows.get(sourceId)
        if (!source) continue
        const movedSet = new Set(movedFromSource)
        const remainingIds = source.messageIds.filter((id) => !movedSet.has(id))
        await ConversationRepository.removePrimaryMessages(
          client,
          workspaceId,
          sourceId,
          movedFromSource,
          distinctAuthors(remainingIds, memberMessages)
        )
        await ConversationRepository.resolveIfEmpty(client, workspaceId, sourceId)
      }

      await ConversationFeedbackRepository.insertMany(
        client,
        moveIds.map((id) => ({
          id: conversationFeedbackId(),
          workspaceId,
          streamId: messageById.get(id)!.streamId,
          messageId: id,
          fromConversationId: primaries.get(id)?.id ?? null,
          toConversationId: dest.id,
          userId: actorUserId,
        }))
      )

      await ConversationRepository.addPrimaryMessages(
        client,
        workspaceId,
        destination.id,
        moveIds,
        distinctAuthors([...destination.messageIds, ...moveIds], memberMessages)
      )
      await ConversationRepository.reactivateIfInactive(client, workspaceId, destination.id)
      await MessageConversationStateRepository.settleForConversationTargets(
        client,
        workspaceId,
        moveIds,
        destination.id,
        "user"
      )

      const touchedIds = [destination.id, ...sourceRows.keys()]
      await ConversationRepository.bumpActivityForIds(client, workspaceId, touchedIds)

      const finalById = new Map(
        (await ConversationRepository.findByIds(client, workspaceId, touchedIds)).map((c) => [c.id, c])
      )
      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        touchedIds
      )
      const finalDestination = finalById.get(destination.id)
      if (!finalDestination) {
        throw new Error(`Conversation ${destination.id} disappeared during reassignment`)
      }

      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      const { parentStreamId, streamVisibility } = await resolveConversationDelivery(client, stream)

      if (target.kind === "new") {
        await OutboxRepository.insert(client, "conversation:created", {
          workspaceId,
          streamId: finalDestination.streamId,
          conversationId: finalDestination.id,
          conversation: addStalenessFields(finalDestination),
          parentStreamId,
          streamVisibility,
          settlingMessageIds: settlingByConversation.get(finalDestination.id) ?? [],
        })
      }

      for (const id of touchedIds) {
        if (id === destination.id && target.kind === "new") continue
        const conv = finalById.get(id)
        if (!conv) continue
        await OutboxRepository.insert(client, "conversation:updated", {
          workspaceId,
          streamId: conv.streamId,
          conversationId: conv.id,
          conversation: addStalenessFields(conv),
          parentStreamId,
          streamVisibility,
          settlingMessageIds: settlingByConversation.get(conv.id) ?? [],
        })
      }

      for (const id of moveIds) {
        const fromConversationId = primaries.get(id)?.id ?? null
        if (fromConversationId) {
          await OutboxRepository.insert(client, "conversation:message_reassigned", {
            workspaceId,
            streamId: messageById.get(id)!.streamId,
            messageId: id,
            initiatingUserId: actorUserId,
            fromConversationId,
            toConversationId: destination.id,
            reason: "user_correction",
          })
        } else {
          await OutboxRepository.insert(client, "conversation:message_assigned", {
            workspaceId,
            streamId: messageById.get(id)!.streamId,
            parentStreamId,
            messageId: id,
            initiatingUserId: actorUserId,
            conversationId: destination.id,
            isPrimary: true,
            reason: "user_correction",
          })
        }
      }

      const sourceConversations = [...sourceRows.keys()]
        .map((id) => finalById.get(id))
        .filter((c): c is Conversation => c !== undefined)
        .map(addStalenessFields)

      return { conversation: addStalenessFields(finalDestination), sourceConversations }
    })
  }

  async applySplit(params: ApplySplitParams): Promise<ApplySplitResult> {
    const { workspaceId, streamId, conversationId, groups, actorUserId } = params

    return withTransaction(this.pool, async (client) => {
      await assertStreamWritable(client, {
        workspaceId,
        streamId,
        principal: { kind: "user", userId: actorUserId },
      })
      const source = await ConversationRepository.findByIdForUpdate(client, workspaceId, conversationId)
      if (!source) {
        throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
      }
      if (source.streamId !== streamId) {
        throw new HttpError("Conversation is not in this stream", {
          status: 400,
          code: "CONVERSATION_NOT_IN_STREAM",
        })
      }
      const ownerStream = await StreamRepository.findById(client, source.workspaceId, source.streamId)
      if (ownerStream?.type === StreamTypes.SCRATCHPAD) {
        throw new HttpError("Scratchpad conversations cannot be split", {
          status: 400,
          code: "SCRATCHPAD_CONVERSATION_TITLE_OWNED_BY_STREAM",
        })
      }

      const allIds = [...new Set(groups.flatMap((g) => g.messageIds))]
      const lockedMessages = await MessageRepository.findByIdsForUpdate(client, workspaceId, allIds)
      if (lockedMessages.length !== allIds.length) {
        throw new HttpError("Some selected messages were not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
      }
      const messageById = new Map(lockedMessages.map((m) => [m.id, m]))
      for (const message of lockedMessages) {
        if (message.streamId !== streamId) {
          throw new HttpError("All selected messages must belong to the same stream", {
            status: 400,
            code: "MESSAGE_NOT_IN_STREAM",
          })
        }
      }

      const primaries = await ConversationRepository.findPrimariesByMessageIds(client, workspaceId, allIds)
      const inSource = new Set(allIds.filter((id) => primaries.get(id)?.id === source.id))

      const [keepGroup, ...restGroups] = groups
      const moveGroups = restGroups
        .map((g) => ({ ...g, messageIds: g.messageIds.filter((id) => inSource.has(id)) }))
        .filter((g) => g.messageIds.length > 0)

      if (moveGroups.length === 0) {
        throw new HttpError("The selected messages are no longer available to split", {
          status: 409,
          code: "NO_MESSAGES_TO_MOVE",
        })
      }

      const movingIds = moveGroups.flatMap((g) => g.messageIds)
      const movingSet = new Set(movingIds)
      const remainingSourceIds = source.messageIds.filter((id) => !movingSet.has(id))

      const authorLookupIds = new Set<string>([...source.messageIds, ...movingIds])
      const memberMessages = await MessageRepository.findByIds(client, workspaceId, [...authorLookupIds])

      const analyzedIds = new Set(groups.flatMap((g) => g.messageIds))
      const sourceFullyAnalyzed = source.messageIds.every(
        (id) => analyzedIds.has(id) || memberMessages.get(id)?.deletedAt != null
      )

      await ConversationRepository.removePrimaryMessages(
        client,
        workspaceId,
        source.id,
        movingIds,
        distinctAuthors(remainingSourceIds, memberMessages)
      )
      const sharedRootStreamId = (await findSharedTree(client, workspaceId, streamId))?.rootStreamId ?? null
      if (sourceFullyAnalyzed) {
        await ConversationRepository.update(client, workspaceId, source.id, {
          summary: keepGroup.summary,
          sharedRootStreamId,
        })
        await ConversationRepository.updateTopicSummary(client, {
          workspaceId,
          conversationId: source.id,
          topicSummary: keepGroup.title,
          source: TitleSources.EXPLICIT,
          sharedRootStreamId,
          updatedByUserId: actorUserId,
        })
      }
      await ConversationRepository.resolveIfEmpty(client, workspaceId, source.id)

      const movedTo = new Map<string, string>()
      const mintedIds: string[] = []
      const mintedParentConversationId = await resolveEventAnchoredParentConversationId(
        client,
        threaContextEnrichment,
        ownerStream
      )
      for (const g of moveGroups) {
        const minted = await ConversationRepository.insert(client, {
          id: generateConversationId(),
          streamId,
          workspaceId,
          parentConversationId: mintedParentConversationId,
          topicSummary: g.title,
          topicSummarySource: TitleSources.EXPLICIT,
          topicSummaryUpdatedByUserId: actorUserId,
          summary: g.summary,
          sharedRootStreamId,
          confidence: 1,
          status: ConversationStatuses.ACTIVE,
        })
        await ConversationRepository.addPrimaryMessages(
          client,
          workspaceId,
          minted.id,
          g.messageIds,
          distinctAuthors(g.messageIds, memberMessages)
        )
        await MessageConversationStateRepository.settleForConversationTargets(
          client,
          workspaceId,
          g.messageIds,
          minted.id,
          "user"
        )
        mintedIds.push(minted.id)
        for (const id of g.messageIds) movedTo.set(id, minted.id)
      }

      await ConversationFeedbackRepository.insertMany(
        client,
        movingIds.map((id) => ({
          id: conversationFeedbackId(),
          workspaceId,
          streamId: messageById.get(id)!.streamId,
          messageId: id,
          fromConversationId: source.id,
          toConversationId: movedTo.get(id)!,
          userId: actorUserId,
        }))
      )

      const touchedIds = [source.id, ...mintedIds]
      await ConversationRepository.bumpActivityForIds(client, workspaceId, touchedIds)

      const finalById = new Map(
        (await ConversationRepository.findByIds(client, workspaceId, touchedIds)).map((c) => [c.id, c])
      )
      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        touchedIds
      )
      const finalSource = finalById.get(source.id)
      if (!finalSource) {
        throw new Error(`Conversation ${source.id} disappeared during split`)
      }

      const stream = await StreamRepository.findById(client, workspaceId, streamId)
      const { parentStreamId, streamVisibility } = await resolveConversationDelivery(client, stream)

      for (const mintedId of mintedIds) {
        const minted = finalById.get(mintedId)
        if (!minted) continue
        await OutboxRepository.insert(client, "conversation:created", {
          workspaceId,
          streamId: minted.streamId,
          conversationId: minted.id,
          conversation: addStalenessFields(minted),
          parentStreamId,
          streamVisibility,
          settlingMessageIds: settlingByConversation.get(minted.id) ?? [],
        })
      }

      await OutboxRepository.insert(client, "conversation:updated", {
        workspaceId,
        streamId: finalSource.streamId,
        conversationId: finalSource.id,
        conversation: addStalenessFields(finalSource),
        parentStreamId,
        streamVisibility,
        settlingMessageIds: settlingByConversation.get(finalSource.id) ?? [],
      })

      for (const id of movingIds) {
        await OutboxRepository.insert(client, "conversation:message_reassigned", {
          workspaceId,
          streamId: messageById.get(id)!.streamId,
          messageId: id,
          initiatingUserId: actorUserId,
          fromConversationId: source.id,
          toConversationId: movedTo.get(id)!,
          reason: "user_correction",
        })
      }

      const newConversations = mintedIds
        .map((id) => finalById.get(id))
        .filter((c): c is Conversation => c !== undefined)
        .map(addStalenessFields)

      logger.info(
        { conversationId: source.id, movedGroups: moveGroups.length, movedMessages: movingIds.length },
        "Conversation split applied"
      )
      return { conversation: addStalenessFields(finalSource), newConversations }
    })
  }

  async markRead(params: {
    workspaceId: string
    conversationId: string
    throughMessageId: string
    userId: string
  }): Promise<{ streams: ReadStateSnapshot[] }> {
    return withTransaction(this.pool, async (client) => {
      const groups = await this.resolveConversationReadTargets(
        client,
        params.workspaceId,
        params.conversationId,
        params.throughMessageId,
        "read"
      )
      const streams: ReadStateSnapshot[] = []
      for (const [streamId, messageIds] of groups) {
        streams.push(
          await applySparseRead(client, {
            workspaceId: params.workspaceId,
            streamId,
            memberId: params.userId,
            messageIds,
          })
        )
      }
      await ActivityRepository.markMessagesAsRead(
        client,
        params.workspaceId,
        params.userId,
        groups.flatMap(([, messageIds]) => messageIds)
      )
      return { streams }
    })
  }

  async markUnread(params: {
    workspaceId: string
    conversationId: string
    fromMessageId: string
    userId: string
  }): Promise<{ streams: ReadStateSnapshot[] }> {
    return withTransaction(this.pool, async (client) => {
      const groups = await this.resolveConversationReadTargets(
        client,
        params.workspaceId,
        params.conversationId,
        params.fromMessageId,
        "unread"
      )
      const streams: ReadStateSnapshot[] = []
      for (const [streamId, messageIds] of groups) {
        streams.push(
          await applySparseUnread(client, {
            workspaceId: params.workspaceId,
            streamId,
            memberId: params.userId,
            messageIds,
          })
        )
      }
      return { streams }
    })
  }

  private async resolveConversationReadTargets(
    client: Querier,
    workspaceId: string,
    conversationId: string,
    targetMessageId: string,
    direction: "read" | "unread"
  ): Promise<Array<[string, string[]]>> {
    const conversation = await ConversationRepository.findById(client, workspaceId, conversationId)
    if (!conversation) {
      throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
    }

    const memberSet = new Set<string>([...conversation.messageIds, ...conversation.secondaryMessageIds])
    const stream = await StreamRepository.findById(client, conversation.workspaceId, conversation.streamId)
    if (stream?.type === StreamTypes.THREAD && stream.parentAnchorId?.startsWith("msg_")) {
      memberSet.add(stream.parentAnchorId)
    }

    if (!memberSet.has(targetMessageId)) {
      throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
    }

    const messagesMap = await MessageRepository.findByIds(client, workspaceId, [...memberSet])

    const target = messagesMap.get(targetMessageId)
    if (!target) {
      throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
    }
    const cutoff = target.createdAt.getTime()

    const groups = new Map<string, string[]>()
    for (const id of memberSet) {
      const message = messagesMap.get(id)
      if (!message) continue
      const at = message.createdAt.getTime()
      const include = direction === "read" ? at <= cutoff : at >= cutoff
      if (!include) continue
      const list = groups.get(message.streamId)
      if (list) list.push(id)
      else groups.set(message.streamId, [id])
    }

    const conversationRoot = stream?.rootStreamId ?? conversation.streamId
    const memberStreams = await StreamRepository.findByIds(client, workspaceId, [...groups.keys()])
    const memberStreamById = new Map(memberStreams.map((s) => [s.id, s]))
    for (const memberStreamId of groups.keys()) {
      const memberStream = memberStreamById.get(memberStreamId)
      if (!memberStream || (memberStream.rootStreamId ?? memberStream.id) !== conversationRoot) {
        throw new HttpError("Message not found", { status: 404, code: "MESSAGE_NOT_FOUND" })
      }
    }

    return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
  }
}

function toBoardPostMessage(
  message: Message,
  attachments: AttachmentSummary[],
  linkPreviews: LinkPreviewSummary[],
  memoEmbeds?: MemoEmbedSummary[]
): BoardPostMessage {
  const deleted = message.deletedAt != null
  return {
    id: message.id,
    streamId: message.streamId,
    authorId: message.authorId,
    authorType: message.authorType,
    contentMarkdown: deleted ? "" : message.contentMarkdown,
    reactions: deleted ? {} : message.reactions,
    attachments: deleted ? [] : attachments,
    linkPreviews: deleted ? [] : linkPreviews,
    ...(!deleted && memoEmbeds && memoEmbeds.length > 0 && { memoEmbeds }),
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    deletedAt: message.deletedAt,
  }
}
