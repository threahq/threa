import { useLiveQuery } from "dexie-react-hooks"
import { db } from "@/db"
import type { SlotMap } from "@threahq/types"

export function useStreamSlots(workspaceId: string, streamId: string | undefined | null): SlotMap | undefined {
  const result = useLiveQuery(async () => {
    if (!streamId) return null
    const rows = await db.slots.where("[workspaceId+streamId]").equals([workspaceId, streamId]).toArray()
    const map: SlotMap = {}
    for (const row of rows) map[row.slotKey] = row.value
    return { forWorkspaceId: workspaceId, forStreamId: streamId, map }
  }, [workspaceId, streamId])

  if (!streamId) return undefined
  if (!result || result.forWorkspaceId !== workspaceId || result.forStreamId !== streamId) return undefined
  return result.map
}
