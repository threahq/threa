import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool, type PoolClient } from "pg"
import { QueueRepository, TokenPoolRepository } from "@threahq/backend-common"
import { setupTestDatabase, withTestTransaction } from "./setup"

async function findToken(client: PoolClient, id: string) {
  const result = await client.query<{ leased_until: Date }>("SELECT leased_until FROM queue_tokens WHERE id = $1", [id])
  return result.rows[0] ?? null
}

describe("TokenPoolRepository", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    // Clean up test data between tests
    await pool.query("DELETE FROM queue_messages WHERE workspace_id LIKE 'ws_test%'")
    await pool.query("DELETE FROM queue_tokens WHERE workspace_id LIKE 'ws_test%'")
  })

  describe("batchLeaseTokens", () => {
    test("should lease tokens for available (queue, workspace) pairs", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert messages for different (queue, workspace) pairs
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await QueueRepository.insert(client, {
          id: "queue_test2",
          queueName: "test.queue",
          workspaceId: "ws_test2",
          payload: { order: 2 },
          processAfter: now,
          insertedAt: now,
        })

        // Lease tokens
        const tokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_test",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(tokens.length).toBe(2)
        expect(tokens[0].queueName).toBe("test.queue")
        expect(tokens[0].leasedBy).toBe("ticker_test")
        expect(tokens[1].queueName).toBe("test.queue")
      })
    })

    test("should exclude pairs that already have active tokens", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        // Lease first batch
        const firstBatch = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_1",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(firstBatch.length).toBe(1)

        // Try to lease again (should skip pairs with active tokens)
        const secondBatch = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_2",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(secondBatch.length).toBe(0)
      })
    })

    test("should allow leasing after tokens expire", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        // Lease with expired token
        await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_1",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() - 1000), // Already expired
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        // Should be able to lease again
        const tokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_2",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(tokens.length).toBe(1)
      })
    })

    test("should prioritize earliest process_after (fairness)", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert messages with different process_after times
        // ws_test3 has earliest message
        await QueueRepository.insert(client, {
          id: "queue_test3",
          queueName: "test.queue",
          workspaceId: "ws_test3",
          payload: { order: 3 },
          processAfter: new Date(now.getTime() - 3000), // Oldest
          insertedAt: now,
        })

        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: new Date(now.getTime() - 1000), // Newest
          insertedAt: now,
        })

        await QueueRepository.insert(client, {
          id: "queue_test2",
          queueName: "test.queue",
          workspaceId: "ws_test2",
          payload: { order: 2 },
          processAfter: new Date(now.getTime() - 2000), // Middle
          insertedAt: now,
        })

        // Lease tokens
        const tokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_test",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(tokens.length).toBe(3)

        // Should be ordered by earliest process_after
        expect(tokens[0].workspaceId).toBe("ws_test3")
        expect(tokens[1].workspaceId).toBe("ws_test2")
        expect(tokens[2].workspaceId).toBe("ws_test1")
      })
    })

    test("fairness=none allows multiple concurrent tokens per (queue, workspace) pair", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Single workspace with 5 pending messages on the same queue.
        for (let i = 1; i <= 5; i++) {
          await QueueRepository.insert(client, {
            id: `queue_test_single_${i}`,
            queueName: "test.queue",
            workspaceId: "ws_test_single",
            payload: { order: i },
            processAfter: now,
            insertedAt: now,
          })
        }

        const tokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_test",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 3,
          queueNames: ["test.queue"],
          fairnessMode: "none",
        })

        // Under fairness=none the workspace can hold up to the requested
        // limit of concurrent tokens for the same queue (versus a single
        // token under workspace fairness).
        expect(tokens.length).toBe(3)
        for (const token of tokens) {
          expect(token.workspaceId).toBe("ws_test_single")
          expect(token.queueName).toBe("test.queue")
        }
      })
    })
  })

  describe("renewLease", () => {
    test("should fail to renew with wrong leasedBy", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert message and lease token
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        const tokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_1",
          leasedAt: now,
          leasedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 10,
          queueNames: ["test.queue"],
        })

        // Try to renew with different leasedBy
        const renewed = await TokenPoolRepository.renewLease(client, {
          tokenId: tokens[0].id,
          leasedBy: "ticker_2",
          leasedUntil: new Date(now.getTime() + 20000),
        })

        expect(renewed).toBe(false)
      })
    })
  })

  describe("deleteExpiredTokens", () => {
    test("should delete expired tokens", async () => {
      await withTestTransaction(pool, async (client) => {
        await client.query("DELETE FROM queue_tokens")

        const now = new Date()
        const pastTime = new Date(now.getTime() - 10000)

        // Insert messages
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test1",
          payload: { order: 1 },
          processAfter: pastTime,
          insertedAt: pastTime,
        })

        await QueueRepository.insert(client, {
          id: "queue_test2",
          queueName: "test.queue",
          workspaceId: "ws_test2",
          payload: { order: 2 },
          processAfter: pastTime,
          insertedAt: pastTime,
        })

        // Lease tokens at past time
        const allTokens = await TokenPoolRepository.batchLeaseTokens(client, {
          leasedBy: "ticker_test",
          leasedAt: pastTime,
          leasedUntil: new Date(pastTime.getTime() + 5000), // Expired relative to now
          now: pastTime,
          limit: 10,
          queueNames: ["test.queue"],
        })

        expect(allTokens.length).toBe(2)

        // Delete expired tokens
        const deleted = await TokenPoolRepository.deleteExpiredTokens(client, {
          now,
        })

        expect(deleted).toBe(2)

        // Verify all tokens deleted
        const token1 = await findToken(client, allTokens[0].id)
        const token2 = await findToken(client, allTokens[1].id)

        expect(token1).toBeNull()
        expect(token2).toBeNull()
      })
    })
  })
})
