import type { Pool } from "pg"
import type { Server } from "socket.io"
import type { SharedMessageRef } from "@threahq/types"
import { isOutboxEventType, type OutboxEvent } from "../../../lib/outbox"
import { collectSharedMessageRefs, hydrateSharedMessageRefsForRoom, toDualSlotMaps } from "./hydration"
import { SharedMessageRepository } from "./repository"
import { MessageRepository } from "../repository"
import { E2eStreamsRepository } from "../../e2e-streams"

export const POINTER_INVALIDATED_EVENT = "pointer:invalidated"

function extractMessageIdsForInvalidation(event: OutboxEvent): string[] {
  if (isOutboxEventType(event, "message:edited")) {
    const inner = event.payload.event?.payload as { messageId?: string } | undefined
    return inner?.messageId ? [inner.messageId] : []
  }
  if (isOutboxEventType(event, "message:deleted")) {
    return event.payload.messageId ? [event.payload.messageId] : []
  }
  if (isOutboxEventType(event, "messages:moved")) {
    return event.payload.movedMessageIds
  }
  if (isOutboxEventType(event, "message:shares_granted")) {
    return event.payload.sourceMessageIds
  }
  return []
}

function addTo(index: Map<string, Set<string>>, key: string, value: string): void {
  const existing = index.get(key)
  if (existing) existing.add(value)
  else index.set(key, new Set([value]))
}

export async function invalidatePointersForEvent(event: OutboxEvent, db: Pool, io: Server): Promise<void> {
  const sourceMessageIds = extractMessageIdsForInvalidation(event)
  if (sourceMessageIds.length === 0) return

  const { workspaceId, streamId } = event.payload as { workspaceId: string; streamId: string }

  if (await E2eStreamsRepository.isE2eStream(db, workspaceId, streamId)) return

  const sourceShares = await SharedMessageRepository.listBySourceMessageIds(db, workspaceId, sourceMessageIds)
  const shares = isOutboxEventType(event, "message:shares_granted")
    ? sourceShares.filter((share) => share.shareMessageId === event.payload.messageId)
    : sourceShares
  if (shares.length === 0) return

  const sourcesByTarget = new Map<string, Set<string>>()
  const shareMessagesByTarget = new Map<string, Set<string>>()
  for (const share of shares) {
    addTo(sourcesByTarget, share.targetStreamId, share.sourceMessageId)
    addTo(shareMessagesByTarget, share.targetStreamId, share.shareMessageId)
  }

  const shareMessages = await MessageRepository.findByIds(db, workspaceId, [
    ...new Set(shares.map((share) => share.shareMessageId)),
  ])

  const refsByTarget = new Map<string, Map<string, SharedMessageRef>>()
  for (const [targetStreamId, shareMessageIds] of shareMessagesByTarget) {
    const invalidatedSources = sourcesByTarget.get(targetStreamId) ?? new Set<string>()
    const carried = new Map<string, SharedMessageRef>()
    for (const shareMessageId of shareMessageIds) {
      collectSharedMessageRefs(shareMessages.get(shareMessageId)?.contentJson, carried)
    }
    const refs = new Map<string, SharedMessageRef>()
    for (const [key, ref] of carried) {
      if (invalidatedSources.has(ref.messageId)) refs.set(key, ref)
    }
    refsByTarget.set(targetStreamId, refs)
  }

  const hydratedByTarget = await Promise.all(
    [...sourcesByTarget.entries()].map(async ([targetStreamId, sources]) => ({
      targetStreamId,
      sources,
      dual: toDualSlotMaps(
        await hydrateSharedMessageRefsForRoom(
          db,
          workspaceId,
          targetStreamId,
          (refsByTarget.get(targetStreamId) ?? new Map()).values()
        )
      ),
    }))
  )
  for (const { targetStreamId, sources, dual } of hydratedByTarget) {
    for (const sourceMessageId of sources) {
      io.to(`ws:${workspaceId}:stream:${targetStreamId}`).emit(POINTER_INVALIDATED_EVENT, {
        workspaceId,
        targetStreamId,
        sourceMessageId,
        slots: dual.slots,
        sharedMessages: dual.sharedMessages,
      })
    }
  }
}
