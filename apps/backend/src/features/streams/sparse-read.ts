import type { Querier } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { StreamEventRepository } from "./event-repository"
import { ReadStateRepository } from "./read-state-repository"
import { SparseReadRepository } from "./sparse-read-repository"
import { resolveInboxClearMode } from "./inbox-clear-mode"

export interface ReadStateSnapshot {
  streamId: string
  readMessageIds: string[]
  lastReadEventId: string | null
  lastReadSequence: string
  lastReadOrdinal: number
  markedMessageIds?: string[]
}

export interface ApplySparseReadParams {
  workspaceId: string
  streamId: string
  memberId: string
  messageIds: string[]
}

async function resolveWatermarkSequence(
  db: Querier,
  workspaceId: string,
  streamId: string,
  eventId: string | null
): Promise<bigint> {
  if (!eventId) return 0n
  const pos = await StreamEventRepository.getMessageOrdinalForEvent(db, workspaceId, streamId, eventId)
  return pos ? pos.sequence : 0n
}

async function watermarkSeed(
  db: Querier,
  workspaceId: string,
  streamId: string,
  userId: string
): Promise<string | null> {
  const readState = await ReadStateRepository.ensureForUpdate(db, workspaceId, streamId, userId)
  return readState ? readState.lastReadEventId : null
}

async function ordinalFor(db: Querier, workspaceId: string, streamId: string, sequence: bigint): Promise<number> {
  return sequence > 0n ? StreamEventRepository.countMessagesThrough(db, workspaceId, streamId, sequence) : 0
}

export async function applySparseRead(db: Querier, params: ApplySparseReadParams): Promise<ReadStateSnapshot> {
  const { workspaceId, streamId, memberId } = params

  await SparseReadRepository.insertReads(db, {
    workspaceId,
    streamId,
    memberId,
    messageIds: params.messageIds,
  })

  let watermarkEventId = await watermarkSeed(db, workspaceId, streamId, memberId)
  let watermarkSeq = await resolveWatermarkSequence(db, workspaceId, streamId, watermarkEventId)

  if (watermarkSeq > 0n) {
    await SparseReadRepository.pruneAtOrBelow(db, workspaceId, streamId, memberId, watermarkSeq)
  }

  const seedEventId = watermarkEventId
  const target = await SparseReadRepository.findCompactionTarget(db, workspaceId, streamId, memberId, watermarkSeq)
  if (target) {
    watermarkEventId = target.eventId
    watermarkSeq = target.sequence
  }
  const deletedRun = await SparseReadRepository.findTrailingDeletedRunEnd(db, workspaceId, streamId, watermarkSeq)
  if (deletedRun) {
    watermarkEventId = deletedRun.eventId
    watermarkSeq = deletedRun.sequence
  }
  if (watermarkEventId !== seedEventId) {
    if (watermarkEventId) {
      const inboxClearMode = await resolveInboxClearMode(db, workspaceId, streamId, memberId)
      const { held } = await ReadStateRepository.advance(db, workspaceId, streamId, memberId, watermarkEventId, {
        holdInInbox: inboxClearMode !== "read",
      })
      if (held) {
        await OutboxRepository.insert(db, "stream:inbox_updated", {
          workspaceId,
          authorId: memberId,
          streamIds: [streamId],
          held: true,
        })
      }
    }
    await SparseReadRepository.pruneAtOrBelow(db, workspaceId, streamId, memberId, watermarkSeq)
  }

  const lastReadOrdinal = await ordinalFor(db, workspaceId, streamId, watermarkSeq)
  const overlay = await SparseReadRepository.listOverlayIds(db, workspaceId, streamId, memberId)

  const snapshot: ReadStateSnapshot = {
    streamId,
    readMessageIds: overlay,
    lastReadEventId: watermarkEventId,
    lastReadSequence: watermarkSeq.toString(),
    lastReadOrdinal,
    markedMessageIds: params.messageIds,
  }

  await OutboxRepository.insert(db, "stream:read_messages", {
    workspaceId,
    authorId: memberId,
    streamId,
    readMessageIds: overlay,
    lastReadEventId: watermarkEventId,
    lastReadSequence: watermarkSeq.toString(),
    lastReadOrdinal,
    markedMessageIds: params.messageIds,
  })

  return snapshot
}

export async function applySparseUnread(db: Querier, params: ApplySparseReadParams): Promise<ReadStateSnapshot> {
  const { workspaceId, streamId, memberId, messageIds } = params

  await SparseReadRepository.deleteReads(db, workspaceId, streamId, memberId, messageIds)

  const earliest = await StreamEventRepository.findEarliestMessageEvent(db, workspaceId, streamId, messageIds)
  const watermarkEventId = await watermarkSeed(db, workspaceId, streamId, memberId)
  const watermarkSeq = await resolveWatermarkSequence(db, workspaceId, streamId, watermarkEventId)

  if (earliest && watermarkSeq >= earliest.sequence) {
    const previous = await StreamEventRepository.findPreviousMessageEvent(db, workspaceId, streamId, earliest.sequence)
    const newWatermarkEventId = previous?.id ?? null
    const newWatermarkSeq = previous?.sequence ?? 0n
    await ReadStateRepository.set(db, workspaceId, streamId, memberId, newWatermarkEventId)

    const lastReadOrdinal = await ordinalFor(db, workspaceId, streamId, newWatermarkSeq)
    const overlay = await SparseReadRepository.listOverlayIds(db, workspaceId, streamId, memberId)

    const snapshot: ReadStateSnapshot = {
      streamId,
      readMessageIds: overlay,
      lastReadEventId: newWatermarkEventId,
      lastReadSequence: newWatermarkSeq.toString(),
      lastReadOrdinal,
    }

    await OutboxRepository.insert(db, "stream:read_set", {
      workspaceId,
      authorId: memberId,
      streamId,
      lastReadEventId: newWatermarkEventId,
      lastReadSequence: newWatermarkSeq.toString(),
      lastReadOrdinal,
      readMessageIds: overlay,
    })

    return snapshot
  }

  const lastReadOrdinal = await ordinalFor(db, workspaceId, streamId, watermarkSeq)
  const overlay = await SparseReadRepository.listOverlayIds(db, workspaceId, streamId, memberId)

  const snapshot: ReadStateSnapshot = {
    streamId,
    readMessageIds: overlay,
    lastReadEventId: watermarkEventId,
    lastReadSequence: watermarkSeq.toString(),
    lastReadOrdinal,
  }

  await OutboxRepository.insert(db, "stream:read_messages", {
    workspaceId,
    authorId: memberId,
    streamId,
    readMessageIds: overlay,
    lastReadEventId: watermarkEventId,
    lastReadSequence: watermarkSeq.toString(),
    lastReadOrdinal,
  })

  return snapshot
}
