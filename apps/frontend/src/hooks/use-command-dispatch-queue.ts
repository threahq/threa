import { useCallback, useMemo } from "react"
import { useLiveQuery } from "dexie-react-hooks"
import { useUser } from "@/auth"
import { usePendingMessages } from "@/contexts"
import { db, sequenceToNum } from "@/db"
import { getPromotedStreamId } from "@/lib/draft-promotions"
import { enqueueOperation } from "@/sync/operation-queue"
import { draftScratchpadCreation, isScratchpadDraftId } from "./use-stream-or-draft"
import { getLatestPersistedSequence } from "@/sync/stream-sync"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import { AuthorTypes, CommandKinds, type StreamEvent } from "@threahq/types"
import { nextOptimisticSequence } from "@/lib/optimistic-sequence"

export async function cancelCommandDispatch(
  workspaceId: string,
  streamId: string,
  commandId: string
): Promise<boolean> {
  return db.transaction("rw", [db.events, db.pendingOperations], async () => {
    const operations = (await db.pendingOperations.where("type").equals("dispatch_command").toArray()).filter(
      (operation) => operation.workspaceId === workspaceId && operation.payload.optimisticEventId === commandId
    )
    if (operations.some((operation) => operation.startedAt != null)) return false

    const dispatched = await db.events.get([workspaceId, commandId])
    if (dispatched?.streamId !== streamId) return false

    await db.pendingOperations.bulkDelete(operations.map((operation) => operation.id))
    const eventIds = [commandId, `${commandId}:failed`]
    const events = await db.events.bulkGet(eventIds.map((id) => [workspaceId, id]))
    await db.events.bulkDelete(
      eventIds.filter((_, index) => events[index]?.streamId === streamId).map((id) => [workspaceId, id])
    )
    return true
  })
}

export function useCommandDispatchCancellation(
  workspaceId: string,
  streamId: string,
  commandId: string,
  localStatus: string | undefined
) {
  const operation = useLiveQuery(
    async () =>
      (await db.pendingOperations
        .where("type")
        .equals("dispatch_command")
        .filter(
          (candidate) => candidate.workspaceId === workspaceId && candidate.payload.optimisticEventId === commandId
        )
        .first()) ?? null,
    [commandId, workspaceId],
    undefined
  )
  const canCancel =
    localStatus === "failed" || (localStatus === "pending" && operation != null && operation.startedAt == null)
  const { revokeOptimisticEvent } = usePendingMessages()
  const cancel = useCallback(async () => {
    const cancelled = await cancelCommandDispatch(workspaceId, streamId, commandId)
    if (cancelled) revokeOptimisticEvent(commandId)
    return cancelled
  }, [commandId, revokeOptimisticEvent, streamId, workspaceId])
  return { canCancel, cancel }
}

function parseCommandArgs(commandMarkdown: string): string {
  const trimmed = commandMarkdown.trim()
  const withoutSlash = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed
  const firstSpace = withoutSlash.search(/\s/)
  if (firstSpace === -1) return ""
  return withoutSlash.slice(firstSpace).trim()
}

export function useCommandDispatchQueue(
  workspaceId: string,
  hostStreamId: string,
  { publishToTimeline }: { publishToTimeline: boolean }
) {
  const user = useUser()
  const syncEngine = useOptionalSyncEngine()
  const { publishOptimisticEvent, revokeOptimisticEvent } = usePendingMessages()
  const idbUsers = useWorkspaceUsers(workspaceId)
  const currentUserId = useMemo(
    () => idbUsers.find((u) => u.workosUserId === user?.id)?.id ?? null,
    [idbUsers, user?.id]
  )

  const queueCommand = useCallback(
    async (params: { commandMarkdown: string; commandName: string; conversationId?: string }): Promise<string> => {
      if (!currentUserId) {
        throw new Error("Cannot dispatch command: user identity not resolved yet")
      }

      const promotedStreamId = getPromotedStreamId(workspaceId, hostStreamId)
      const streamId = promotedStreamId ?? hostStreamId
      const createsScratchpad = !promotedStreamId && isScratchpadDraftId(hostStreamId)
      const optimisticEventId = `temp_cmd_${Date.now()}_${Math.random().toString(36).slice(2)}`
      const now = new Date().toISOString()
      const optimisticEvent: Omit<StreamEvent, "sequence"> = {
        id: optimisticEventId,
        streamId,
        eventType: "command_dispatched",
        payload: {
          commandId: optimisticEventId,
          name: params.commandName,
          args: parseCommandArgs(params.commandMarkdown),
          status: "dispatched",
          ...(params.conversationId && { conversationId: params.conversationId }),
          executionKind: CommandKinds.BOT_RUNTIME,
        },
        actorId: currentUserId,
        actorType: AuthorTypes.USER,
        createdAt: now,
      }

      const publishedSequence = Date.now().toString()
      if (publishToTimeline) {
        publishOptimisticEvent({
          ...optimisticEvent,
          workspaceId,
          sequence: publishedSequence,
          _sequenceNum: sequenceToNum(publishedSequence),
          _status: "pending",
          _cachedAt: Date.now(),
        })
      }

      try {
        const draftCreation = createsScratchpad
          ? { draftId: streamId, streamCreation: await draftScratchpadCreation(streamId) }
          : {}
        await db.transaction("rw", [db.events, db.pendingOperations], async () => {
          const [anchorSequence, optimisticSequence] = await Promise.all([
            getLatestPersistedSequence(workspaceId, streamId),
            nextOptimisticSequence(workspaceId, streamId),
          ])
          await db.events.add({
            ...optimisticEvent,
            workspaceId,
            sequence: optimisticSequence,
            _sequenceNum: sequenceToNum(optimisticSequence),
            ...(anchorSequence != null && { _anchorSequenceNum: sequenceToNum(anchorSequence) }),
            _status: "pending",
            _cachedAt: Date.now(),
          })
          await enqueueOperation(workspaceId, "dispatch_command", {
            streamId,
            command: params.commandMarkdown,
            optimisticEventId,
            ...(params.conversationId && { conversationId: params.conversationId }),
            ...draftCreation,
          })
        })
      } catch (err) {
        revokeOptimisticEvent(optimisticEventId)
        throw err
      }

      syncEngine?.kickOperationQueue()
      return optimisticEventId
    },
    [
      currentUserId,
      hostStreamId,
      publishOptimisticEvent,
      publishToTimeline,
      revokeOptimisticEvent,
      syncEngine,
      workspaceId,
    ]
  )

  return { queueCommand }
}
