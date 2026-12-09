import type { Table } from "dexie"
import type { CachedEvent } from "@/db/database"

export const EVENT_BULK_PUT_LIMIT = 49

type EventTable = Table<CachedEvent, [string, string]>

export async function putEventsBounded(table: EventTable, rows: CachedEvent[]): Promise<void> {
  if (rows.length === 0) return
  if (rows.length <= EVENT_BULK_PUT_LIMIT) {
    await table.bulkPut(rows)
    return
  }
  for (let start = 0; start < rows.length; start += EVENT_BULK_PUT_LIMIT) {
    await table.bulkPut(rows.slice(start, start + EVENT_BULK_PUT_LIMIT))
  }
}

export function isNoOpRewrite(existing: CachedEvent, candidate: CachedEvent): boolean {
  if (existing._status !== undefined) return false
  return (
    existing.streamId === candidate.streamId &&
    existing.workspaceId === candidate.workspaceId &&
    existing.sequence === candidate.sequence &&
    existing.broadcastSequence === candidate.broadcastSequence &&
    existing._clientId === candidate._clientId &&
    existing._sequenceNum === candidate._sequenceNum &&
    existing.eventType === candidate.eventType &&
    existing.actorId === candidate.actorId &&
    existing.actorType === candidate.actorType &&
    existing.createdAt === candidate.createdAt &&
    JSON.stringify(existing.payload) === JSON.stringify(candidate.payload)
  )
}

export function skipNoOpEventRewrites(
  existingById: Map<string, CachedEvent>,
  candidates: CachedEvent[]
): CachedEvent[] {
  return candidates.filter((candidate) => {
    const existing = existingById.get(candidate.id)
    return existing === undefined || !isNoOpRewrite(existing, candidate)
  })
}

let accountGeneration = 0

export function bumpAccountGeneration(): void {
  accountGeneration += 1
}

export function getAccountGeneration(): number {
  return accountGeneration
}
