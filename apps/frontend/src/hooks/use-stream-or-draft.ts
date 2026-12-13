import { useCallback, useEffect, useMemo, useRef } from "react"
import { replaceEqualDeep, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import {
  db,
  getActiveDb,
  sequenceToNum,
  type CachedEvent,
  type CachedStream,
  type DraftScratchpad,
  type PendingStreamCreation,
} from "@/db"
import { isOutcomeUnknown, isOwnerLost } from "@/db/sqlite-mirror/client"
import { useStreamService, useMessageService, usePendingMessages } from "@/contexts"
import { useUser } from "@/auth"
import { type SealStreamMessageResult } from "@/lib/crypto/message-envelope"
import { reviveStaleActorWraps } from "@/lib/crypto/stream-key-cache"
import { sealOutgoingMessage } from "@/lib/crypto/seal-send"
import { useStreamBootstrap, streamKeys } from "./use-streams"
import { workspaceKeys } from "./use-workspaces"
import { draftAgentCreation, useDraftScratchpads } from "./use-draft-scratchpads"
import { useQueueDraftMessage, conversationTag, type QueueDraftMessageInput } from "./use-queue-draft-message"
import { useWorkspaceUsers, useWorkspaceStream, useWorkspaceDmPeers } from "@/stores/workspace-store"
import { useSyncEngine } from "@/sync/sync-engine"
import { getLatestPersistedSequence } from "@/sync/stream-sync"
import { streamHydrationFallback, type CacheReadableStreamBootstrap } from "@/sync/bootstrap-contract"
import { readCachedStreamBootstrap } from "./use-cached-stream-bootstrap"
import { hasSeededDraftCache } from "@/stores/draft-store"
import { recordScopeResolved } from "@/sync/draft-resolution-guard"
import {
  clearLoadedDraft,
  getDraftMessageKey,
  purgeScopeDrafts,
  rescopeScopeDrafts,
  upsertLoadedDraft,
} from "./use-draft-message"
import { resolveDmDisplayName } from "@/lib/streams"
import { readStagedDraft } from "@/lib/drafts/draft-staging"
import { useShared } from "@/lib/structural-sharing"
import { serializeToMarkdown } from "@threahq/prosemirror"
import {
  getDraftPromotionStream,
  getPromotedStreamId,
  onDraftPromoted,
  waitForDraftPromotion,
} from "@/lib/draft-promotions"
import type {
  Stream,
  StreamMember,
  StreamType,
  CompanionMode,
  ConversationDirective,
  StreamEvent,
  WorkspaceBootstrap,
  StreamWithPreview,
  E2eActor,
  ToolPrivacyPolicy,
} from "@threahq/types"
import { StreamTypes, Visibilities, CompanionModes } from "@threahq/types"
import { nextOptimisticSequence } from "@/lib/optimistic-sequence"
import { useRenameStream } from "./use-rename-stream"

const DM_DRAFT_PREFIX = "draft_dm_"

export function generateClientId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `temp_${timestamp}${random}`
}

export function isDraftId(id: string): boolean {
  return id.startsWith("draft_")
}

export function createDmDraftId(userId: string): string {
  return `${DM_DRAFT_PREFIX}${userId}`
}

export function isDmDraftId(id: string): boolean {
  return id.startsWith(DM_DRAFT_PREFIX)
}

export function getDmDraftUserId(id: string): string | null {
  if (!isDmDraftId(id)) return null
  const userId = id.slice(DM_DRAFT_PREFIX.length)
  return userId.length > 0 ? userId : null
}

export function isScratchpadDraftId(id: string): boolean {
  return isDraftId(id) && !isDmDraftId(id)
}

export async function draftScratchpadCreation(draftId: string): Promise<PendingStreamCreation> {
  const draftData = await db.draftScratchpads.get(draftId)
  return {
    type: StreamTypes.SCRATCHPAD,
    displayName: draftData?.displayName ?? undefined,
    ...draftAgentCreation(draftData ?? { companionMode: CompanionModes.ON }),
    allowedToolCategories: draftData?.allowedToolCategories,
  }
}

function resolveRealDmDisplayName(
  streamId: string,
  streamDisplayName: string | null,
  workspaceDisplayName: string | null | undefined,
  idbUsers: Array<{ id: string; name: string }>,
  idbDmPeers: Array<{ streamId: string; userId: string }>
): string | null {
  const peerName = resolveDmDisplayName(streamId, idbUsers, idbDmPeers)
  if (peerName) return peerName

  if (workspaceDisplayName) return workspaceDisplayName

  return streamDisplayName
}

const pickStreamIdentity = (row: CachedStream) => ({
  id: row.id,
  workspaceId: row.workspaceId,
  type: row.type,
  slug: row.slug,
  displayName: row.displayName,
  companionMode: row.companionMode,
  agentBotId: row.agentBotId,
  agentModel: row.agentModel,
  parentStreamId: row.parentStreamId,
  parentAnchorId: row.parentAnchorId,
  parentMessageId: row.parentMessageId,
  rootStreamId: row.rootStreamId,
  archivedAt: row.archivedAt,
  originWorkspaceId: row.originWorkspaceId,
  e2eEnabled: row.e2eEnabled,
  e2eActors: row.e2eActors,
  sealedNameCiphertext: row.sealedNameCiphertext,
  sealedNameEnvelope: row.sealedNameEnvelope,
})

function toCachedStream(stream: Stream, previous: CachedStream | undefined): CachedStream {
  return {
    ...previous,
    ...stream,
    lastMessagePreview: previous?.lastMessagePreview ?? null,
    notificationLevel: previous?.notificationLevel ?? null,
    _cachedAt: Date.now(),
  }
}

export interface VirtualStream {
  id: string
  workspaceId: string
  type: StreamType
  slug?: string | null
  displayName: string | null
  companionMode: CompanionMode
  agentBotId?: string | null
  agentModel?: string | null
  isDraft: boolean
  parentStreamId: string | null
  parentAnchorId: string | null
  rootStreamId: string | null
  archivedAt: string | null
  originWorkspaceId?: string | null
  e2eEnabled?: boolean
  e2eActors?: E2eActor[]
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown | null
  allowedToolCategories?: ToolPrivacyPolicy
}

export interface SendMessageInput extends QueueDraftMessageInput {
  conversation?: ConversationDirective
}

export interface UseStreamOrDraftReturn {
  stream: VirtualStream | undefined
  isLoading: boolean
  isDraft: boolean
  error: Error | null

  rename: (newName: string) => Promise<void>
  canRename: boolean
  renamePending: boolean
  renameError: Error | null
  archive: () => Promise<void>
  unarchive?: () => Promise<void>
  sendMessage: (input: SendMessageInput) => Promise<{ navigateTo?: string; replace?: boolean }>
  currentUserId: string | null
  archivedAncestor: { streamId: string; archivedAt: string } | null
}

function useDraftStream(workspaceId: string, streamId: string, enabled: boolean): UseStreamOrDraftReturn {
  const navigate = useNavigate()
  const { queueDraftMessage, currentUserId } = useQueueDraftMessage(workspaceId)
  const { getScratchpad, updateScratchpad, deleteScratchpad } = useDraftScratchpads(workspaceId)
  const promotionWaitController = useMemo(() => new AbortController(), [workspaceId, streamId])
  const lastDraftRef = useRef<DraftScratchpad | undefined>(undefined)
  if (lastDraftRef.current?.id !== streamId) lastDraftRef.current = undefined
  const currentDraft = enabled ? getScratchpad(streamId) : undefined
  if (currentDraft) lastDraftRef.current = currentDraft
  const draft = currentDraft ?? (getPromotedStreamId(workspaceId, streamId) ? lastDraftRef.current : undefined)

  useEffect(() => () => promotionWaitController.abort(), [promotionWaitController])

  const stream: VirtualStream | undefined = draft
    ? {
        id: draft.id,
        workspaceId: draft.workspaceId,
        type: StreamTypes.SCRATCHPAD,
        displayName: draft.displayName,
        companionMode: draft.companionMode,
        agentBotId: draft.agentBotId ?? null,
        agentModel: draft.agentModel ?? null,
        isDraft: true,
        parentStreamId: null,
        parentAnchorId: null,
        rootStreamId: null,
        archivedAt: null,
        allowedToolCategories: draft.allowedToolCategories,
      }
    : undefined

  const rename = useCallback(
    async (newName: string) => {
      await updateScratchpad(streamId, { displayName: newName })
    },
    [streamId, updateScratchpad]
  )

  const archive = useCallback(async () => {
    await deleteScratchpad(streamId)
    navigate(`/w/${workspaceId}`)
  }, [deleteScratchpad, streamId, workspaceId, navigate])

  useEffect(() => {
    return onDraftPromoted((promotion) => {
      if (promotion.draftId === streamId && promotion.workspaceId === workspaceId) {
        navigate(`/w/${workspaceId}/s/${promotion.realStreamId}`, { replace: true })
      }
    })
  }, [streamId, workspaceId, navigate])

  const sendMessage = useCallback(
    async (input: SendMessageInput): Promise<{ navigateTo?: string; replace?: boolean }> => {
      if (!currentUserId) {
        throw new Error("Cannot send message: user identity not resolved yet")
      }

      const knownPromotedStreamId = getPromotedStreamId(workspaceId, streamId)
      const promotionPending = knownPromotedStreamId
        ? null
        : await db.pendingMessages
            .filter(
              (message) =>
                message.draftId === streamId &&
                (message.promotedStreamId !== undefined ||
                  (message.streamCreation !== undefined && message.terminalFailure !== true))
            )
            .first()
      const promotedStreamId =
        knownPromotedStreamId ??
        promotionPending?.promotedStreamId ??
        (promotionPending
          ? await waitForDraftPromotion(workspaceId, streamId, { signal: promotionWaitController.signal })
          : null)

      if (promotedStreamId) {
        await queueDraftMessage(input, { workspaceId, streamId: promotedStreamId })
      } else {
        await queueDraftMessage(input, {
          workspaceId,
          streamId,
          streamCreation: await draftScratchpadCreation(streamId),
          draftId: streamId,
        })
      }

      return {}
    },
    [streamId, workspaceId, currentUserId, queueDraftMessage, promotionWaitController]
  )

  return {
    stream,
    isLoading: enabled && draft === undefined && !hasSeededDraftCache(workspaceId),
    isDraft: true,
    error: null,
    rename,
    canRename: true,
    renamePending: false,
    renameError: null,
    archive,
    sendMessage,
    currentUserId,
    archivedAncestor: null,
  }
}

function useDraftDmStream(workspaceId: string, streamId: string, enabled: boolean): UseStreamOrDraftReturn {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const messageService = useMessageService()
  const syncEngine = useSyncEngine()
  const user = useUser()
  const idbUsers = useWorkspaceUsers(workspaceId)
  const idbDmPeers = useWorkspaceDmPeers(workspaceId)

  const targetUserId = getDmDraftUserId(streamId)
  const targetUser = idbUsers.find((u) => u.id === targetUserId) ?? null
  const targetUserName = targetUser?.name ?? null
  const currentUserId = idbUsers.find((u) => u.workosUserId === user?.id)?.id ?? null
  const existingDmStreamId =
    targetUserId && currentUserId ? idbDmPeers.find((peer) => peer.userId === targetUserId)?.streamId : null

  useEffect(() => {
    if (!enabled || !existingDmStreamId) return
    let cancelled = false
    const draftKey = `stream:${streamId}`
    const realStreamKey = `stream:${existingDmStreamId}`

    const migrateDraftAndNavigate = async () => {
      if (draftKey !== realStreamKey) {
        recordScopeResolved(workspaceId, draftKey)
        const fromLoadedId = (await db.composerLoaded.get([workspaceId, draftKey]))?.draftId ?? null
        const fromDraft = fromLoadedId ? await db.drafts.get(fromLoadedId) : undefined
        const toLoadedId = (await db.composerLoaded.get([workspaceId, realStreamKey]))?.draftId ?? null
        const toDraft = toLoadedId ? await db.drafts.get(toLoadedId) : undefined
        const realScopeHasContent = !!toDraft || readStagedDraft(workspaceId, realStreamKey) !== null
        if (fromDraft) {
          if (!toDraft || toDraft.clientUpdatedAt < fromDraft.clientUpdatedAt) {
            await upsertLoadedDraft(workspaceId, realStreamKey, {
              contentJson: fromDraft.contentJson,
              attachments: fromDraft.attachments,
              contextRefs: fromDraft.contextRefs,
            })
          }
          await clearLoadedDraft(workspaceId, draftKey, fromDraft.id)
        }
        await rescopeScopeDrafts(workspaceId, draftKey, realStreamKey, getActiveDb(), {
          moveStaged: !realScopeHasContent,
        })
      }

      if (!cancelled) {
        navigate(`/w/${workspaceId}/s/${existingDmStreamId}`, { replace: true })
      }
    }

    void migrateDraftAndNavigate()

    return () => {
      cancelled = true
    }
  }, [enabled, existingDmStreamId, navigate, streamId, workspaceId])

  const stream: VirtualStream | undefined =
    enabled && targetUserId
      ? {
          id: streamId,
          workspaceId,
          type: StreamTypes.DM,
          displayName: targetUser?.name ?? "Direct message",
          companionMode: "off",
          isDraft: true,
          parentStreamId: null,
          parentAnchorId: null,
          rootStreamId: null,
          archivedAt: null,
        }
      : undefined

  const rename = useCallback(async () => {}, [])

  const archive = useCallback(async () => {
    await purgeScopeDrafts(workspaceId, getDraftMessageKey({ type: "stream", streamId }))
    navigate(`/w/${workspaceId}`)
  }, [streamId, workspaceId, navigate])

  const sendMessage = useCallback(
    async (input: SendMessageInput): Promise<{ navigateTo?: string; replace?: boolean }> => {
      if (!currentUserId) {
        throw new Error("Cannot send message: user identity not resolved yet")
      }
      if (!targetUserId) {
        throw new Error("Invalid DM draft target")
      }

      const message = await messageService.createDm(workspaceId, targetUserId, {
        dmUserId: targetUserId,
        contentJson: input.contentJson,
        attachmentIds: input.attachmentIds,
        confirmedPrivacyWarning: input.confirmedPrivacyWarning,
      })

      const now = Date.now()
      const optimisticStream: CachedStream = {
        id: message.streamId,
        workspaceId,
        type: StreamTypes.DM,
        displayName: targetUserName ?? "Direct message",
        slug: null,
        description: null,
        visibility: Visibilities.PRIVATE,
        parentStreamId: null,
        parentAnchorId: null,
        rootStreamId: null,
        companionMode: CompanionModes.OFF,
        companionPersonaId: null,
        createdBy: message.authorId,
        createdAt: message.createdAt,
        updatedAt: message.createdAt,
        archivedAt: null,
        lastMessagePreview: {
          authorId: message.authorId,
          authorType: message.authorType,
          content: message.contentMarkdown,
          createdAt: message.createdAt,
        },
        _cachedAt: now,
      }

      await db.transaction("rw", [db.streams, db.streamMemberships, db.dmPeers], async () => {
        await db.streams.put(optimisticStream)

        await db.streamMemberships.put({
          id: `${workspaceId}:${message.streamId}`,
          workspaceId,
          streamId: message.streamId,
          memberId: currentUserId,
          notificationLevel: null,
          joinedAt: message.createdAt,
          _cachedAt: now,
        })

        await db.dmPeers.put({
          id: `${workspaceId}:${message.streamId}`,
          workspaceId,
          userId: targetUserId,
          streamId: message.streamId,
          _cachedAt: now,
        })
      })

      void syncEngine.subscribeStream(message.streamId)

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old

        const optimisticBootstrapStream: StreamWithPreview = {
          ...optimisticStream,
          lastMessagePreview: optimisticStream.lastMessagePreview ?? null,
        }

        const optimisticMembership: StreamMember = {
          streamId: message.streamId,
          memberId: currentUserId,
          notificationLevel: null,
          joinedAt: message.createdAt,
        }

        const hasPeer = old.dmPeers.some((peer) => peer.userId === targetUserId && peer.streamId === message.streamId)

        const streamExists = old.streams.some((stream) => stream.id === message.streamId)
        const streams = streamExists ? old.streams : [...old.streams, optimisticBootstrapStream]

        const membershipExists = old.streamMemberships.some((m) => m.streamId === message.streamId)

        return {
          ...old,
          dmPeers: hasPeer ? old.dmPeers : [...old.dmPeers, { userId: targetUserId, streamId: message.streamId }],
          streams: streams.map((stream) =>
            stream.id === message.streamId && stream.type === StreamTypes.DM
              ? { ...stream, displayName: targetUserName ?? stream.displayName }
              : stream
          ),
          streamMemberships: membershipExists
            ? old.streamMemberships
            : [...old.streamMemberships, optimisticMembership],
        }
      })

      return { navigateTo: `/w/${workspaceId}/s/${message.streamId}`, replace: true }
    },
    [targetUserId, workspaceId, messageService, queryClient, targetUserName, currentUserId, syncEngine]
  )

  return {
    stream,
    isLoading: false,
    isDraft: true,
    error: null,
    rename,
    canRename: true,
    renamePending: false,
    renameError: null,
    archive,
    sendMessage,
    currentUserId,
    archivedAncestor: null,
  }
}

const MAX_SEND_WRITES = 3
const FIRST_LANDED_CHECK_RETRY_MS = 250
const MAX_LANDED_CHECK_RETRY_MS = 30_000

async function sendLanded(clientId: string): Promise<boolean> {
  for (let waitMs = FIRST_LANDED_CHECK_RETRY_MS; ; waitMs = Math.min(waitMs * 2, MAX_LANDED_CHECK_RETRY_MS)) {
    try {
      return (await db.pendingMessages.get(clientId)) !== undefined
    } catch (error) {
      console.error("Could not tell whether a send reached storage; asking again", error)
      await new Promise((resolve) => setTimeout(resolve, waitMs))
    }
  }
}

async function persistSend(clientId: string, write: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (err) {
      const unknown = isOutcomeUnknown(err)
      if (unknown && (await sendLanded(clientId))) return
      if (!(unknown || isOwnerLost(err)) || attempt === MAX_SEND_WRITES) throw err
    }
  }
}

const selectStreamAndArchivedAncestor = streamHydrationFallback(
  ["stream"],
  (bootstrap: CacheReadableStreamBootstrap<"stream">) => ({
    stream: bootstrap.stream,
    archivedAncestor: bootstrap.archivedAncestor,
  })
)

function useRealStream(workspaceId: string, streamId: string, enabled: boolean): UseStreamOrDraftReturn {
  const queryClient = useQueryClient()
  const streamService = useStreamService()
  const { markPending, publishOptimisticEvent, replaceOptimisticEvent, revokeOptimisticEvent, notifyQueue } =
    usePendingMessages()
  const user = useUser()
  const idbUsers = useWorkspaceUsers(workspaceId)
  const idbDmPeers = useWorkspaceDmPeers(workspaceId)
  const currentUserId = idbUsers.find((u) => u.workosUserId === user?.id)?.id ?? null
  const idbStream = useWorkspaceStream(workspaceId, streamId, pickStreamIdentity)

  const {
    data,
    isLoading: isBootstrapLoading,
    error,
  } = useStreamBootstrap(workspaceId, idbStream ? "" : streamId, {
    enabled: enabled && !idbStream,
    select: selectStreamAndArchivedAncestor,
  })
  const bootstrapStream = data?.stream
  const baseStream = idbStream ?? bootstrapStream ?? getDraftPromotionStream(workspaceId, streamId) ?? undefined
  const renameStream = useRenameStream(workspaceId, streamId, baseStream)
  const { rename } = renameStream
  const displayName =
    baseStream?.type === StreamTypes.DM
      ? resolveRealDmDisplayName(baseStream.id, baseStream.displayName, idbStream?.displayName, idbUsers, idbDmPeers)
      : (baseStream?.displayName ?? null)

  const stream = useShared<VirtualStream | undefined>(
    baseStream
      ? {
          id: baseStream.id,
          workspaceId: baseStream.workspaceId,
          type: baseStream.type,
          slug: baseStream.slug,
          displayName,
          companionMode: baseStream.companionMode,
          agentBotId: baseStream.agentBotId ?? null,
          agentModel: baseStream.agentModel ?? null,
          isDraft: false,
          parentStreamId: baseStream.parentStreamId,
          parentAnchorId: baseStream.parentAnchorId ?? idbStream?.parentMessageId ?? null,
          rootStreamId: baseStream.rootStreamId,
          archivedAt: baseStream.archivedAt,
          originWorkspaceId: baseStream.originWorkspaceId ?? null,
          e2eEnabled: baseStream.e2eEnabled,
          e2eActors: baseStream.e2eActors,
          sealedNameCiphertext: baseStream.sealedNameCiphertext ?? null,
          sealedNameEnvelope: baseStream.sealedNameEnvelope ?? null,
        }
      : undefined,
    replaceEqualDeep
  )

  const archive = useCallback(async () => {
    await streamService.archive(workspaceId, streamId)
    const archivedAt = new Date().toISOString()

    await db.streams.update([workspaceId, streamId], { archivedAt })

    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      return {
        ...old,
        stream: {
          ...(old as { stream?: Stream }).stream,
          archivedAt,
        },
      }
    })
  }, [streamId, workspaceId, streamService, queryClient])

  const unarchive = useCallback(async () => {
    await streamService.unarchive(workspaceId, streamId)
    const cached = await db.streams.get([workspaceId, streamId])
    const restoredStream =
      readCachedStreamBootstrap(
        queryClient,
        workspaceId,
        streamId,
        streamHydrationFallback(["stream"], (bootstrap) => bootstrap.stream)
      ) ?? cached
    if (restoredStream) {
      await db.streams.put(toCachedStream({ ...restoredStream, archivedAt: null }, cached))
    }

    queryClient.setQueryData(streamKeys.bootstrap(workspaceId, streamId), (old: unknown) => {
      if (!old || typeof old !== "object") return old
      return {
        ...old,
        stream: {
          ...(old as { stream?: Stream }).stream,
          archivedAt: null,
        },
      }
    })

    queryClient.invalidateQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })
  }, [streamId, workspaceId, streamService, queryClient])

  const sendMessage = useCallback(
    async (input: SendMessageInput): Promise<{ navigateTo?: string }> => {
      if (!currentUserId) {
        throw new Error("Cannot send message: user identity not resolved yet")
      }

      const clientId = generateClientId()
      const now = new Date().toISOString()

      const contentMarkdown = serializeToMarkdown(input.contentJson)

      let optimisticEvent: StreamEvent = {
        id: clientId,
        streamId,
        sequence: "0",
        eventType: "message_created",
        payload: {
          messageId: clientId,
          contentMarkdown,
          contentJson: input.contentJson,
          ...conversationTag(input.conversation),
          ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
        },
        actorId: currentUserId,
        actorType: "user",
        createdAt: now,
      }

      markPending(clientId)
      const publishedSequence = Date.now().toString()
      const toPublished = (event: StreamEvent): CachedEvent => ({
        ...event,
        workspaceId,
        sequence: publishedSequence,
        _sequenceNum: sequenceToNum(publishedSequence),
        _clientId: clientId,
        _status: "pending",
        _cachedAt: Date.now(),
      })
      publishOptimisticEvent(toPublished(optimisticEvent))

      const e2eEnabled = baseStream?.e2eEnabled === true
      let e2eFields: SealStreamMessageResult | undefined
      if (e2eEnabled) {
        const e2eStreamId = baseStream?.rootStreamId ?? streamId
        const sealed = await sealOutgoingMessage({
          workspaceId,
          senderId: currentUserId,
          streamId: e2eStreamId,
          messageId: clientId,
          contentMarkdown,
          attachmentIds: input.attachmentIds,
        }).catch((err) => {
          revokeOptimisticEvent(clientId)
          throw err
        })
        e2eFields = sealed.e2eFields
        if ((baseStream?.e2eActors?.length ?? 0) > 0) {
          void reviveStaleActorWraps({
            workspaceId,
            streamId: e2eStreamId,
            userId: currentUserId,
            ownerKeyId: sealed.owner.keyId,
            ownerPrivateKey: sealed.owner.privateKey,
          }).catch((err) => console.error("Failed to revive stale actor key wraps on send", err))
        }
        if (sealed.attachmentRefs && sealed.attachmentRefs.length > 0) {
          optimisticEvent = {
            ...optimisticEvent,
            payload: { ...(optimisticEvent.payload as object), attachmentRefs: sealed.attachmentRefs },
          }
          replaceOptimisticEvent(toPublished(optimisticEvent))
        }
      }

      try {
        await persistSend(clientId, () =>
          db.transaction("rw", [db.pendingMessages, db.events], async () => {
            const [anchorSequence, allocatedSequence] = await Promise.all([
              getLatestPersistedSequence(workspaceId, streamId),
              nextOptimisticSequence(workspaceId, streamId),
            ])
            await db.pendingMessages.add({
              clientId,
              workspaceId,
              streamId,
              content: contentMarkdown,
              contentFormat: "markdown",
              contentJson: input.contentJson,
              attachmentIds: input.attachmentIds,
              conversation: input.conversation,
              enqueue: input.enqueue,
              confirmedPrivacyWarning: input.confirmedPrivacyWarning,
              createdAt: Date.now(),
              retryCount: 0,
              ...(e2eFields ?? {}),
            })

            await db.events.add({
              ...optimisticEvent,
              workspaceId,
              sequence: allocatedSequence,
              _sequenceNum: sequenceToNum(allocatedSequence),
              ...(anchorSequence != null && { _anchorSequenceNum: sequenceToNum(anchorSequence) }),
              _clientId: clientId,
              _status: "pending",
              _cachedAt: Date.now(),
            })
          })
        )
      } catch (err) {
        revokeOptimisticEvent(clientId)
        throw err
      }

      notifyQueue()

      return {}
    },
    [
      streamId,
      workspaceId,
      markPending,
      publishOptimisticEvent,
      replaceOptimisticEvent,
      revokeOptimisticEvent,
      notifyQueue,
      currentUserId,
      baseStream,
    ]
  )

  return {
    stream,
    isLoading: enabled && !stream && isBootstrapLoading,
    isDraft: false,
    error: stream ? null : (error ?? null),
    rename,
    canRename: renameStream.canRename,
    renamePending: renameStream.isPending,
    renameError: renameStream.error,
    archive,
    unarchive,
    sendMessage,
    currentUserId,
    archivedAncestor: data?.archivedAncestor ?? null,
  }
}

export function useStreamOrDraft(workspaceId: string, streamId: string, enabled = true): UseStreamOrDraftReturn {
  const isDraft = isDraftId(streamId)
  const isDmDraft = isDmDraftId(streamId)
  const isScratchpadDraft = isScratchpadDraftId(streamId)

  const draftResult = useDraftStream(workspaceId, streamId, enabled && isScratchpadDraft)
  const draftDmResult = useDraftDmStream(workspaceId, streamId, enabled && isDmDraft)
  const realResult = useRealStream(workspaceId, streamId, enabled && !isDraft)

  if (isDmDraft) return draftDmResult
  if (isScratchpadDraft) return draftResult
  return realResult
}
