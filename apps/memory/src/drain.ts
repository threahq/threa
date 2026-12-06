import type { Pool } from "pg"
import { sql } from "@threahq/backend-common"
import type { MemoServiceLike } from "@threahq/memory"

const IDLE_POLL_MS = 50

interface PendingItemRow {
  id: string
  workspace_id: string
  stream_id: string
  failed_attempts: number
}

interface PendingItem {
  workspaceId: string
  streamId: string
  failedAttempts: number
}

/**
 * Runs the pipeline to rest: outbox listeners caught up, pipeline queues empty, then a memo batch run by hand for
 * every stream with pending items, skipping the batch check's quiet and cap gates, repeated while a round moves an
 * item. Throws, naming the items, when a round leaves pending items it could not move.
 */
export function createDrain(deps: {
  pool: Pool
  listenerIds: string[]
  queueNames: string[]
  memoService: Pick<MemoServiceLike, "processBatch">
}): (options?: { timeoutMs?: number }) => Promise<void> {
  const { pool, listenerIds, queueNames, memoService } = deps

  // One statement reads one snapshot, so work handed from the outbox to the queue is always visible on one side.
  const isIdle = async (): Promise<boolean> => {
    // eslint-disable-next-line threa/workspace-scoped-sql -- drain waits for the whole pipeline, every workspace's jobs
    const result = await pool.query<{ busy: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1 FROM outbox_listeners l JOIN outbox o ON o.id > l.last_processed_id
        WHERE l.listener_id = ANY(${listenerIds}) AND NOT l.processed_ids ? o.id::text
      ) OR EXISTS (
        SELECT 1 FROM queue_messages q
        WHERE q.queue_name = ANY(${queueNames})
          AND q.completed_at IS NULL AND q.cancelled_at IS NULL AND q.dlq_at IS NULL
      ) AS busy
    `)
    return !result.rows[0]!.busy
  }

  const pendingItems = async (): Promise<Map<string, PendingItem>> => {
    // eslint-disable-next-line threa/workspace-scoped-sql -- drain runs every workspace's batches, so it reads all their items
    const result = await pool.query<PendingItemRow>(sql`
      SELECT id, workspace_id, stream_id, failed_attempts FROM memo_pending_items WHERE processed_at IS NULL
    `)
    return new Map(
      result.rows.map((row) => [
        row.id,
        { workspaceId: row.workspace_id, streamId: row.stream_id, failedAttempts: row.failed_attempts },
      ])
    )
  }

  return async ({ timeoutMs = 60_000 } = {}) => {
    const deadline = Date.now() + timeoutMs
    const waitIdle = async () => {
      while (!(await isIdle())) {
        if (Date.now() > deadline) throw new Error(`Memory pipeline still busy after ${timeoutMs}ms`)
        await Bun.sleep(IDLE_POLL_MS)
      }
    }
    for (;;) {
      await waitIdle()
      const before = await pendingItems()
      if (before.size === 0) return
      const streams = new Map([...before.values()].map((item) => [`${item.workspaceId}/${item.streamId}`, item]))
      for (const { workspaceId, streamId } of streams.values()) await memoService.processBatch(workspaceId, streamId)
      await waitIdle()
      const after = await pendingItems()
      const moved =
        [...before].some(([id, item]) => after.get(id)?.failedAttempts !== item.failedAttempts) ||
        [...after.keys()].some((id) => !before.has(id))
      if (!moved) {
        const stuck = [...after].map(([id, item]) => `${id} (${item.workspaceId}/${item.streamId})`)
        throw new Error(`Memory pipeline left ${after.size} memo items pending: ${stuck.join(", ")}`)
      }
    }
  }
}
