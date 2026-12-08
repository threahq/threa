import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { ulid } from "ulid"
import { createBackfillChunkWorker, registerBackfill } from "@threahq/backend-common"
import { workspaceId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"

describe("Queue infrastructure workspace scope (INV-8)", () => {
  let pool: Pool

  const suffix = ulid().toLowerCase()
  const backfillName = `test_queue_infra_scope_${suffix}`
  const processedPerChunk = 7

  async function seedRun(wid: string, totalChunks = 1) {
    const id = `bfrun_${ulid()}`
    await pool.query(
      `INSERT INTO backfill_runs (id, backfill_name, workspace_id, status, total_chunks) VALUES ($1, $2, $3, 'processing', $4)`,
      [id, backfillName, wid, totalChunks]
    )
    return id
  }

  async function runState(id: string) {
    const result = await pool.query(
      `SELECT status, chunks_completed, items_processed, completed_at IS NOT NULL AS completed FROM backfill_runs WHERE id = $1`,
      [id]
    )
    return result.rows[0]
  }

  async function runChunk(jobWorkspaceId: string, runId: string) {
    const handler = createBackfillChunkWorker({ pool })
    await handler({
      id: "job_scope_test",
      name: "backfill.chunk",
      data: { workspaceId: jobWorkspaceId, backfillName, runId, chunkIndex: 0, chunk: {} },
    })
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    registerBackfill({
      name: backfillName,
      plan: async () => [],
      processChunk: async () => ({ processed: processedPerChunk }),
    })
  })

  afterAll(async () => {
    await pool.query(
      `DELETE FROM backfill_chunks WHERE run_id IN (SELECT id FROM backfill_runs WHERE backfill_name = $1)`,
      [backfillName]
    )
    await pool.query(`DELETE FROM backfill_runs WHERE backfill_name = $1`, [backfillName])
    await pool.end()
  })

  describe("backfill chunk worker", () => {
    test("should reject and record nothing when the job carries another workspace's id for a run", async () => {
      const owner = workspaceId()
      const other = workspaceId()
      const runA = await seedRun(owner)
      const runB = await seedRun(other)

      await expect(runChunk(other, runA)).rejects.toThrow(`Backfill run ${runA} not found in workspace ${other}`)

      const chunks = await pool.query(`SELECT run_id FROM backfill_chunks WHERE run_id = ANY($1)`, [[runA, runB]])
      expect({ a: await runState(runA), b: await runState(runB), chunks: chunks.rows }).toEqual({
        a: { status: "processing", chunks_completed: 0, items_processed: 0, completed: false },
        b: { status: "processing", chunks_completed: 0, items_processed: 0, completed: false },
        chunks: [],
      })
    })

    test("should advance run counters once when the same chunk job is delivered twice", async () => {
      const owner = workspaceId()
      const run = await seedRun(owner, 2)

      await runChunk(owner, run)
      await runChunk(owner, run)

      expect(await runState(run)).toEqual({
        status: "processing",
        chunks_completed: 1,
        items_processed: processedPerChunk,
        completed: false,
      })
    })
  })
})
