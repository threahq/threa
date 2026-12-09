import { Dexie } from "dexie"
import type { ThreaDatabase, CachedSlot } from "@/db/database"
import type { Slot, StreamEvent } from "@threahq/types"
import { collectReferencedSlotKeys, normalizeSlotCarrier, type SlotCarrier } from "@/lib/slots"

interface SlotWriteBase {
  database: ThreaDatabase
  workspaceId: string
  streamId: string
  carrier: SlotCarrier
  cachedAt: number
}

export type SlotWriteParams =
  | (SlotWriteBase & { mode: "merge" })
  | (SlotWriteBase & {
      mode: "replace"
      windowEvents: ReadonlyArray<Pick<StreamEvent, "payload">>
    })

function preservesRicherExisting(existing: Slot, incoming: Slot): boolean {
  if (existing.state === "deleted" || existing.state === "missing") return incoming.state !== existing.state
  return existing.state === "ok" && (incoming.state === "private" || incoming.state === "truncated")
}

export async function writeSlotCarrier(params: SlotWriteParams): Promise<void> {
  const { database, workspaceId, streamId, carrier, cachedAt } = params
  const normalized = normalizeSlotCarrier(carrier)
  if (normalized === null) return
  const table = database.slots
  const slotKeys = Object.keys(normalized)

  const apply = async (): Promise<void> => {
    if (params.mode === "replace") {
      const referencedKeys = collectReferencedSlotKeys(params.windowEvents)
      if (referencedKeys.size > 0) {
        await table.bulkDelete([...referencedKeys].map((slotKey) => [workspaceId, streamId, slotKey]))
      }
      if (slotKeys.length === 0) return
      await table.bulkPut(
        slotKeys.map((slotKey) => ({
          workspaceId,
          streamId,
          slotKey,
          value: normalized[slotKey],
          _cachedAt: cachedAt,
        }))
      )
      return
    }

    if (slotKeys.length === 0) return
    const existingRows = await table.bulkGet(slotKeys.map((slotKey) => [workspaceId, streamId, slotKey]))
    const rows: CachedSlot[] = []
    for (let i = 0; i < slotKeys.length; i++) {
      const slotKey = slotKeys[i]
      const value = normalized[slotKey]
      const existing = existingRows[i]
      if (existing && preservesRicherExisting(existing.value, value)) continue
      rows.push({ workspaceId, streamId, slotKey, value, _cachedAt: cachedAt })
    }
    if (rows.length > 0) await table.bulkPut(rows)
  }

  if (Dexie.currentTransaction) return apply()
  return database.transaction("rw", table, apply)
}

export async function deleteStreamSlots(database: ThreaDatabase, workspaceId: string, streamId: string): Promise<void> {
  await database.slots.where("[workspaceId+streamId]").equals([workspaceId, streamId]).delete()
}

export async function deleteSlotsForStreams(
  database: ThreaDatabase,
  workspaceId: string,
  streamIds: readonly string[]
): Promise<void> {
  if (streamIds.length === 0) return
  await database.slots
    .where("[workspaceId+streamId]")
    .anyOf(streamIds.map((streamId) => [workspaceId, streamId]))
    .delete()
}
