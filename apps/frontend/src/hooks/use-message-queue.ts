import { useEffect, useRef, useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useLiveQuery } from "dexie-react-hooks"
import { useSocketConnected, useMessageService, useStreamService, usePendingMessages } from "@/contexts"
import { useSyncEngine } from "@/sync/sync-engine"
import { getActiveDb, type ThreaDatabase } from "@/db"
import { currentAccountFence, runAccountOwnedWork, type AccountWorkFence } from "@/sync/account-fence"
import { promoteDraft, type DraftPromotionServices } from "@/sync/draft-promotion"
import { hasEarlierDraftCommand } from "@/sync/operation-queue"
import { parseMarkdown } from "@threahq/prosemirror"
import { reconcileOptimisticBoardPost } from "@/stores/board-store"
import {
  MessageErrorCodes,
  MessageReferenceErrorCodes,
  ScratchpadAgentErrorCodes,
  StreamConnectionErrorCodes,
} from "@threahq/types"
import type { PendingMessage } from "@/db"
import type { AttachmentSummary, BoardScopeStreamType } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api/client"
import { isPrivacyConfirmationError, surfacePrivacyBlockToast } from "@/lib/share-privacy-toast"
import { recordConnectivityEvent } from "@/lib/connectivity-diagnostics/facade"

const REFERENCE_FAILURE_CODES: ReadonlySet<string> = new Set(Object.values(MessageReferenceErrorCodes))

const SEND_REFUSALS: ReadonlyMap<string, string> = new Map<string, string>([
  [StreamConnectionErrorCodes.WRITE_REFUSED, "The shared channel's host workspace didn't accept that message."],
  [StreamConnectionErrorCodes.COPY_WRITE_UNSUPPORTED, "That kind of message can't be sent in a shared channel yet."],
  [
    MessageErrorCodes.ENQUEUE_UNAVAILABLE,
    "Couldn't queue that message for the session's next turn. Edit it to send it now.",
  ],
  ...[
    ScratchpadAgentErrorCodes.BOT_NOT_FOUND,
    ScratchpadAgentErrorCodes.BOT_NOT_PERSONAL,
    ScratchpadAgentErrorCodes.BOT_NOT_SCRATCHPAD_CAPABLE,
  ].map((code) => [code, "That bot can't answer here. Pick another agent and retry."] as const),
])

function hasNodeOfType(node: unknown, type: string): boolean {
  if (!node || typeof node !== "object") return false
  const typed = node as { type?: unknown; content?: unknown }
  if (typed.type === type) return true
  return Array.isArray(typed.content) && typed.content.some((child) => hasNodeOfType(child, type))
}

function getRetryDelay(retryCount: number): number {
  if (retryCount <= 3) return 0
  if (retryCount <= 6) return 5_000
  if (retryCount <= 10) return 30_000
  return 120_000
}

type PendingMessageUpdate = (key: string, changes: Record<string, unknown>) => Promise<number>

async function promotePendingMessage(
  next: PendingMessage,
  services: DraftPromotionServices,
  database: ThreaDatabase,
  fence: AccountWorkFence
): Promise<string | null> {
  const update: PendingMessageUpdate = (key, changes) =>
    (database.pendingMessages.update as unknown as PendingMessageUpdate)(key, changes)
  const realStreamId = await promoteDraft(
    {
      workspaceId: next.workspaceId,
      draftStreamId: next.streamId,
      draftId: next.draftId,
      creation: next.streamCreation!,
      promotedStreamId: next.promotedStreamId,
      optimisticEventId: next.clientId,
      recordPromotion: (promotedStreamId) => update(next.clientId, { promotedStreamId }),
    },
    services,
    database,
    fence
  )
  if (realStreamId === null) return null

  await update(next.clientId, { streamId: realStreamId, streamCreation: undefined })
  return fence.isRetired() ? null : realStreamId
}

export function useMessageQueue(workspaceId: string): void {
  const isConnected = useSocketConnected()
  const messageService = useMessageService()
  const streamService = useStreamService()
  const syncEngine = useSyncEngine()
  const queryClient = useQueryClient()
  const { markPending, markFailed, markSent, registerQueueNotify, retryMessage, deleteMessage } = usePendingMessages()

  const isProcessingGenerationRef = useRef<number | null>(null)
  const pendingWorkGenerationRef = useRef<number | null>(null)
  const processQueueRef = useRef<() => void>(() => {})
  const isConnectedRef = useRef(isConnected)
  const wasSocketBlockedRef = useRef(!isConnected)
  const wasInFlightBlockedRef = useRef(false)
  const wasLockBlockedRef = useRef(false)
  const workspaceRef = useRef(workspaceId)
  const workspaceGenerationRef = useRef(0)

  if (workspaceRef.current !== workspaceId) {
    workspaceRef.current = workspaceId
    workspaceGenerationRef.current++
    pendingWorkGenerationRef.current = null
    wasSocketBlockedRef.current = !isConnected
    wasInFlightBlockedRef.current = false
    wasLockBlockedRef.current = false
  }

  const workspaceGeneration = workspaceGenerationRef.current
  isConnectedRef.current = isConnected

  const recordQueueTransition = useCallback(
    (
      expectedGeneration: number,
      event: "message_queue_blocked" | "message_queue_unblocked",
      blockedBy: "socket" | "in_flight" | "lock"
    ) => {
      if (workspaceGenerationRef.current === expectedGeneration) recordConnectivityEvent(event, { blockedBy })
    },
    []
  )

  useEffect(() => {
    if (wasSocketBlockedRef.current === !isConnected) return
    wasSocketBlockedRef.current = !isConnected
    recordQueueTransition(
      workspaceGeneration,
      isConnected ? "message_queue_unblocked" : "message_queue_blocked",
      "socket"
    )
  }, [isConnected, recordQueueTransition, workspaceGeneration])

  const drainQueue = useCallback(
    async (fence: AccountWorkFence, database: ThreaDatabase) => {
      const now = Date.now()
      const skippedIds = new Set<string>()

      while (true) {
        if (!isConnectedRef.current) break
        if (fence.isRetired()) break

        const candidates = await database.pendingMessages.orderBy("createdAt").toArray()
        const next = candidates.find(
          (m) =>
            !skippedIds.has(m.clientId) &&
            m.status !== "editing" &&
            m.status !== "blocked-privacy" &&
            m.terminalFailure !== true &&
            (m.retryAfter ?? 0) <= now
        )
        if (!next) break

        const fresh = await database.pendingMessages.get(next.clientId)
        if (!fresh || fresh.status === "editing" || (await hasEarlierDraftCommand(database, next))) {
          skippedIds.add(next.clientId)
          continue
        }

        markPending(next.clientId)
        if (next.retryCount > 0) {
          await database.events.update([next.workspaceId, next.clientId], { _status: "pending" })
        }

        try {
          if (next.streamCreation) {
            const realStreamId = await promotePendingMessage(
              next,
              { streamService, syncEngine, queryClient },
              database,
              fence
            )
            if (realStreamId === null) return
            next.streamId = realStreamId
            next.streamCreation = undefined
          }

          if (fence.isRetired()) return

          if (next.ciphertext && next.envelope && next.e2eVersion) {
            await messageService.create(next.workspaceId, next.streamId, {
              streamId: next.streamId,
              ciphertext: next.ciphertext,
              envelope: next.envelope,
              e2eVersion: next.e2eVersion,
              attachmentIds: next.attachmentIds,
              clientMessageId: next.clientId,
              ...(next.enqueue && { enqueue: true }),
            })
          } else {
            const contentJson = next.contentJson ?? parseMarkdown(next.content)
            const { message, conversationId } = await messageService.create(next.workspaceId, next.streamId, {
              streamId: next.streamId,
              contentJson,
              attachmentIds: next.attachmentIds,
              clientMessageId: next.clientId,
              confirmedPrivacyWarning: next.confirmedPrivacyWarning,
              ...(next.enqueue && { enqueue: true }),
              conversation: next.conversation,
            })

            if (conversationId && next.conversation?.intent === "new") {
              try {
                const stream = await database.streams.get([next.workspaceId, next.streamId])
                if (stream) {
                  const optimisticEvent = await database.events.get([next.workspaceId, next.clientId])
                  const attachments = (optimisticEvent?.payload as { attachments?: AttachmentSummary[] } | undefined)
                    ?.attachments
                  await reconcileOptimisticBoardPost(
                    next.workspaceId,
                    {
                      conversationId,
                      messageId: message.id,
                      streamId: next.streamId,
                      authorId: message.authorId,
                      contentMarkdown: message.contentMarkdown,
                      rootStreamId: stream.rootStreamId ?? stream.id,
                      rootStreamType: stream.type as BoardScopeStreamType,
                      createdAt: message.createdAt,
                      attachments,
                    },
                    database
                  )
                }
              } catch (err) {
                console.error("Failed to reconcile optimistic board post from queue drain", err)
              }
            }
          }

          if (fence.isRetired()) return

          await database.events.update([next.workspaceId, next.clientId], { _sentAt: Date.now() })
          await database.pendingMessages.delete(next.clientId)

          markSent(next.clientId)
        } catch (err) {
          if (fence.isRetired()) return

          if (isPrivacyConfirmationError(err)) {
            type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
            await Promise.all([
              (database.pendingMessages.update as unknown as UpdateFn)(next.clientId, {
                status: "blocked-privacy",
                retryAfter: undefined,
              }),
              database.events.update([next.workspaceId, next.clientId], { _status: "failed" }),
            ])
            markFailed(next.clientId)
            surfacePrivacyBlockToast(next.clientId, {
              retryMessage,
              deleteMessage: (id) => deleteMessage(next.workspaceId, id),
            })
            skippedIds.add(next.clientId)
            continue
          }

          const referenceFailed = ApiError.isApiError(err) && REFERENCE_FAILURE_CODES.has(err.code ?? "")
          const refusal = ApiError.isApiError(err) ? SEND_REFUSALS.get(err.code ?? "") : undefined

          if (referenceFailed || refusal) {
            if (refusal) {
              toast.error(refusal, { id: `send-refused-${next.clientId}` })
            }
            if (referenceFailed) {
              toast.error(
                hasNodeOfType(next.contentJson ?? parseMarkdown(next.content), "sharedMessage")
                  ? "Couldn't share that message — it may have changed or been removed."
                  : "Couldn't quote that message — it may have changed or been removed.",
                { id: `message-reference-${next.clientId}` }
              )
            }
            type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
            await Promise.all([
              (database.pendingMessages.update as unknown as UpdateFn)(next.clientId, {
                terminalFailure: true,
                retryAfter: undefined,
              }),
              database.events.update([next.workspaceId, next.clientId], { _status: "failed" }),
            ])
            markFailed(next.clientId)
            skippedIds.add(next.clientId)
            continue
          }

          const retryCount = next.retryCount + 1
          const delay = getRetryDelay(retryCount)
          type UpdateFn = (key: string, changes: Record<string, unknown>) => Promise<number>
          await (database.pendingMessages.update as unknown as UpdateFn)(next.clientId, {
            retryCount,
            retryAfter: Date.now() + delay,
          })
          await database.events.update([next.workspaceId, next.clientId], { _status: "failed" })
          markFailed(next.clientId)
          skippedIds.add(next.clientId)
        }
      }
    },
    [
      messageService,
      streamService,
      syncEngine,
      queryClient,
      markPending,
      markFailed,
      markSent,
      retryMessage,
      deleteMessage,
    ]
  )

  const processQueue = useCallback(async () => {
    if (workspaceGenerationRef.current !== workspaceGeneration) return
    if (isProcessingGenerationRef.current !== null) {
      if (!wasInFlightBlockedRef.current) {
        wasInFlightBlockedRef.current = true
        recordQueueTransition(workspaceGeneration, "message_queue_blocked", "in_flight")
      }
      pendingWorkGenerationRef.current = workspaceGeneration
      return
    }

    isProcessingGenerationRef.current = workspaceGeneration
    pendingWorkGenerationRef.current = null

    try {
      const drain = () =>
        runAccountOwnedWork(async (fence) => {
          if (workspaceGenerationRef.current !== workspaceGeneration) return
          await drainQueue(fence, getActiveDb())
        })
      if (navigator.locks) {
        const waitedFor = currentAccountFence()
        const drainHolding = async () => {
          if (waitedFor.isRetired()) {
            if (pendingWorkGenerationRef.current === workspaceGeneration) pendingWorkGenerationRef.current = null
            return
          }
          if (wasLockBlockedRef.current && workspaceGenerationRef.current === workspaceGeneration) {
            wasLockBlockedRef.current = false
            recordQueueTransition(workspaceGeneration, "message_queue_unblocked", "lock")
          }
          await drain()
        }
        await navigator.locks.request("threa-outbox", { ifAvailable: true }, async (lock) => {
          if (lock) return drainHolding()
          if (!wasLockBlockedRef.current) {
            wasLockBlockedRef.current = true
            recordQueueTransition(workspaceGeneration, "message_queue_blocked", "lock")
          }
          await navigator.locks.request("threa-outbox", drainHolding)
        })
      } else {
        await drain()
      }
    } finally {
      const ownsProcess = isProcessingGenerationRef.current === workspaceGeneration
      if (ownsProcess) isProcessingGenerationRef.current = null

      if (workspaceGenerationRef.current === workspaceGeneration) {
        if (wasInFlightBlockedRef.current) {
          wasInFlightBlockedRef.current = false
          recordQueueTransition(workspaceGeneration, "message_queue_unblocked", "in_flight")
        }

        if (pendingWorkGenerationRef.current === workspaceGeneration) {
          pendingWorkGenerationRef.current = null
          void processQueue()
        }
      } else if (ownsProcess && pendingWorkGenerationRef.current === workspaceGenerationRef.current) {
        pendingWorkGenerationRef.current = null
        processQueueRef.current()
      }
    }
  }, [drainQueue, recordQueueTransition, workspaceGeneration])

  processQueueRef.current = () => void processQueue()

  useEffect(() => {
    registerQueueNotify(() => void processQueue())
    return () => registerQueueNotify(null)
  }, [registerQueueNotify, processQueue])

  useEffect(() => {
    if (isConnected) {
      void processQueue()
    }
  }, [isConnected, processQueue])

  const queuedCommands = useLiveQuery(
    () => getActiveDb().pendingOperations.where("type").equals("dispatch_command").count(),
    [workspaceId]
  )
  const previousQueuedCommands = useRef(queuedCommands)
  useEffect(() => {
    const previous = previousQueuedCommands.current
    previousQueuedCommands.current = queuedCommands
    if (isConnected && previous !== undefined && queuedCommands !== undefined && queuedCommands < previous) {
      void processQueue()
    }
  }, [isConnected, processQueue, queuedCommands])
}
