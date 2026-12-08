import type { Pool } from "pg"
import { sql, withTransaction } from "../db/index"
import { logger } from "../logger"
import type { JobHandler } from "../queue/job"
import { getBackfill } from "./registry"

/**
 * Generic backfill chunk job. Carries one chunk descriptor produced by the
 * plan worker. `chunk` is opaque definition-specific data handed to the named
 * backfill's `processChunk`. `runId`/`chunkIndex` key the `backfill_chunks`
 * row used for exactly-once accounting on redelivery.
 */
export interface BackfillChunkJobData {
  workspaceId: string
  backfillName: string
  runId: string
  chunkIndex: number
  chunk: unknown
}

export interface BackfillChunkWorkerDeps {
  pool: Pool
}

/**
 * Processes one backfill chunk via the named definition's `processChunk`, then
 * records it against `backfill_chunks` for exactly-once accounting.
 *
 * `processChunk` is idempotent, so re-running it on redelivery is safe. The
 * run counters advance only when the `backfill_chunks` INSERT actually inserts
 * (rowCount === 1) — a redelivered chunk whose row already exists is a no-op
 * for the counters, so totals never double-count.
 */
export function createBackfillChunkWorker(deps: BackfillChunkWorkerDeps): JobHandler<BackfillChunkJobData> {
  const { pool } = deps

  return async (job) => {
    const { workspaceId, backfillName, runId, chunkIndex, chunk } = job.data
    const def = getBackfill(backfillName)
    if (!def) {
      throw new Error(`Unknown backfill: ${backfillName}`)
    }

    const { processed } = await def.processChunk({ pool }, workspaceId, chunk)

    await withTransaction(pool, async (client) => {
      const insertResult = await client.query(
        sql`
          INSERT INTO backfill_chunks (run_id, chunk_index, processed)
          VALUES (${runId}, ${chunkIndex}, ${processed})
          ON CONFLICT DO NOTHING
        `
      )

      if ((insertResult.rowCount ?? 0) !== 1) {
        return
      }

      const updateResult = await client.query(
        sql`
          UPDATE backfill_runs
          SET
            chunks_completed = chunks_completed + 1,
            items_processed = items_processed + ${processed},
            status = CASE WHEN chunks_completed + 1 >= total_chunks THEN 'completed' ELSE status END,
            completed_at = CASE WHEN chunks_completed + 1 >= total_chunks THEN now() ELSE completed_at END,
            updated_at = now()
          WHERE id = ${runId}
            AND workspace_id = ${workspaceId}
        `
      )

      if ((updateResult.rowCount ?? 0) !== 1) {
        throw new Error(`Backfill run ${runId} not found in workspace ${workspaceId}`)
      }
    })

    logger.info({ jobId: job.id, backfillName, workspaceId, runId, chunkIndex, processed }, "Backfill chunk processed")
  }
}
