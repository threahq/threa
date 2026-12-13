import { useCallback } from "react"
import { usePendingMessages } from "@/contexts"
import { useUser } from "@/auth"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import {
  getActiveDb,
  sequenceToNum,
  type AccountWriteContext,
  type CachedStream,
  type PendingStreamCreation,
} from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import { serializeToMarkdown } from "@threahq/prosemirror"
import {
  StreamTypes,
  Visibilities,
  type ConversationDirective,
  type JSONContent,
  type StreamEvent,
} from "@threahq/types"
import { createDraftPanelId } from "@/contexts/panel-context"
import { getLatestPersistedSequence, optimisticReplyCountUpdate } from "@/sync/stream-sync"
import { nextOptimisticSequence } from "@/lib/optimistic-sequence"
import { sealOutgoingMessage, type SealOutgoingMessageResult } from "@/lib/crypto/seal-send"
import { reviveStaleActorWraps } from "@/lib/crypto/stream-key-cache"
import { generateClientId } from "./use-stream-or-draft"
import { draftAgentCreation } from "./use-draft-scratchpads"
import { publishOptimisticRailEvent, revokeOptimisticRailEvent } from "./use-board-card-messages"
import type { AttachmentSummary } from "./create-optimistic-bootstrap"

export interface QueueDraftMessageInput {
  contentJson: JSONContent
  attachmentIds?: string[]
  attachments?: AttachmentSummary[]
  enqueue?: true
  confirmedPrivacyWarning?: boolean
}

export interface QueueDraftMessageParams {
  workspaceId: string
  streamId: string
  streamCreation?: PendingStreamCreation
  conversation?: ConversationDirective
  draftId?: string
  e2e?: { rootStreamId: string; hasActors: boolean }
}

export function useQueueDraftMessage(workspaceId: string) {
  const user = useUser()
  const idbUsers = useWorkspaceUsers(workspaceId)
  const currentUserId = idbUsers.find((u) => u.workosUserId === user?.id)?.id ?? null
  const { markPending, notifyQueue } = usePendingMessages()

  const queueDraftMessage = useCallback(
    async (input: QueueDraftMessageInput, params: QueueDraftMessageParams): Promise<{ clientId: string }> => {
      if (!currentUserId) {
        throw new Error("Cannot send message: user identity not resolved yet")
      }

      const account: AccountWriteContext = { generation: getAccountGeneration(), database: getActiveDb() }
      const clientId = generateClientId()
      const now = new Date().toISOString()
      const contentMarkdown = serializeToMarkdown(input.contentJson)

      const optimisticEvent: StreamEvent = {
        id: clientId,
        streamId: params.streamId,
        sequence: "0",
        eventType: "message_created",
        payload: {
          messageId: clientId,
          contentMarkdown,
          contentJson: input.contentJson,
          ...conversationTag(params.conversation),
          ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
        },
        actorId: currentUserId,
        actorType: "user",
        createdAt: now,
      }

      let e2eFields: SealOutgoingMessageResult["e2eFields"] | undefined
      if (params.e2e) {
        const sealed = await sealOutgoingMessage({
          workspaceId: params.workspaceId,
          senderId: currentUserId,
          streamId: params.e2e.rootStreamId,
          messageId: clientId,
          contentMarkdown,
          attachmentIds: input.attachmentIds,
        })
        if (getAccountGeneration() !== account.generation) {
          throw new Error("Cannot send message: the account that composed it is no longer active")
        }
        e2eFields = sealed.e2eFields
        if (params.e2e.hasActors) {
          void reviveStaleActorWraps({
            workspaceId: params.workspaceId,
            streamId: params.e2e.rootStreamId,
            userId: currentUserId,
            ownerKeyId: sealed.owner.keyId,
            ownerPrivateKey: sealed.owner.privateKey,
          }).catch((err) => console.error("Failed to revive stale actor key wraps on encrypted thread send", err))
        }
        if (sealed.attachmentRefs && sealed.attachmentRefs.length > 0) {
          ;(optimisticEvent.payload as Record<string, unknown>).attachmentRefs = sealed.attachmentRefs
        }
      }

      markPending(clientId)

      const publishedSequence = Date.now().toString()
      publishOptimisticRailEvent({
        ...optimisticEvent,
        workspaceId: params.workspaceId,
        sequence: publishedSequence,
        _sequenceNum: sequenceToNum(publishedSequence),
        _clientId: clientId,
        _status: "pending",
        _cachedAt: Date.now(),
      })

      try {
        const { database } = account
        await database.transaction("rw", [database.pendingMessages, database.events], async () => {
          const [anchorSequence, allocatedSequence] = await Promise.all([
            getLatestPersistedSequence(params.workspaceId, params.streamId, database),
            nextOptimisticSequence(params.workspaceId, params.streamId, undefined, database),
          ])
          if (getAccountGeneration() !== account.generation) {
            throw new Error("Cannot send message: the account that composed it is no longer active")
          }
          await database.pendingMessages.add({
            clientId,
            workspaceId: params.workspaceId,
            streamId: params.streamId,
            content: contentMarkdown,
            contentFormat: "markdown",
            contentJson: input.contentJson,
            attachmentIds: input.attachmentIds,
            enqueue: input.enqueue,
            confirmedPrivacyWarning: input.confirmedPrivacyWarning,
            createdAt: Date.now(),
            retryCount: 0,
            streamCreation: params.streamCreation,
            conversation: params.conversation,
            draftId: params.draftId,
            ...(e2eFields
              ? { ciphertext: e2eFields.ciphertext, envelope: e2eFields.envelope, e2eVersion: e2eFields.e2eVersion }
              : {}),
          })

          await database.events.add({
            ...optimisticEvent,
            workspaceId: params.workspaceId,
            sequence: allocatedSequence,
            _sequenceNum: sequenceToNum(allocatedSequence),
            ...(anchorSequence != null && { _anchorSequenceNum: sequenceToNum(anchorSequence) }),
            _clientId: clientId,
            _status: "pending",
            _cachedAt: Date.now(),
          })
        })
      } catch (err) {
        revokeOptimisticRailEvent(clientId)
        throw err
      }

      if (params.streamCreation?.type === StreamTypes.SCRATCHPAD) {
        const draftScratchpad = params.draftId ? await account.database.draftScratchpads.get(params.draftId) : undefined
        const agent = draftScratchpad ? draftAgentCreation(draftScratchpad) : params.streamCreation
        const optimisticStream: CachedStream = {
          id: params.streamId,
          workspaceId: params.workspaceId,
          type: StreamTypes.SCRATCHPAD,
          displayName: draftScratchpad?.displayName ?? params.streamCreation.displayName ?? null,
          slug: null,
          description: null,
          visibility: Visibilities.PRIVATE,
          parentStreamId: null,
          parentMessageId: null,
          rootStreamId: null,
          companionMode: agent.companionMode ?? "on",
          companionPersonaId: null,
          agentBotId: agent.agentBotId ?? null,
          createdBy: currentUserId,
          createdAt: draftScratchpad ? new Date(draftScratchpad.createdAt).toISOString() : now,
          updatedAt: now,
          archivedAt: null,
          lastMessagePreview: {
            authorId: currentUserId,
            authorType: "user",
            content: contentMarkdown,
            createdAt: now,
          },
          _cachedAt: Date.now(),
        }
        if (getAccountGeneration() !== account.generation) return { clientId }
        await account.database.streams
          .put(optimisticStream)
          .catch((err: unknown) => console.error("Failed to cache the draft stream for the sidebar", err))
      }

      if (getAccountGeneration() !== account.generation) return { clientId }

      const anchorId = params.streamCreation?.parentAnchorId ?? params.streamCreation?.parentMessageId
      if (params.streamCreation?.type === StreamTypes.THREAD && params.streamCreation.parentStreamId && anchorId) {
        const draftPanelId = createDraftPanelId(params.streamCreation.parentStreamId, anchorId)
        await optimisticReplyCountUpdate(
          params.workspaceId,
          params.streamCreation.parentStreamId,
          anchorId,
          draftPanelId,
          {
            lastReplyAt: now,
            participants: [{ id: currentUserId, type: "user" }],
            latestReply: {
              messageId: clientId,
              actorId: currentUserId,
              actorType: "user",
              contentMarkdown: e2eFields ? "" : contentMarkdown,
            },
          }
        ).catch(() => {})
      }

      notifyQueue()

      return { clientId }
    },
    [currentUserId, markPending, notifyQueue]
  )

  return { queueDraftMessage, currentUserId }
}

export function conversationTag(directive: ConversationDirective | undefined): {
  conversationId?: string
  declaredConversationId?: string
} {
  if (directive?.intent === "existing")
    return { conversationId: directive.conversationId, declaredConversationId: directive.conversationId }
  if (directive?.intent === "threadFromMessage") return { conversationId: directive.sourceConversationId }
  return {}
}
