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
import { emitAssignmentEvents } from "./assignment-events"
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
// Newest replies of each nearby thread, by size so terse and long-form
// writers both leave usable context; the conversation summary carries the rest.
const THREAD_CONTEXT_WINDOW = { minReplies: 5, maxReplies: 30, maxChars: 4000 }

interface ConversationDecision {
  assignments: MessageAssignment[]
  newTopic?: string
  newSummary?: string
  confidence: number
  reassignments: Reassignment[]
  completenessUpdates?: CompletenessUpdate[]
  /** IDs of conversations that are valid targets for completeness updates / reassignment (security). */
  validUpdateTargets: Set<string>
}

export class BoundaryExtractionService {
  constructor(
    private pool: Pool,
    private extractor: BoundaryExtractor,
    private host: Pick<MemoryHost, "partner" | "context">
  ) {}

  /**
   * Takes a placed message out of its root stream's line and wakes the message now first in it. One transaction: a
   * wake that fails takes the departure back with it, so the retry still has a row to leave by.
   */
  async leaveLine(workspaceId: string, turn: PlacementTurn): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const next = await PendingPlacementRepository.leave(client, workspaceId, turn)
      if (next) await QueueRepository.wake(client, next)
    })
  }

  /**
   * On-demand, read-only: ask the clustering model how an existing conversation
   * should be split into smaller topics. Loads the conversation's messages,
   * runs {@link BoundaryExtractor.splitConversation}, and returns the proposal —
   * NO writes. The caller renders it for confirmation, then applies the confirmed
   * groups via {@link ConversationService.applySplit}. A single returned group
   * means the model judged the conversation focused (no split suggested).
   */
  async proposeSplit(conversationId: string, workspaceId: string): Promise<SplitProposal & { conversationId: string }> {
    const { conversation, stream, messages } = await withClient(this.pool, async (client) => {
      const conversation = await ConversationRepository.findById(client, workspaceId, conversationId)
      if (!conversation) {
        return { conversation: null, stream: null, messages: [] as Message[] }
      }
      const stream = await RecordStreamRepository.findById(client, workspaceId, conversation.streamId)
      const messagesMap = await MessageRepository.findByIds(client, workspaceId, conversation.messageIds)
      // Preserve the conversation's stored (chronological) order.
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

  /**
   * Three-phase pattern (INV-41) so the AI call holds no DB connection:
   *   Phase 1: fetch all context (withClient)
   *   Phase 2: AI extraction (no connection held)
   *   Phase 3: persist assignments + reassignments + completeness updates in one
   *            transaction; emit outbox events.
   *
   * Scratchpads take no AI call: the message joins the active conversation if one
   * exists, otherwise creates a new one. Neither does a reply in a
   * message-anchored thread, user or agent: it joins its anchor's conversation.
   */
  async processMessage(messageId: string, streamId: string, workspaceId: string): Promise<Conversation | null> {
    // Bounds this pass's out-of-window settle to rows that already existed when
    // it looked (INV-20): a concurrent pass's fresh settling row must survive.
    // Assigned inside Phase 1's withClient so it rides the already-held
    // connection instead of a separate pool checkout.
    let passStartedAt!: Date

    // Phase 1: fetch context; collect new-message attachment IDs so their
    // processing can be awaited after the connection is released (INV-41), then
    // fetch extractions on the pool — mirrors streams/naming-service.ts.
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

      // A message that DECLARED its conversation is human-assigned: the async
      // pass never re-clusters or moves it (INV-20) — short-circuit with the
      // conversation it already owns.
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

      // Agent replies (persona/bot) belong to a conversation too — invoking or
      // DMing an agent is conversing with it. They're assigned deterministically
      // (the stream's active conversation, created if none), NOT LLM-clustered:
      // a reply continues the conversation it's posted within. Handled after the
      // connection is released so the assignment runs in its own transaction.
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

      // While the channel is shared, extraction reads it as the partner does, so
      // the conversations it shapes can cross with it.
      const sharedTree = await this.host.partner.findSharedTree(client, workspaceId, stream.id)
      const [newMessage] = await this.host.partner.viewMessages(client, workspaceId, sharedTree, [message])
      // Deleted, or moved out of the shared tree, since this job was queued.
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

      // Threadable card events (delegation:created, call_started) interleaved with
      // the surrounding messages are also valid thread anchors — their replies must
      // reach parent-stream extraction just like message-anchored ones. Bound the
      // card query to the surrounding messages' sequence range (messages share the
      // stream_events sequence space — a message's sequence is its message_created
      // event's).
      const surroundingCardEventIds: string[] =
        surroundingMessages.length > 0
          ? await this.host.context.extraThreadAnchorIds(client, stream.workspaceId, stream.id, {
              afterSequence: surroundingMessages[0]!.sequence - 1n,
              beforeSequence: surroundingMessages[surroundingMessages.length - 1]!.sequence + 1n,
            })
          : []

      // Which candidate anchors actually anchor a thread with live replies is read
      // from the thread stream rows (streams.reply_count, the maintained source of
      // truth), not the message's own shadow count (plan §Projections).
      const candidateAnchorIds = [...surroundingMessages.map((m) => m.id), ...surroundingCardEventIds]
      const anchorsWithReplies = await RecordStreamRepository.findAnchorsWithReplies(
        client,
        stream.workspaceId,
        stream.id,
        candidateAnchorIds
      )
      const threadRootIds = candidateAnchorIds.filter((id) => anchorsWithReplies.has(id))
      // The model reads the stream as it stood when the message was sent: in a
      // backfill everything after it is already stored.
      const sentBy = new Date(message.createdAt.getTime() + SAME_MOMENT_MS)
      const threadMessagesByParent = await MessageRepository.findThreadMessages(client, workspaceId, threadRootIds, {
        ...THREAD_CONTEXT_WINDOW,
        sentBy,
      })
      const allThreadMessages = Array.from(threadMessagesByParent.values()).flat()
      // Read as context, never moved on their own: they follow their anchor.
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

      // Resolve explicit quote-replies to a strong continuity signal (INV-54:
      // structural attrs, not markdown heuristics). A quote-reply is a
      // deliberate user action, so the conversation that owns the quoted message
      // must be a candidate even when it scrolled out of the surrounding-message
      // window — otherwise the model can't assign to it. Scoped to this stream:
      // conversations are per-stream, so a quote into another stream has no valid
      // target here and is dropped.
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

      // Await only new-message attachments: they're the payload most likely to
      // change classification. Context attachments were processed by their own
      // earlier boundary-extract runs.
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

    // Phase 1.5 (channels/threads only): await attachment processing with no DB
    // connection held (INV-41), then fetch extractions on the pool (INV-30).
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

    // Phase 2: determine conversation (AI call only for channels/threads).
    let decision: ConversationDecision

    if (!isClusteredStreamType(stream.type)) {
      // Scratchpad/aside = one conversation, by decision.
      // The staleness sweep may have faded it to stalled/resolved, so fall back
      // to the most-recently-active conversation and let the assignment
      // reactivation flip it — never mint a second same-named conversation.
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

      // INV-11 fail-loudly invariant: validateResult guarantees ≥1 assignment with
      // exactly one primary. If that contract is broken upstream we want a hard
      // error here, not a silent transaction that orphans the new message.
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

    // Phase 3: persist everything in one transaction.
    return withTransaction(this.pool, async (client) => {
      // For scratchpads: race-safe re-check that the active conversation still
      // exists / doesn't exist (another process may have created it).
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

      // INV-20 race safety: lock the message rows we're about to (re)assign so
      // two concurrent boundary extractions can't both write the same message
      // into two different conversations. Taken before anything is written: a
      // message deleted while the model ran gets nothing written back. By id, and
      // their threads after them, the order a purge locks them in.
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
        // The stream where the reassigned message actually lives. May differ from
        // the new message's `streamId` when a context-window message originated in
        // another stream — the outbox event must route to that stream's room, not
        // the new message's stream.
        streamId: string
        fromConversationId: string
        toConversationId: string
        reason: string
      }[] = []

      // Apply reassignments first so the LLM-flagged messages have already moved
      // out of their old conversation before we write the new message — that
      // way `message_ids` is never transiently doubled when the same message
      // appears in two conversations.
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

        // A message with a declared conversation is human-assigned: the async
        // pass never moves it out of the conversation it was placed in (INV-20).
        if (reassignedMessage?.conversationIntent != null) {
          logger.warn({ messageId: r.messageId }, "Skipping reassignment of a message with a declared conversation")
          continue
        }

        // Engagement can freeze a send-time structural guess no model ever
        // evaluated — accepted by design: the freeze binds the machine only, a
        // human re-file remains available, and the pass itself always runs.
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

        // A still-settling row must follow its message, never keep pointing at
        // the conversation the message just left.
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

      // The triggering message may already hold a PROVISIONAL primary from its
      // send transaction (structural guess, marked settling). If the pass lands
      // it elsewhere, it must LEAVE that conversation — otherwise it would sit
      // in two `message_ids` arrays and the guess would be permanent.
      const priorPrimary = await ConversationRepository.findPrimaryByMessageId(client, workspaceId, messageId)
      const triggerPlacementFrozen = isPlacementFrozenByHuman(
        await MessageConversationStateRepository.findByMessageId(client, workspaceId, messageId)
      )

      // Engagement can freeze a send-time structural guess no model ever
      // evaluated — accepted by design. The pass still ran and its other outputs
      // (clustering, context reassignments, completeness, window settling) stand;
      // only THIS message's placement is held against the machine, and a human
      // re-file remains available.
      if (triggerPlacementFrozen && priorPrimary) {
        for (const a of resolvedAssignments) {
          if (a.isPrimary) a.conversationId = priorPrimary.id
        }
      }

      const reopenedConversationIds = new Set<string>()
      for (const a of resolvedAssignments) {
        if (a.isPrimary) {
          if (priorPrimary && priorPrimary.id !== a.conversationId) {
            // Recomputed from who REMAINS in the LOCKED row (INV-20): a
            // concurrent send's attach must not be dropped by a wholesale SET
            // of participant_ids from a stale snapshot. One conversation row is
            // locked at a time here and on the send path, so no lock cycle.
            const lockedPrior =
              (await ConversationRepository.findByIdForUpdate(client, workspaceId, priorPrimary.id)) ?? priorPrimary
            // Participants are recomputed from who REMAINS: the send-time
            // attach added this author to the guess, and an overturn must not
            // leave them listed in a conversation they never spoke in.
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
            // The still-settling row follows the message to its new home.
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
          // A stalled/resolved conversation gaining a message is live again
          // (sweep fades must not stick to conversations that resume).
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

      // Settling (chunk 3): a DERIVED assignment the model wasn't confident about
      // is provisional until a human engages or the window moves past it. The
      // paths that never reach here — declared sends and agent replies — are
      // never settling by construction.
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
        // A confident ruling on a message whose send-time attach was provisional
        // settles that row where the pass put it. No-op when nothing is settling.
        await MessageConversationStateRepository.settleForConversationTarget(
          client,
          workspaceId,
          messageId,
          primaryConversationId,
          "llm-window"
        )
      }

      // Anything of this stream the pass could no longer see will never be
      // revisited by extraction — its placement is final.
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

          // A conversation reopened this pass (a message just landed in it) must
          // not be pinned closed by a same-pass status echoing its pre-reopen
          // "resolved" — the model demonstrably echoes the stored status when it
          // continues a just-resolved conversation, which would freeze the
          // conversation closed while the discussion runs on. Keep score/summary, force active;
          // if the discussion really is over, the next pass or the staleness
          // sweep closes it again.
          const status = reopenedConversationIds.has(update.conversationId)
            ? ConversationStatuses.ACTIVE
            : update.status

          // Refine completeness freely, but never override a status the user set
          // (Mark resolved / Reopen) — user intent wins over the LLM (guarded in SQL).
          await ConversationRepository.applyExtractionUpdate(client, workspaceId, update.conversationId, {
            completenessScore: update.score,
            status,
            summary: update.summary,
            sharedRootStreamId: sharedRootStreamId ?? null,
          })
          touchedConversationIds.add(update.conversationId)
        }
      }

      // Activity is the time of a conversation's newest placed message, so only
      // conversations that gained one advance. A completeness update, or a
      // message leaving, is not activity: sort position and staleness stay put.
      await ConversationRepository.advanceActivityToPlacedMessages(client, workspaceId, [
        ...resolvedAssignments.map((a) => ({ conversationId: a.conversationId, messageId })),
        ...reassignmentEvents.map((ev) => ({ conversationId: ev.toConversationId, messageId: ev.messageId })),
      ])

      // Parent channel (thread discoverability) + access-root visibility (INV-62)
      // for the new message's stream — used by its per-message events below.
      const { parentStreamId } = await resolveConversationDelivery(client, stream)

      // A touched conversation can live in a DIFFERENT stream than the triggering
      // one (a reassigned context-window message from another channel), so each
      // aggregate event must route by its OWN access root — using the triggering
      // stream's visibility would broadcast a private conversation to the whole
      // workspace (INV-62). Resolve per stream, memoized for the common case.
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

      // Emit per-assignment events for the new message (so the frontend knows
      // which conv(s) the new message belongs to). `parentStreamId` mirrors the
      // conversation:* events above so parent-channel subscribers receive the
      // membership update for thread messages too.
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

      // Emit per-reassignment events. The reassigned message may live in a
      // different stream than the new message that triggered this extraction
      // (e.g. a context-window message from another channel), so the event is
      // routed to that stream — `ev.streamId` — not the outer `streamId`.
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

  /**
   * Assign a non-user (agent) reply to a conversation deterministically — no LLM.
   * An agent reply continues the conversation it's posted within, so it joins the
   * stream's most-recently-active conversation, minting one if the stream has
   * none yet.
   */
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
        // Scratchpads keep one conversation for the stream's lifetime, so a
        // sweep-faded conversation is reused (and reactivated) rather than
        // shadowed by a fresh mint; elsewhere a fully-faded stream means a new
        // session and a new conversation is correct.
        findExisting: async () =>
          (await ConversationRepository.findActiveByStream(client, workspaceId, stream.id))[0] ??
          (!isClusteredStreamType(stream.type)
            ? (await ConversationRepository.findByStream(client, workspaceId, stream.id, { limit: 1 }))[0]
            : undefined),
      })
    )
  }

  /**
   * Runs a deterministic assignment unless the message already has a primary
   * (re-delivery, or the send placed it). `lockPlacement` takes the locks that
   * serialize placements in the message's stream, each before the message's own
   * row, the order a purge takes them in, and reports whether its row still
   * exists; the message lock keeps a concurrent re-delivery from double-assigning
   * (INV-20). A row deleted since it was read gets nothing written.
   */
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

/** Append `extra` conversations not already present in `primary`, deduped by id. */
function mergeConversationsById(primary: Conversation[], extra: Conversation[]): Conversation[] {
  if (extra.length === 0) return primary
  const byId = new Map<string, Conversation>(primary.map((c) => [c.id, c]))
  for (const c of extra) {
    if (!byId.has(c.id)) byId.set(c.id, c)
  }
  return [...byId.values()]
}

/**
 * Build the per-message attachment-context map used by the LLM prompt. Only
 * the new message keeps its full extracted text; context messages drop
 * `fullText` (the prompt renderer falls back to `summary`, keeping the prompt
 * bounded). Attachments with neither a summary nor fullText are dropped so the
 * prompt does not get cluttered with empty entries.
 */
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
      // Drop attachments with no extracted text at all (e.g. still pending or
      // a type that produces no extraction) — there is nothing useful to add.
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
