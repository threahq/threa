import { getActiveDb, type ThreaDatabase } from "@/db"

export async function nextOptimisticSequence(
  workspaceId: string,
  streamId: string,
  now = Date.now(),
  database: ThreaDatabase = getActiveDb()
): Promise<string> {
  const latest = await database.events
    .where("[workspaceId+streamId+_sequenceNum]")
    .between([workspaceId, streamId, 0], [workspaceId, streamId, Number.MAX_SAFE_INTEGER], true, true)
    .reverse()
    .first()
  return Math.max(now, (latest?._sequenceNum ?? 0) + 1).toString()
}
