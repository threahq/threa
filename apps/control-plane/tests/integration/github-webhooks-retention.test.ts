import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { GithubWebhookRetentionSweeper } from "../../src/features/github-webhooks"
import { setupTestDatabase } from "./setup"

const DAY_MS = 24 * 60 * 60 * 1000

async function insertDelivery(pool: Pool, guid: string, ageDays: number): Promise<void> {
  const createdAt = new Date(Date.now() - ageDays * DAY_MS)
  await pool.query(
    `INSERT INTO github_webhook_deliveries
       (id, delivery_guid, event_type, action, installation_id, repository_full_name, payload, matched_regions, status, created_at)
     VALUES ($1, $2, 'pull_request', 'synchronize', '1', 'acme/widgets', '{}'::jsonb, '{}', 'no_routes', $3)`,
    [`ghwd_${guid}`, guid, createdAt]
  )
}

async function guids(pool: Pool): Promise<string[]> {
  const result = await pool.query<{ delivery_guid: string }>(
    "SELECT delivery_guid FROM github_webhook_deliveries ORDER BY delivery_guid"
  )
  return result.rows.map((r) => r.delivery_guid)
}

describe("GithubWebhookRetentionSweeper.sweep", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("TRUNCATE github_webhook_deliveries")
  })

  test("drains a backlog larger than the batch size across multiple deletes", async () => {
    const expired = 23
    for (let i = 0; i < expired; i++) {
      await insertDelivery(pool, `expired-${String(i).padStart(3, "0")}`, 40)
    }
    await insertDelivery(pool, "keep", 1)

    // batchSize < backlog forces the loop to iterate; a single-batch delete would
    // leave (expired - batchSize) rows behind.
    const sweeper = new GithubWebhookRetentionSweeper({ pool, retentionDays: 30, batchSize: 5 })
    const deleted = await sweeper.sweep()

    expect(deleted).toBe(expired)
    expect(await guids(pool)).toEqual(["keep"])
  })
})
