import type { Pool, PoolClient } from "pg"
import { sql, withTransaction, withClient, QueueRepository } from "@threahq/backend-common"
import { ConversationRepository, distinctAuthors, type Conversation } from "./repository"
import { PendingPlacementRepository, type PlacementTurn } from "./pending-placement-repository"
import {
  RecordMessageRepository as MessageRepository,
  RecordStreamRepository,
  type RecordMessage as Message,
  type RecordStream as Stream,
} from "@threahq/record"
import { MemoryOutboxRepository as OutboxRepository } from "../outbox"
import type { AttachmentWithExtractionContext, MemoryHost, SharedTree } from "../host"
import type {
  AttachmentExtractContext,
  BoundaryExtractor,
  ExtractionContext,
  ConversationSummary,
  CompletenessUpdate,
  MessageAssignment,
  Reassignment,
  ReplyTarget,
  SplitProposal,
} from "./boundary-extraction/types"
import { HttpError } from "@threahq/backend-common"
import { collectQuoteReplyMessageIds } from "@threahq/prosemirror"
import { addStalenessFields } from "./staleness"
import { MessageConversationStateRepository } from "./settling-repository"
import { SETTLING_CONFIDENCE_THRESHOLD } from "./boundary-extraction/config"
import { cutText, SAME_MOMENT_MS } from "./boundary-extraction/shared"
import { resolveConversationDelivery } from "./conversation-delivery"
import { resolveEventAnchoredParentConversationId } from "./parent-conversation"
import { viewConversationsAsPartner } from "./partner-view"
import {
  isClusteredAuthorType,
  isClusteredStreamType,
  isMessageAnchoredThread,
  isMessageAnchorId,
} from "./extraction-eligibility"
import { assignThreadReply, assignWithoutExtraction, lockThreadPlacement } from "./deterministic-assignment"
import { isPlacementFrozenByHuman, moveThreadsWithAnchors } from "./thread-follows-anchor"
import { conversationId } from "@threahq/backend-common"
import { ConversationStatuses, TitleSources } from "@threahq/types"
import { logger } from "@threahq/backend-common"

const MESSAGES_BEFORE = 5
const MESSAGES_AFTER = 2
const THREAD_CONTEXT_WINDOW = { minReplies: 5, maxReplies: 30, maxChars: 4000 }

interface ConversationDecision {
  assignments: MessageAssignment[]
  newTopic?: string
  newSummary?: string
  confidence: number
  reassignments: Reassignment[]
  completenessUpdates?: CompletenessUpdate[]
  validUpdateTargets: Set<string>
}

export class BoundaryExtractionService {
  constructor(
    private pool: Pool,
    private extractor: BoundaryExtractor,
    private host: Pick<MemoryHost, "partner" | "context">
  ) {}

  async leaveLine(workspaceId: string, turn: PlacementTurn): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const next = await PendingPlacementRepository.leave(client, workspaceId, turn)
      if (next) await QueueRepository.wake(client, next)
    })
  }

  async proposeSplit(conversationId: string, workspaceId: string): Promise<SplitProposal & { conversationId: string }> {
    const { conversation, stream, messages } = await withClient(this.pool, async (client) => {
      const conversation = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!conversation) {
        return { conversation: null, stream: null, messages: [] as Message[] }
      }
      const stream = await RecordStreamRepository.findById(client, workspaceId, conversation.streamId)
      const messagesMap = await MessageRepository.findByIds(client, workspaceId, conversation.messageIds)
      const messages = conversation.messageIds
        .map((id) => messagesMap.get(id))
        .filter((m): m is Message => m !== undefined)
      const sharedTree = await this.host.partner.findSharedTree(client, workspaceId, conversation.streamId)
      const [readable] = await viewConversationsAsPartner(client, workspaceId, sharedTree, [conversation])
      return {
        conversation: readable!,
        stream,
        messages: await this.host.partner.viewMessages(client, workspaceId, sharedTree, messages),
      }
    })

    if (!conversation || !stream) {
      throw new HttpError("Conversation not found", { status: 404, code: "CONVERSATION_NOT_FOUND" })
    }

    const proposal = await this.extractor.splitConversation({
      conversationId: conversation.id,
      topicSummary: conversation.topicSummary,
      summary: conversation.summary,
      messages,
      streamType: stream.type,
      workspaceId,
    })

    logger.info(
      { conversationId: conversation.id, groupCount: proposal.groups.length, messageCount: messages.length },
      "Conversation split proposed"
    )
    return { conversationId: conversation.id, ...proposal }
  }

  async processMessage(messageId: string, streamId: string, workspaceId: string): Promise<Conversation | null> {
    let passStartedAt!: Date

    const fetchedData = await withClient(this.pool, async (client) => {
      passStartedAt = await MessageConversationStateRepository.now(client)
      const message = await MessageRepository.findById(client, workspaceId, messageId)
      if (!message) {
        return { message: null, stream: null, extractionContextBase: null }
      }

      const stream = await RecordStreamRepository.findById(client, workspaceId, streamId)
      if (!stream) {
        return { message: null, stream: null, extractionContextBase: null }
      }

      if (message.conversationIntent !== null) {
        const declaredPrimary = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, message.id)
        return {
          message,
          stream,
          extractionContextBase: null,
          declaredSkip: true,
          declaredPrimary,
          validUpdateTargets: new Set<string>(),
        }
      }

      if (isMessageAnchoredThread(stream)) {
        return {
          message,
          stream,
          extractionContextBase: null,
          threadReply: true,
          validUpdateTargets: new Set<string>(),
        }
      }

      if (!isClusteredAuthorType(message.authorType)) {
        return {
          message,
          stream,
          extractionContextBase: null,
          agentReply: true,
          validUpdateTargets: new Set<string>(),
        }
      }

      if (!isClusteredStreamType(stream.type)) {
        const existingConversations = await ConversationRepository.findByStream(client, workspaceId, stream.id)
        return {
          message,
          stream,
          extractionContextBase: null,
          scratchpadConversations: existingConversations,
          validUpdateTargets: new Set<string>(),
        }
      }

      const sharedTree = await this.host.partner.findSharedTree(client, workspaceId, stream.id)
      const [newMessage] = await this.host.partner.viewMessages(client, workspaceId, sharedTree, [message])
      if (!newMessage) {
        return {
          message,
          stream,
          extractionContextBase: null,
          unreadByPartner: true,
          validUpdateTargets: new Set<string>(),
        }
      }

      const surroundingMessages = await MessageRepository.findSurrounding(
        client,
        workspaceId,
        message.id,
        stream.id,
        MESSAGES_BEFORE,
        MESSAGES_AFTER
      )

      const surroundingCardEventIds: string[] =
        surroundingMessages.length > 0
          ? await this.host.context.extraThreadAnchorIds(client, stream.workspaceId, stream.id, {
              afterSequence: surroundingMessages[0]!.sequence - 1n,
              beforeSequence: surroundingMessages[surroundingMessages.length - 1]!.sequence + 1n,
            })
          : []

      const candidateAnchorIds = [...surroundingMessages.map((m) => m.id), ...surroundingCardEventIds]
      const anchorsWithReplies = await RecordStreamRepository.findAnchorsWithReplies(
        client,
        stream.workspaceId,
        stream.id,
        candidateAnchorIds
      )
      const threadRootIds = candidateAnchorIds.filter((id) => anchorsWithReplies.has(id))
      const sentBy = new Date(message.createdAt.getTime() + SAME_MOMENT_MS)
      const threadMessagesByParent = await MessageRepository.findThreadMessages(client, workspaceId, threadRootIds, {
        ...THREAD_CONTEXT_WINDOW,
        sentBy,
      })
      const allThreadMessages = Array.from(threadMessagesByParent.values()).flat()
      const structurallyPlacedIds = new Set(
        [...threadMessagesByParent]
          .filter(([anchorId]) => isMessageAnchorId(anchorId))
          .flatMap(([, replies]) => replies.map((m) => m.id))
      )

      const windowMessages = await this.host.partner.viewMessages(client, workspaceId, sharedTree, [
        ...surroundingMessages,
        ...allThreadMessages,
      ])
      const shownMessages = windowMessages.filter((m) => m.createdAt <= sentBy)
      const shownMessageIds = shownMessages.map((m) => m.id)

      const relevantConversations = await viewConversationsAsPartner(
        client,
        workspaceId,
        sharedTree,
        await ConversationRepository.findByMessageIds(client, workspaceId, shownMessageIds)
      )

      const { replyTargets, quotedConversations } = await this.resolveReplyTargets(
        client,
        workspaceId,
        stream.id,
        newMessage,
        sharedTree
      )
      const candidateConversations = mergeConversationsById(relevantConversations, quotedConversations)

      const activeConversations = this.buildConversationSummaries(
        candidateConversations,
        shownMessages,
        new Set(shownMessageIds)
      )

      const newMessageAttachmentIds = await this.host.context.messageAttachmentIds(client, workspaceId, message.id)

      const extractionContextBase: Omit<ExtractionContext, "attachmentsByMessageId"> = {
        newMessage,
        recentMessages: shownMessages,
        activeConversations,
        streamType: stream.type,
        replyTargets: replyTargets.length > 0 ? replyTargets : undefined,
        workspaceId: stream.workspaceId,
      }

      const validUpdateTargets = new Set<string>(candidateConversations.map((c) => c.id))

      return {
        message,
        stream,
        extractionContextBase,
        newMessageAttachmentIds,
        attachmentTargetIds: [message.id, ...shownMessageIds],
        validUpdateTargets,
        validReassignmentMessageIds: new Set(shownMessageIds.filter((id) => !structurallyPlacedIds.has(id))),
        sharedRootStreamId: sharedTree?.rootStreamId ?? null,
      }
    })

    if (!fetchedData.message || !fetchedData.stream) {
      logger.warn({ messageId, streamId }, "Message or stream not found for boundary extraction")
      return null
    }

    if (fetchedData.declaredSkip) {
      logger.debug({ messageId, streamId }, "Skipping boundary extraction for a message with a declared conversation")
      return fetchedData.declaredPrimary ?? null
    }

    if (fetchedData.unreadByPartner) {
      logger.debug(
        { messageId, streamId },
        "Skipping boundary extraction for a message its shared channel's partner cannot read"
      )
      return null
    }

    if (fetchedData.agentReply) {
      return this.assignAgentReply(fetchedData.message, fetchedData.stream, workspaceId)
    }

    if (fetchedData.threadReply) {
      const { message, stream } = fetchedData
      return this.assignOnce(
        message,
        workspaceId,
        (client) => lockThreadPlacement(client, workspaceId, stream),
        (client) => assignThreadReply(client, { workspaceId, message, thread: stream, context: this.host.context })
      )
    }

    const {
      message,
      stream,
      extractionContextBase,
      newMessageAttachmentIds,
      attachmentTargetIds,
      scratchpadConversations,
      validUpdateTargets,
      validReassignmentMessageIds,
      sharedRootStreamId,
    } = fetchedData

    let extractionContext: ExtractionContext | null = null
    if (extractionContextBase && attachmentTargetIds) {
      const { attachments: attachmentsByMessage, linkPreviews: linkPreviewsByMessageId } =
        await this.host.context.loadMessageContext(this.pool, {
          workspaceId,
          messageIds: attachmentTargetIds,
          awaitMessage: message,
          awaitAttachmentIds: newMessageAttachmentIds ?? [],
          shared: !!sharedRootStreamId,
        })
      const attachmentsByMessageId = buildAttachmentContextMap(attachmentsByMessage, message.id)

      extractionContext = { ...extractionContextBase, attachmentsByMessageId, linkPreviewsByMessageId }
    }

    let decision: ConversationDecision

    if (!isClusteredStreamType(stream.type)) {
      const existingConversation =
        scratchpadConversations?.find((c) => c.status === ConversationStatuses.ACTIVE) ?? scratchpadConversations?.[0]
      decision = existingConversation
        ? {
            assignments: [{ conversationId: existingConversation.id, isPrimary: true }],
            confidence: 1.0,
            reassignments: [],
            validUpdateTargets: new Set([existingConversation.id]),
          }
        : {
            assignments: [{ conversationId: null, isPrimary: true }],
            confidence: 1.0,
            reassignments: [],
            validUpdateTargets: new Set(),
          }
    } else {
      if (!extractionContext) {
        logger.error({ messageId, streamId }, "Missing extraction context for channel/thread")
        return null
      }

      const result = await this.extractor.extract(extractionContext)

      const primaryCount = result.assignments.filter((a) => a.isPrimary).length
      if (result.assignments.length === 0 || primaryCount !== 1) {
        throw new Error(
          `Extractor produced invalid assignments (count=${result.assignments.length}, primary=${primaryCount}) for message ${messageId}`
        )
      }

      decision = {
        assignments: result.assignments,
        newTopic: result.newConversationTopic,
        newSummary: result.newConversationSummary,
        confidence: result.confidence,
        reassignments: result.reassignments ?? [],
        completenessUpdates: result.completenessUpdates,
        validUpdateTargets,
      }
    }

    return withTransaction(this.pool, async (client) => {
      if (
        !isClusteredStreamType(stream.type) &&
        decision.assignments.length === 1 &&
        decision.assignments[0].conversationId === null
      ) {
        await client.query(
          sql`SELECT id FROM streams WHERE id = ${stream.id} AND workspace_id = ${workspaceId} FOR UPDATE`
        )

        const existingConversations = await ConversationRepository.findByStream(client, workspaceId, stream.id)
        const activeConversation = existingConversations.find((c) => c.status === ConversationStatuses.ACTIVE)

        if (activeConversation) {
          decision.assignments = [{ conversationId: activeConversation.id, isPrimary: true }]
          decision.newTopic = undefined
          decision.validUpdateTargets.add(activeConversation.id)
        }
      }

      const reassignmentMessageIds = validReassignmentMessageIds ?? new Set<string>()
      const candidateReassignments = decision.reassignments.filter((r) => reassignmentMessageIds.has(r.messageId))
      const skippedOutOfWindow = decision.reassignments.length - candidateReassignments.length
      if (skippedOutOfWindow > 0) {
        logger.warn(
          { skipped: skippedOutOfWindow, streamId },
          "Dropped reassignments targeting messages outside the extraction window or placed by their thread"
        )
      }

      const lockMessageIds = [messageId, ...candidateReassignments.map((r) => r.messageId)]
      const lockedMessages = await client.query<{ id: string }>(sql`
        SELECT id FROM messages
        WHERE workspace_id = ${workspaceId} AND id = ANY(${lockMessageIds}::text[])
        ORDER BY id
        FOR UPDATE
      `)
      if (!lockedMessages.rows.some((row) => row.id === messageId)) {
        logger.info({ messageId, streamId }, "Message deleted during boundary extraction; nothing written")
        return null
      }

      let newConversation: Conversation | null = null
      const resolvedAssignments: { conversationId: string; isPrimary: boolean }[] = []
      for (const a of decision.assignments) {
        if (a.conversationId === null) {
          if (!newConversation) {
            newConversation = await ConversationRepository.insert(client, {
              id: conversationId(),
              streamId,
              workspaceId,
              parentConversationId: await resolveEventAnchoredParentConversationId(client, this.host.context, stream),
              topicSummary: decision.newTopic,
              topicSummarySource: decision.newTopic === undefined ? undefined : TitleSources.GENERATED,
              summary: decision.newSummary,
              sharedRootStreamId,
              confidence: decision.confidence,
              status: ConversationStatuses.ACTIVE,
              lastActivityAt: message.createdAt,
            })
            decision.validUpdateTargets.add(newConversation.id)
          }
          resolvedAssignments.push({ conversationId: newConversation.id, isPrimary: a.isPrimary })
        } else {
          resolvedAssignments.push({ conversationId: a.conversationId, isPrimary: a.isPrimary })
        }
      }

      const touchedConversationIds = new Set<string>()
      const reassignmentEvents: {
        messageId: string
        streamId: string
        fromConversationId: string
        toConversationId: string
        reason: string
      }[] = []

      const existingPrimariesByMessageId = await ConversationRepository.findPrimariesByMessageIds(
        client,
        workspaceId,
        candidateReassignments.map((r) => r.messageId)
      )
      const stateByMessageId = await MessageConversationStateRepository.findByMessageIds(
        client,
        workspaceId,
        candidateReassignments.map((r) => r.messageId)
      )

      const messagesById = new Map<string, Message>([[message.id, message]])
      const anchorPlacements = new Map<string, string>()

      for (const r of candidateReassignments) {
        let toConvId: string
        if (r.toConversationId === null) {
          if (!newConversation) {
            logger.warn(
              { messageId: r.messageId },
              "Reassignment targets a new conversation but none was created - skipping"
            )
            continue
          }
          toConvId = newConversation.id
        } else if (decision.validUpdateTargets.has(r.toConversationId)) {
          toConvId = r.toConversationId
        } else {
          logger.warn(
            { conversationId: r.toConversationId, messageId: r.messageId },
            "Reassignment target not in valid update set - skipping"
          )
          continue
        }

        const existingPrimary = existingPrimariesByMessageId.get(r.messageId)
        if (!existingPrimary) {
          logger.warn({ messageId: r.messageId }, "Reassignment target message has no existing primary - skipping")
          continue
        }
        if (existingPrimary.id === toConvId) {
          continue
        }

        const fromConvId = existingPrimary.id

        let reassignedMessage = messagesById.get(r.messageId)
        if (!reassignedMessage) {
          const m = await MessageRepository.findById(client, workspaceId, r.messageId)
          if (m) {
            reassignedMessage = m
            messagesById.set(r.messageId, m)
          }
        }

        if (reassignedMessage?.conversationIntent != null) {
          logger.warn({ messageId: r.messageId }, "Skipping reassignment of a message with a declared conversation")
          continue
        }

        if (isPlacementFrozenByHuman(stateByMessageId.get(r.messageId) ?? null)) {
          logger.debug({ messageId: r.messageId }, "Skipping reassignment of a human-settled message")
          continue
        }

        await ConversationRepository.removePrimaryMessage(client, workspaceId, fromConvId, r.messageId)
        await ConversationRepository.addPrimaryMessage(
          client,
          workspaceId,
          toConvId,
          r.messageId,
          reassignedMessage?.authorId ?? null
        )

        await MessageConversationStateRepository.moveConversation(client, workspaceId, [r.messageId], toConvId)

        touchedConversationIds.add(fromConvId)
        touchedConversationIds.add(toConvId)
        reassignmentEvents.push({
          messageId: r.messageId,
          streamId: reassignedMessage?.streamId ?? existingPrimary.streamId,
          fromConversationId: fromConvId,
          toConversationId: toConvId,
          reason: r.reason,
        })
        anchorPlacements.set(r.messageId, toConvId)
      }

      const priorPrimary = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, messageId)
      const triggerPlacementFrozen = isPlacementFrozenByHuman(
        await MessageConversationStateRepository.findByMessageId(client, workspaceId, messageId)
      )

      if (triggerPlacementFrozen && priorPrimary) {
        for (const a of resolvedAssignments) {
          if (a.isPrimary) a.conversationId = priorPrimary.id
        }
      }

      const reopenedConversationIds = new Set<string>()
      for (const a of resolvedAssignments) {
        if (a.isPrimary) {
          if (priorPrimary && priorPrimary.id !== a.conversationId) {
            const lockedPrior =
              (await ConversationRepository.findByIdForUpdate(client, workspaceId, priorPrimary.id)) ?? priorPrimary
            const remainingIds = lockedPrior.messageIds.filter((id) => id !== messageId)
            const remainingMessages = await MessageRepository.findByIds(client, workspaceId, remainingIds)
            await ConversationRepository.removePrimaryMessages(
              client,
              workspaceId,
              priorPrimary.id,
              [messageId],
              distinctAuthors(remainingIds, remainingMessages)
            )
            await ConversationRepository.resolveIfEmpty(client, workspaceId, priorPrimary.id)
            await MessageConversationStateRepository.moveConversation(
              client,
              workspaceId,
              [messageId],
              a.conversationId
            )
            touchedConversationIds.add(priorPrimary.id)
            reassignmentEvents.push({
              messageId,
              streamId: message.streamId,
              fromConversationId: priorPrimary.id,
              toConversationId: a.conversationId,
              reason: "extraction",
            })
          }
          await ConversationRepository.addPrimaryMessage(
            client,
            workspaceId,
            a.conversationId,
            messageId,
            message.authorId
          )
          const reopened = await ConversationRepository.reactivateIfInactive(client, workspaceId, a.conversationId)
          if (reopened) reopenedConversationIds.add(a.conversationId)
        } else {
          await ConversationRepository.addSecondaryMessage(client, workspaceId, a.conversationId, messageId)
        }
        touchedConversationIds.add(a.conversationId)
      }

      const primaryConversationId = resolvedAssignments.find((a) => a.isPrimary)?.conversationId ?? null
      if (primaryConversationId) anchorPlacements.set(messageId, primaryConversationId)
      for (const move of await moveThreadsWithAnchors(client, workspaceId, anchorPlacements)) {
        touchedConversationIds.add(move.fromConversationId)
        touchedConversationIds.add(move.toConversationId)
        reassignmentEvents.push({ ...move, reason: "thread_follows_anchor" })
      }

      const contextWindowIds = validReassignmentMessageIds ?? new Set<string>()
      const newMessageSettling = primaryConversationId !== null && decision.confidence < SETTLING_CONFIDENCE_THRESHOLD
      if (newMessageSettling) {
        await MessageConversationStateRepository.insertSettling(client, {
          messageId,
          workspaceId,
          streamId,
          conversationId: primaryConversationId,
        })
      } else if (primaryConversationId) {
        await MessageConversationStateRepository.settleForConversationTarget(
          client,
          workspaceId,
          messageId,
          primaryConversationId,
          "llm-window"
        )
      }

      const windowSettled = await MessageConversationStateRepository.settleStreamOutsideWindow(
        client,
        workspaceId,
        streamId,
        [messageId, ...contextWindowIds],
        "llm-window",
        passStartedAt
      )
      for (const row of windowSettled) touchedConversationIds.add(row.conversationId)

      if (decision.completenessUpdates) {
        for (const update of decision.completenessUpdates) {
          if (!decision.validUpdateTargets.has(update.conversationId)) {
            logger.warn(
              { conversationId: update.conversationId, streamId },
              "LLM attempted to update conversation not in active set - skipping"
            )
            continue
          }

          const status = reopenedConversationIds.has(update.conversationId)
            ? ConversationStatuses.ACTIVE
            : update.status

          await ConversationRepository.applyExtractionUpdate(client, workspaceId, update.conversationId, {
            completenessScore: update.score,
            status,
            summary: update.summary,
            sharedRootStreamId: sharedRootStreamId ?? null,
          })
          touchedConversationIds.add(update.conversationId)
        }
      }

      await ConversationRepository.advanceActivityToPlacedMessages(client, workspaceId, [
        ...resolvedAssignments.map((a) => ({ conversationId: a.conversationId, messageId })),
        ...reassignmentEvents.map((ev) => ({ conversationId: ev.toConversationId, messageId: ev.messageId })),
      ])

      const { parentStreamId } = await resolveConversationDelivery(client, stream)

      const deliveryByStreamId = new Map<string, Awaited<ReturnType<typeof resolveConversationDelivery>>>()
      const deliveryFor = async (conversationStreamId: string) => {
        const cached = deliveryByStreamId.get(conversationStreamId)
        if (cached) return cached
        const conversationStream =
          conversationStreamId === stream.id
            ? stream
            : await RecordStreamRepository.findById(client, workspaceId, conversationStreamId)
        const resolved = await resolveConversationDelivery(client, conversationStream)
        deliveryByStreamId.set(conversationStreamId, resolved)
        return resolved
      }

      const eventConversationIds = Array.from(touchedConversationIds)
      const eventConversations = await ConversationRepository.findByIds(client, workspaceId, eventConversationIds)
      const settlingByConversation = await MessageConversationStateRepository.listSettlingByConversationIds(
        client,
        workspaceId,
        eventConversationIds
      )
      for (const conv of eventConversations) {
        const isNewThisCall = newConversation?.id === conv.id
        const eventType = isNewThisCall ? "conversation:created" : "conversation:updated"
        const { parentStreamId: convParentStreamId, streamVisibility } = await deliveryFor(conv.streamId)
        await OutboxRepository.insert(client, eventType, {
          workspaceId,
          streamId: conv.streamId,
          conversationId: conv.id,
          conversation: addStalenessFields(conv),
          parentStreamId: convParentStreamId,
          streamVisibility,
          settlingMessageIds: settlingByConversation.get(conv.id) ?? [],
        })
      }

      for (const a of resolvedAssignments) {
        await OutboxRepository.insert(client, "conversation:message_assigned", {
          workspaceId,
          streamId,
          parentStreamId,
          messageId,
          conversationId: a.conversationId,
          isPrimary: a.isPrimary,
          reason: a.isPrimary ? "initial" : "secondary",
          settling: a.isPrimary && newMessageSettling,
        })
      }

      for (const ev of reassignmentEvents) {
        await OutboxRepository.insert(client, "conversation:message_reassigned", {
          workspaceId,
          streamId: ev.streamId,
          messageId: ev.messageId,
          fromConversationId: ev.fromConversationId,
          toConversationId: ev.toConversationId,
          reason: ev.reason,
        })
      }

      logger.info(
        {
          messageId,
          primaryConversationId: primaryConversationId,
          assignmentCount: resolvedAssignments.length,
          reassignmentCount: reassignmentEvents.length,
          confidence: decision.confidence,
        },
        "Boundary extraction complete"
      )

      if (!primaryConversationId) return null
      return eventConversations.find((c) => c.id === primaryConversationId) ?? null
    })
  }

  private assignAgentReply(message: Message, stream: Stream, workspaceId: string): Promise<Conversation | null> {
    const lockStream = async (client: PoolClient) =>
      (
        await client.query(
          sql`SELECT id FROM streams WHERE id = ${stream.id} AND workspace_id = ${workspaceId} FOR UPDATE`
        )
      ).rows.length > 0
    return this.assignOnce(message, workspaceId, lockStream, (client) =>
      assignWithoutExtraction(client, {
        workspaceId,
        message,
        stream,
        context: this.host.context,
        reason: "agent_reply",
        findExisting: async () =>
          (await ConversationRepository.findActiveByStream(client, workspaceId, stream.id))[0] ??
          (!isClusteredStreamType(stream.type)
            ? (await ConversationRepository.findByStream(client, workspaceId, stream.id, { limit: 1 }))[0]
            : undefined),
      })
    )
  }

  private async assignOnce(
    message: Message,
    workspaceId: string,
    lockPlacement: (client: PoolClient) => Promise<boolean>,
    assign: (client: PoolClient) => Promise<Conversation>
  ): Promise<Conversation | null> {
    return withTransaction(this.pool, async (client) => {
      const placeable = await lockPlacement(client)
      const locked = await client.query(
        sql`SELECT id FROM messages WHERE id = ${message.id} AND workspace_id = ${workspaceId} FOR UPDATE`
      )
      if (!placeable || locked.rows.length === 0) {
        logger.info({ messageId: message.id, streamId: message.streamId }, "Placement target deleted; nothing written")
        return null
      }
      const existingPrimary = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, message.id)
      if (existingPrimary) return existingPrimary

      const conversation = await assign(client)
      logger.info(
        { messageId: message.id, streamId: message.streamId, conversationId: conversation.id },
        "Message assigned to conversation without extraction"
      )
      return conversation
    })
  }

  private buildConversationSummaries(
    conversations: Conversation[],
    contextMessages: Message[],
    contextMessageIds: Set<string>
  ): ConversationSummary[] {
    const messageMap = new Map(contextMessages.map((m) => [m.id, m]))

    return conversations.map((c) => {
      const lastMessageId = c.messageIds[c.messageIds.length - 1]
      const lastMessage = lastMessageId ? messageMap.get(lastMessageId) : undefined
      const contextIds = c.messageIds.filter((id) => contextMessageIds.has(id))

      return {
        id: c.id,
        topicSummary: c.topicSummary,
        summary: c.summary,
        messageCount: c.messageIds.length,
        lastMessagePreview: lastMessage ? cutText(lastMessage.contentMarkdown, 100) : "",
        participantIds: c.participantIds,
        completenessScore: c.completenessScore,
        status: c.status,
        lastActivityAt: c.lastActivityAt,
        contextMessageIds: contextIds,
      }
    })
  }

  private async resolveReplyTargets(
    client: PoolClient,
    workspaceId: string,
    streamId: string,
    message: Message,
    sharedTree: SharedTree | null
  ): Promise<{ replyTargets: ReplyTarget[]; quotedConversations: Conversation[] }> {
    const quotedMessageIds = collectQuoteReplyMessageIds(message.contentJson)
    if (quotedMessageIds.length === 0) return { replyTargets: [], quotedConversations: [] }

    const found = await MessageRepository.findByIdsInStreams(client, workspaceId, quotedMessageIds, [streamId])
    const quotedMessages = new Map(
      (await this.host.partner.viewMessages(client, workspaceId, sharedTree, [...found.values()])).map((m) => [m.id, m])
    )
    if (quotedMessages.size === 0) return { replyTargets: [], quotedConversations: [] }

    const primaries = await ConversationRepository.findPrimariesByMessageIds(client, workspaceId, [
      ...quotedMessages.keys(),
    ])
    const readable = new Map(
      (await viewConversationsAsPartner(client, workspaceId, sharedTree, [...primaries.values()])).map((c) => [c.id, c])
    )

    const replyTargets: ReplyTarget[] = []
    const quotedConversations: Conversation[] = []
    for (const quotedMessageId of quotedMessageIds) {
      const quotedMessage = quotedMessages.get(quotedMessageId)
      if (!quotedMessage) continue
      const primary = primaries.get(quotedMessageId)
      const conv = primary && readable.get(primary.id)
      if (!conv) continue
      replyTargets.push({
        quotedMessageId,
        conversationId: conv.id,
        topicSummary: conv.topicSummary,
        snippet: cutText(quotedMessage.contentMarkdown, 100),
      })
      quotedConversations.push(conv)
    }
    return { replyTargets, quotedConversations }
  }
}

function mergeConversationsById(primary: Conversation[], extra: Conversation[]): Conversation[] {
  if (extra.length === 0) return primary
  const byId = new Map<string, Conversation>(primary.map((c) => [c.id, c]))
  for (const c of extra) {
    if (!byId.has(c.id)) byId.set(c.id, c)
  }
  return [...byId.values()]
}

function buildAttachmentContextMap(
  attachmentsByMessage: Map<string, AttachmentWithExtractionContext[]>,
  newMessageId: string
): Map<string, AttachmentExtractContext[]> {
  const result = new Map<string, AttachmentExtractContext[]>()
  for (const [msgId, attachments] of attachmentsByMessage) {
    const contexts: AttachmentExtractContext[] = []
    for (const a of attachments) {
      const isNewMessage = msgId === newMessageId
      const summary = a.extraction?.summary ?? null
      const fullText = isNewMessage ? (a.extraction?.fullText ?? null) : null
      if (!summary && !fullText) continue
      contexts.push({
        filename: a.filename,
        mimeType: a.mimeType,
        contentType: a.extraction?.contentType ?? null,
        summary,
        fullText,
      })
    }
    if (contexts.length > 0) result.set(msgId, contexts)
  }
  return result
}

export type { PoolClient }
