import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { QueueRepository } from "@threahq/backend-common"
import { setupTestDatabase, withTestTransaction } from "./setup"

describe("QueueRepository", () => {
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

  async function claimNext(
    client: any,
    params: {
      queueName: string
      workspaceId: string
      claimedBy: string
      claimedAt: Date
      claimedUntil: Date
      now: Date
    }
  ) {
    const claimed = await QueueRepository.batchClaimMessages(client, { ...params, limit: 1 })
    return claimed[0] ?? null
  }

  async function renewClaim(client: any, params: { messageId: string; claimedBy: string; claimedUntil: Date }) {
    const renewed = await QueueRepository.batchRenewClaims(client, {
      messageIds: [params.messageId],
      claimedBy: params.claimedBy,
      claimedUntil: params.claimedUntil,
    })
    return renewed === 1
  }

  describe("claimNext", () => {
    test("should claim next available message", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert two messages
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await QueueRepository.insert(client, {
          id: "queue_test2",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 2 },
          processAfter: new Date(now.getTime() + 1000),
          insertedAt: now,
        })

        // Claim next (should get first one)
        const claimed = await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        expect(claimed).toMatchObject({ id: "queue_test1", claimedBy: "worker_test", claimedCount: 1 })
      })
    })

    test("should skip messages not ready yet (processAfter > now)", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert message scheduled for future
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: new Date(now.getTime() + 60000), // 1 minute future
          insertedAt: now,
        })

        const claimed = await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        expect(claimed).toBeNull()
      })
    })

    test("should skip messages with active claims", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert and claim a message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        const firstClaim = await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_1",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        expect(firstClaim).not.toBeNull()

        // Try to claim again (should skip claimed message)
        const secondClaim = await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_2",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        expect(secondClaim).toBeNull()
      })
    })

    test("should reclaim messages with expired claims", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        // Claim with expired claimedUntil
        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_1",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() - 1000), // Already expired
          now,
        })

        // Should be able to reclaim
        const reclaimed = await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_2",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        expect(reclaimed).toMatchObject({ id: "queue_test1", claimedBy: "worker_2", claimedCount: 2 })
      })
    })
  })

  describe("renewClaim", () => {
    test("should renew claim for active message", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert and claim message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Renew claim
        const renewed = await renewClaim(client, {
          messageId: "queue_test1",
          claimedBy: "worker_test",
          claimedUntil: new Date(now.getTime() + 20000),
        })

        expect(renewed).toBe(true)

        // Verify claim was extended
        const message = await QueueRepository.getById(client, "queue_test1")
        expect(message!.claimedUntil).toEqual(new Date(now.getTime() + 20000))
      })
    })

    test("should keep a handler-extended claim when a heartbeat renews with an earlier deadline", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })
        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10_000),
          now,
        })
        const extended = await renewClaim(client, {
          messageId: "queue_test1",
          claimedBy: "worker_test",
          claimedUntil: new Date(now.getTime() + 600_000),
        })

        const heartbeat = await renewClaim(client, {
          messageId: "queue_test1",
          claimedBy: "worker_test",
          claimedUntil: new Date(now.getTime() + 20_000),
        })

        const message = await QueueRepository.getById(client, "queue_test1")
        expect({ extended, heartbeat, claimedUntil: message!.claimedUntil }).toEqual({
          extended: true,
          heartbeat: true,
          claimedUntil: new Date(now.getTime() + 600_000),
        })
      })
    })
  })

  describe("complete", () => {
    test("should throw if wrong claimedBy", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert and claim message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_1",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Try to complete with different worker
        await expect(
          QueueRepository.complete(client, {
            messageId: "queue_test1",
            claimedBy: "worker_2",
            completedAt: now,
          })
        ).rejects.toThrow()
      })
    })
  })

  describe("lockClaim", () => {
    test("should lock only for the current claim generation, even when a worker id is reused, and never once finished", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: {},
          processAfter: now,
          insertedAt: now,
        })
        const claim = (claimedUntil: Date, at: Date) =>
          claimNext(client, {
            queueName: "test.queue",
            workspaceId: "ws_test",
            claimedBy: "worker_reused",
            claimedAt: at,
            claimedUntil,
            now: at,
          })
        const first = await claim(new Date(now.getTime() + 1), now)
        const later = new Date(now.getTime() + 10)
        const second = await claim(new Date(later.getTime() + 10_000), later)
        const lock = (claimedBy: string, claimedCount: number) =>
          QueueRepository.lockClaim(client, { messageId: "queue_test1", claimedBy, claimedCount })

        const observed = {
          counts: [first!.claimedCount, second!.claimedCount],
          staleGeneration: await lock("worker_reused", 1),
          current: await lock("worker_reused", 2),
          otherWorker: await lock("worker_other", 2),
        }
        await QueueRepository.complete(client, {
          messageId: "queue_test1",
          claimedBy: "worker_reused",
          completedAt: later,
        })

        expect({ ...observed, afterComplete: await lock("worker_reused", 2) }).toEqual({
          counts: [1, 2],
          staleGeneration: null,
          current: { claimedUntil: second!.claimedUntil },
          otherWorker: null,
          afterComplete: null,
        })
      })
    })
  })

  describe("wake", () => {
    const later = () => new Date(Date.now() + 10 * 60_000)

    const insert = (id: string, processAfter: Date) =>
      QueueRepository.insert(pool, {
        id,
        queueName: "test.wake",
        workspaceId: "ws_test_wake",
        payload: {},
        processAfter,
        insertedAt: new Date(),
      })

    // A wake is stamped by the database clock to the microsecond and a claim
    // reads this process's clock to the millisecond, so a claim in the wake's
    // own millisecond would find it in the future. Each claim reads a clock a
    // second further on.
    let claims = 0
    const claim = async (claimedBy: string, leaseMs = 10_000, now = new Date(Date.now() + ++claims * 1_000)) => {
      const claimed = await QueueRepository.batchClaimMessages(pool, {
        queueName: "test.wake",
        workspaceId: "ws_test_wake",
        claimedBy,
        claimedAt: now,
        claimedUntil: new Date(now.getTime() + leaseMs),
        now,
        limit: 10,
      })
      return claimed.map((message) => message.id)
    }

    const defer = (messageId: string, claimedBy: string) =>
      QueueRepository.defer(pool, { messageId, claimedBy, reason: "not yet", processAfter: later() })

    test("should run a message again at once when the wake lands between its claim and its deferral", async () => {
      await insert("queue_test_woken", new Date())
      await insert("queue_test_asleep", new Date())
      const firstClaim = await claim("worker_a")

      await QueueRepository.wake(pool, "queue_test_woken")
      await defer("queue_test_woken", "worker_a")
      await defer("queue_test_asleep", "worker_a")
      const secondClaim = await claim("worker_b")

      await defer("queue_test_woken", "worker_b")

      expect({ firstClaim: firstClaim.sort(), secondClaim, thirdClaim: await claim("worker_c") }).toEqual({
        firstClaim: ["queue_test_asleep", "queue_test_woken"],
        secondClaim: ["queue_test_woken"],
        thirdClaim: [],
      })
    })

    test("should not sleep through a wake that lands after the worker's lease ran out", async () => {
      const aMinuteAgo = new Date(Date.now() - 60_000)
      await insert("queue_test_woken", aMinuteAgo)
      await claim("worker_a", 0, aMinuteAgo)

      await QueueRepository.wake(pool, "queue_test_woken")
      await defer("queue_test_woken", "worker_a")

      expect(await claim("worker_b")).toEqual(["queue_test_woken"])
    })
  })

  describe("fail", () => {
    test("should record failure and set retry backoff", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()
        const retryAfter = new Date(now.getTime() + 5000)

        // Insert and claim message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Fail
        await QueueRepository.fail(client, {
          messageId: "queue_test1",
          claimedBy: "worker_test",
          error: "test error",
          processAfter: retryAfter,
          now,
        })

        // Verify failure recorded
        const message = await QueueRepository.getById(client, "queue_test1")
        expect(message).toMatchObject({
          failedCount: 1,
          lastError: "test error",
          processAfter: retryAfter,
          claimedBy: null,
          claimedUntil: null,
        })
      })
    })
  })

  describe("failDlq", () => {
    test("should move message to DLQ", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert and claim message
        await QueueRepository.insert(client, {
          id: "queue_test1",
          queueName: "test.queue",
          workspaceId: "ws_test",
          payload: { order: 1 },
          processAfter: now,
          insertedAt: now,
        })

        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Move to DLQ
        await QueueRepository.failDlq(client, {
          messageId: "queue_test1",
          claimedBy: "worker_test",
          error: "fatal error",
          dlqAt: now,
        })

        // Verify DLQ
        const message = await QueueRepository.getById(client, "queue_test1")
        expect(message!.dlqAt).toEqual(now)
        expect(message!.lastError).toBe("fatal error")
        expect(message!.claimedBy).toBeNull()
        expect(message!.claimedUntil).toBeNull()
      })
    })
  })

  describe("batchClaimMessages", () => {
    test("should batch claim multiple messages", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert 5 messages
        for (let i = 1; i <= 5; i++) {
          await QueueRepository.insert(client, {
            id: `queue_test${i}`,
            queueName: "test.queue",
            workspaceId: "ws_test",
            payload: { order: i },
            processAfter: now,
            insertedAt: now,
          })
        }

        // Batch claim 3 messages
        const claimed = await QueueRepository.batchClaimMessages(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_test",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
          limit: 3,
        })

        // Don't assert specific order since parallel processing makes order non-deterministic
        expect(claimed.length).toBe(3)
        expect(claimed.every((m) => m.claimedBy === "worker_test")).toBe(true)
        expect(claimed.every((m) => m.claimedCount === 1)).toBe(true)

        // Verify the claimed messages are distinct
        const claimedIds = claimed.map((m) => m.id)
        expect(new Set(claimedIds).size).toBe(3) // No duplicates
      })
    })
  })

  describe("batchRenewClaims", () => {
    test("should verify claimedBy - only renew messages owned by worker", async () => {
      await withTestTransaction(pool, async (client) => {
        const now = new Date()

        // Insert 2 messages
        for (let i = 1; i <= 2; i++) {
          await QueueRepository.insert(client, {
            id: `queue_test${i}`,
            queueName: "test.queue",
            workspaceId: "ws_test",
            payload: { order: i },
            processAfter: now,
            insertedAt: now,
          })
        }

        // Worker 1 claims first message
        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_1",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Worker 2 claims second message
        await claimNext(client, {
          queueName: "test.queue",
          workspaceId: "ws_test",
          claimedBy: "worker_2",
          claimedAt: now,
          claimedUntil: new Date(now.getTime() + 10000),
          now,
        })

        // Worker 1 tries to renew both (should only renew their own)
        const renewed = await QueueRepository.batchRenewClaims(client, {
          messageIds: ["queue_test1", "queue_test2"],
          claimedBy: "worker_1",
          claimedUntil: new Date(now.getTime() + 20000),
        })

        expect(renewed).toBe(1) // Only renewed their own message
      })
    })
  })
})
