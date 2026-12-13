import * as Y from "yjs"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { db, getActiveDb, sequenceToNum, type PendingStreamCreation, type ThreaDatabase } from "@/db"
import { runAccountOwnedWork, type AccountWorkFence } from "./account-fence"
import { promoteDraft, type DraftPromotionRequest, type DraftPromotionServices } from "./draft-promotion"
import type { CachedEvent, PendingMessage, PendingOperation } from "@/db/database"
import type { CommandFailedPayload, ScheduleMessageInput, ScheduledMessageView } from "@threahq/types"
import { ApiError, commandsApi, isPermanentApiError } from "@/api"
import { docsApi } from "@/api/docs"
import { deliverQueuedDocUpdate } from "@/lib/docs/doc-delivery"
import { dexieDocLocalCopies } from "@/lib/docs/doc-local-copy"
import { persistScheduledRows, removeScheduledRow, replaceLocalScheduledRow } from "@/hooks/use-scheduled"
import { executeDraftDelete, executeDraftResolve, executeDraftUpsert, type DraftsServiceLike } from "./draft-sync"
import { toast } from "sonner"
import { applyQueuedReaction, bumpLaterOptimisticAnchors, type ReactionDelta } from "./stream-sync"
import { newOperationStamp } from "./operation-stamp"
import { isReactionOperation, isShownReaction } from "./pending-reactions"
import { isPrivacyConfirmationError, surfacePrivacyConfirmToast } from "@/lib/share-privacy-toast"

function getRetryDelay(retryCount: number): number {
  if (retryCount <= 3) return 0
  if (retryCount <= 6) return 5_000
  if (retryCount <= 10) return 30_000
  return 120_000
}

const OPERATION_QUEUE_LOCK = "threa-operation-queue"

interface MessageServiceLike {
  update: (wid: string, mid: string, data: any) => Promise<any>
  delete: (wid: string, mid: string) => Promise<void>
}

interface ReactionServiceLike {
  add: (wid: string, mid: string, emoji: string) => Promise<void>
  remove: (wid: string, mid: string, emoji: string) => Promise<void>
}

interface ScheduledServiceLike {
  create: (workspaceId: string, input: ScheduleMessageInput) => Promise<ScheduledMessageView>
  delete: (workspaceId: string, id: string) => Promise<void>
  sendNow: (workspaceId: string, id: string) => Promise<ScheduledMessageView>
}

async function reconcileRejectedOperation(op: PendingOperation, database: ThreaDatabase): Promise<void> {
  switch (op.type) {
    case "schedule_message":
      await removeScheduledRow(op.payload.placeholderId as string, database)
      break
    case "send_scheduled_now":
    case "cancel_scheduled_message":
      await removeScheduledRow(op.payload.id as string, database)
      break
    case "doc_update":
      console.warn("doc update rejected", { docId: op.payload.docId })
      await database.docStates.delete([op.workspaceId, op.payload.docId as string])
      break
    case "add_reaction":
    case "remove_reaction": {
      const added = op.type === "add_reaction"
      toast.error(added ? "Couldn't add that reaction." : "Couldn't remove that reaction.")
      if (!isShownReaction(op)) break
      const { messageId, key, userId } = op.payload
      await applyQueuedReaction(op.workspaceId, { messageId, emoji: key, userId }, added ? "removed" : "added")
      break
    }
  }
}

function reactionScope(op: PendingOperation): { message: string; key: string | null } | null {
  if (!isReactionOperation(op)) return null
  const message = `${op.workspaceId}:${op.payload.messageId}`
  return { message, key: typeof op.payload.key === "string" ? `${message}:${op.payload.key}` : null }
}

function withoutHeldReactions(opsByCreatedAt: PendingOperation[]): PendingOperation[] {
  const pending = new Set<string>()
  return opsByCreatedAt.filter((op) => {
    const scope = reactionScope(op)
    if (scope === null) return true
    const held = pending.has(scope.message) || (scope.key !== null && pending.has(scope.key))
    pending.add(scope.key ?? scope.message)
    return !held
  })
}

export async function hasPendingReaction(workspaceId: string, messageId: string, key: string): Promise<boolean> {
  const message = `${workspaceId}:${messageId}`
  const count = await db.pendingOperations
    .where("workspaceId")
    .equals(workspaceId)
    .filter((op) => {
      const scope = reactionScope(op)
      return scope?.message === message && (scope.key === null || scope.key === `${message}:${key}`)
    })
    .count()
  return count > 0
}

export async function hasEarlierDraftCommand(
  database: ThreaDatabase,
  message: Pick<PendingMessage, "workspaceId" | "createdAt" | "streamId" | "draftId" | "promotedStreamId">
): Promise<boolean> {
  const streams = new Set<unknown>([message.streamId, message.draftId, message.promotedStreamId].filter(Boolean))
  const commands = await database.pendingOperations.where("type").equals("dispatch_command").toArray()
  return commands.some(
    ({ workspaceId, createdAt, payload }) =>
      workspaceId === message.workspaceId &&
      typeof payload.draftId === "string" &&
      createdAt < message.createdAt &&
      [payload.draftId, payload.streamId, payload.promotedStreamId].some((id) => streams.has(id))
  )
}

export async function enqueueReaction(
  workspaceId: string,
  change: ReactionDelta,
  payload: { messageId: string; emoji: string; key: string; streamId?: string; userId?: string }
): Promise<void> {
  await db.transaction("rw", [db.events, db.pendingOperations, db.conversationMessages], async () => {
    await enqueueOperation(workspaceId, change === "added" ? "add_reaction" : "remove_reaction", payload)
    const { streamId, messageId, key, userId } = payload
    if (streamId && userId) await applyQueuedReaction(workspaceId, { messageId, emoji: key, userId }, change)
  })
}

function askBlockedSchedule(op: PendingOperation, database: ThreaDatabase, kick: () => void): void {
  const dismiss = surfacePrivacyConfirmToast(`schedule-privacy-${op.id}`, {
    confirmLabel: "Schedule anyway",
    onConfirm: async () => {
      const input = { ...(op.payload.input as ScheduleMessageInput), confirmedPrivacyWarning: true }
      await database.pendingOperations.update(op.id, {
        payload: { ...op.payload, input },
        blockedOnPrivacy: undefined,
      })
      dismiss()
      kick()
    },
    onCancel: async () => {
      await database.pendingOperations.delete(op.id)
      await reconcileRejectedOperation(op, database)
      dismiss()
    },
  })
}

async function markCommandDispatchFailed(
  database: ThreaDatabase,
  workspaceId: string,
  optimisticEventId: string,
  error: Error
): Promise<void> {
  await database.transaction("rw", database.events, async () => {
    const dispatched = await database.events.get([workspaceId, optimisticEventId])
    if (!dispatched) return
    const failedSequence = (Number(dispatched.sequence) + 1).toString()
    const failedEvent: CachedEvent = {
      id: `${optimisticEventId}:failed`,
      workspaceId,
      streamId: dispatched.streamId,
      sequence: failedSequence,
      eventType: "command_failed",
      payload: {
        commandId: optimisticEventId,
        error: error.message,
      } satisfies CommandFailedPayload,
      actorId: dispatched.actorId,
      actorType: dispatched.actorType,
      createdAt: new Date().toISOString(),
      _sequenceNum: sequenceToNum(failedSequence),
      _anchorSequenceNum: dispatched._anchorSequenceNum,
      _status: "failed",
      _cachedAt: Date.now(),
    }
    await database.events.update([workspaceId, optimisticEventId], { _status: "failed" })
    await database.events.put(failedEvent)
  })
}

export async function enqueueOperation(
  workspaceId: string,
  type: PendingOperation["type"],
  payload: Record<string, unknown>
): Promise<void> {
  await db.pendingOperations.add({
    ...newOperationStamp(),
    workspaceId,
    type,
    payload,
    retryCount: 0,
  })
}

export async function enqueueDocUpdate(workspaceId: string, docId: string, update: string): Promise<void> {
  await db.transaction("rw", db.pendingOperations, async () => {
    const waiting = await db.pendingOperations
      .where("workspaceId")
      .equals(workspaceId)
      .filter((op) => op.type === "doc_update" && op.payload.docId === docId && op.startedAt === undefined)
      .first()
    if (waiting) {
      const merged = Y.mergeUpdates([base64ToBytes(waiting.payload.update as string), base64ToBytes(update)])
      await db.pendingOperations.update(waiting.id, { payload: { docId, update: bytesToBase64(merged) } })
      return
    }
    await db.pendingOperations.add({
      ...newOperationStamp(),
      workspaceId,
      type: "doc_update",
      payload: { docId, update },
      retryCount: 0,
    })
  })
}

export async function processOperationQueue(
  messageService: MessageServiceLike,
  reactionService: ReactionServiceLike,
  scheduledService: ScheduledServiceLike | undefined,
  draftsService: DraftsServiceLike | undefined,
  isOnline: () => boolean,
  kick: () => void,
  draftPromotion?: DraftPromotionServices
): Promise<number | null> {
  const database = getActiveDb()
  const processor = async (fence: AccountWorkFence) => {
    const promoteDraftFor =
      draftPromotion && ((request: DraftPromotionRequest) => promoteDraft(request, draftPromotion, database, fence))
    const now = Date.now()
    const skipped = new Set<string>()
    for (const blocked of await database.pendingOperations.filter((op) => op.blockedOnPrivacy === true).toArray()) {
      askBlockedSchedule(blocked, database, kick)
    }

    while (true) {
      if (!isOnline()) break
      if (fence.isRetired()) break

      const candidates = await database.pendingOperations.orderBy("createdAt").toArray()
      const next = withoutHeldReactions(candidates).find(
        (op) => !skipped.has(op.id) && op.blockedOnPrivacy !== true && (op.retryAfter ?? 0) <= now
      )
      if (!next) break

      try {
        const claimed = await database.pendingOperations.update(next.id, { startedAt: Date.now() })
        if (claimed === 0) continue
        const current = next.type === "doc_update" ? await database.pendingOperations.get(next.id) : next
        if (!current) continue
        await executeOperation(
          current,
          messageService,
          reactionService,
          scheduledService,
          draftsService,
          database,
          promoteDraftFor
        )
        if (fence.isRetired()) return
        await database.pendingOperations.delete(next.id)
      } catch (error) {
        if (fence.isRetired()) return
        if (next.type === "schedule_message" && isPrivacyConfirmationError(error)) {
          await database.pendingOperations.update(next.id, { blockedOnPrivacy: true })
          askBlockedSchedule(next, database, kick)
          skipped.add(next.id)
        } else if (isPermanentApiError(error) && !(next.type === "doc_update" && error.status === 401)) {
          const key = reactionScope(next)?.key ?? null
          await database.transaction("rw", database.pendingOperations, async () => {
            const rejected =
              key === null
                ? [next]
                : await database.pendingOperations.filter((op) => reactionScope(op)?.key === key).toArray()
            await database.pendingOperations.bulkDelete(rejected.map((op) => op.id))
          })
          await reconcileRejectedOperation(next, database)
        } else {
          const retryCount = next.retryCount + 1
          await database.pendingOperations.update(next.id, {
            retryCount,
            retryAfter: Date.now() + getRetryDelay(retryCount),
          })
          skipped.add(next.id)
        }
      }
    }
  }

  await runAccountOwnedWork(async (fence) => {
    if (navigator.locks) {
      await navigator.locks.request(OPERATION_QUEUE_LOCK, { ifAvailable: true }, async (lock) => {
        if (!lock) return
        await processor(fence)
      })
    } else {
      await processor(fence)
    }
  })

  if (!isOnline()) return null
  const remaining = withoutHeldReactions(await database.pendingOperations.orderBy("createdAt").toArray()).filter(
    (op) => op.blockedOnPrivacy !== true
  )
  if (remaining.length === 0) return null
  return remaining.reduce((next, operation) => Math.min(next, operation.retryAfter ?? Date.now()), Infinity)
}

async function executeOperation(
  op: PendingOperation,
  messageService: MessageServiceLike,
  reactionService: ReactionServiceLike,
  scheduledService: ScheduledServiceLike | undefined,
  draftsService: DraftsServiceLike | undefined,
  database: ThreaDatabase,
  promoteDraftFor: ((request: DraftPromotionRequest) => Promise<string | null>) | undefined
): Promise<void> {
  const { workspaceId, type, payload } = op

  switch (type) {
    case "edit_message":
      await messageService.update(workspaceId, payload.messageId as string, {
        contentJson: payload.contentJson as import("@threahq/types").JSONContent,
        ...(payload.confirmedPrivacyWarning === true && { confirmedPrivacyWarning: true }),
      })
      break

    case "delete_message":
      await messageService.delete(workspaceId, payload.messageId as string)
      break

    case "add_reaction":
      await reactionService.add(workspaceId, payload.messageId as string, payload.emoji as string)
      break

    case "remove_reaction":
      await reactionService.remove(workspaceId, payload.messageId as string, payload.emoji as string)
      break

    case "schedule_message": {
      if (!scheduledService) throw new Error("scheduledService is required to replay schedule_message ops")
      const placeholderId = payload.placeholderId as string
      const input = payload.input as ScheduleMessageInput
      const created = await scheduledService.create(workspaceId, input)
      await replaceLocalScheduledRow(placeholderId, created, database)
      break
    }

    case "cancel_scheduled_message": {
      if (!scheduledService) throw new Error("scheduledService is required to replay cancel_scheduled_message ops")
      await scheduledService.delete(workspaceId, payload.id as string)
      break
    }

    case "send_scheduled_now": {
      if (!scheduledService) throw new Error("scheduledService is required to replay send_scheduled_now ops")
      const sent = await scheduledService.sendNow(workspaceId, payload.id as string)
      await persistScheduledRows([sent], database)
      break
    }

    case "update_scheduled_message":
      throw new Error("update_scheduled_message replay is not implemented")

    case "dispatch_command": {
      const optimisticEventId = payload.optimisticEventId as string
      try {
        let streamId = payload.streamId as string
        if (payload.streamCreation) {
          if (!promoteDraftFor) throw new Error("draft promotion is required to replay dispatch_command for a draft")
          const { streamCreation, promotedStreamId, ...dispatch } = payload
          const realStreamId = await promoteDraftFor({
            workspaceId,
            draftStreamId: streamId,
            draftId: payload.draftId as string | undefined,
            creation: streamCreation as PendingStreamCreation,
            promotedStreamId: promotedStreamId as string | undefined,
            optimisticEventId,
            recordPromotion: (recorded) =>
              database.pendingOperations.update(op.id, { payload: { ...payload, promotedStreamId: recorded } }),
          })
          if (realStreamId === null) break
          await database.pendingOperations.update(op.id, { payload: { ...dispatch, streamId: realStreamId } })
          streamId = realStreamId
        }
        const result = await commandsApi.dispatch(workspaceId, {
          streamId,
          command: payload.command as string,
          clientCommandId: optimisticEventId,
          ...(payload.conversationId ? { conversationId: payload.conversationId as string } : {}),
        })
        if (!result.success) throw new ApiError(400, "COMMAND_DISPATCH_FAILED", result.error)
        await database.transaction("rw", [database.events, database.pendingOperations], async () => {
          const optimistic = await database.events.get([workspaceId, optimisticEventId])
          if (optimistic) {
            await bumpLaterOptimisticAnchors(
              workspaceId,
              optimistic.streamId,
              optimistic._sequenceNum,
              sequenceToNum(result.event.sequence),
              optimistic.id,
              database
            )
            await database.events.delete([workspaceId, optimisticEventId])
            await database.events.put({
              ...result.event,
              workspaceId,
              _sequenceNum: sequenceToNum(result.event.sequence),
              _cachedAt: Date.now(),
            })
          }
          await database.pendingOperations.delete(op.id)
        })
      } catch (error) {
        if (!isPermanentApiError(error)) throw error
        await markCommandDispatchFailed(database, workspaceId, optimisticEventId, error)
      }
      break
    }

    case "doc_update":
      await deliverQueuedDocUpdate({
        workspaceId,
        docId: payload.docId as string,
        update: payload.update as string,
        api: docsApi,
        localCopies: dexieDocLocalCopies(database),
      })
      break

    case "upsert_draft": {
      if (!draftsService) break
      const priorWriteIds = Array.isArray(payload.priorWriteIds)
        ? payload.priorWriteIds.filter((id): id is string => typeof id === "string")
        : []
      await executeDraftUpsert(
        workspaceId,
        payload.draftId as string,
        payload.writeId as string,
        draftsService,
        priorWriteIds,
        database
      )
      break
    }

    case "resolve_draft": {
      if (!draftsService) break
      const supersededWriteIds = Array.isArray(payload.supersededWriteIds)
        ? payload.supersededWriteIds.filter((id): id is string => typeof id === "string")
        : []
      await executeDraftResolve(
        workspaceId,
        payload.draftId as string,
        payload.expectedVersion as number,
        draftsService,
        supersededWriteIds
      )
      break
    }

    case "delete_draft": {
      if (!draftsService) break
      const supersededWriteIds = Array.isArray(payload.supersededWriteIds)
        ? payload.supersededWriteIds.filter((id): id is string => typeof id === "string")
        : []
      await executeDraftDelete(workspaceId, payload.draftId as string, draftsService, supersededWriteIds)
      break
    }
  }
}
