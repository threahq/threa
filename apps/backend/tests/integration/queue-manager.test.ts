import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import {
  QueueManager,
  QueueRepository,
  TokenPoolRepository,
  type Job,
  type JobHandler,
  type OnDLQHook,
  type QueueMessageMeta,
  withTransaction,
} from "@threahq/backend-common"
import { setupTestDatabase } from "./setup"
import { deferSpendDeniedJob } from "../../src/features/ai-usage"
import type { JobDataMap, JobQueueName } from "../../src/lib/queue"
import { AISpendDeniedError } from "@threahq/agent-runtime"

const TEST_QUEUE = "test.dlq-hook" as JobQueueName

interface TestJobData {
  workspaceId: string
  testValue: string
}

async function waitForCondition(
  check: () => Promise<boolean>,
  timeoutMs: number,
  errorMessage: string,
  intervalMs = 25
): Promise<void> {
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  throw new Error(errorMessage)
}

describe("QueueManager", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM queue_messages WHERE workspace_id LIKE 'ws_test%'")
    await pool.query("DELETE FROM queue_tokens WHERE workspace_id LIKE 'ws_test%'")
  })

  describe("send inside a caller's transaction", () => {
    function createManager() {
      return new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
      })
    }

    test("should leave no job when the caller's transaction rolls back", async () => {
      const manager = createManager()
      const messageId = `queue_test_rollback_${Date.now()}`

      await withTransaction(pool, async (client) => {
        await manager.send(TEST_QUEUE, { workspaceId: "ws_test_tx", testValue: "rolled-back" } as never, {
          messageId,
          querier: client,
        })
        throw new Error("abort")
      }).catch(() => {})

      expect(await QueueRepository.getById(pool, messageId)).toBeNull()
    })
  })

  describe("onDLQ hook", () => {
    test("should call onDLQ hook when message exhausts retries", async () => {
      const hookCalls: Array<{ job: Job<TestJobData>; error: Error; meta: QueueMessageMeta }> = []
      let resolveHookCalled: () => void
      const hookCalled = new Promise<void>((resolve) => {
        resolveHookCalled = resolve
      })

      const failingHandler: JobHandler<TestJobData> = async () => {
        throw new Error("intentional failure")
      }

      const onDLQHook: OnDLQHook<TestJobData> = async (_querier, job, error, meta) => {
        hookCalls.push({ job, error, meta })
        resolveHookCalled()
      }

      const manager = new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
        maxRetries: 1,
        pollIntervalMs: 50,
        lockDurationMs: 5000,
      })

      manager.registerHandler(TEST_QUEUE, failingHandler as JobHandler<unknown>, {
        hooks: { onDLQ: onDLQHook as OnDLQHook<unknown> },
      })

      const now = new Date()
      const messageId = `queue_test_${Date.now()}`

      await QueueRepository.insert(pool, {
        id: messageId,
        queueName: TEST_QUEUE,
        workspaceId: "ws_test_dlq",
        payload: { workspaceId: "ws_test_dlq", testValue: "hook-test" },
        processAfter: now,
        insertedAt: now,
      })

      manager.start()

      try {
        await Promise.race([
          hookCalled,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout waiting for hook")), 5000)),
        ])

        expect(hookCalls).toMatchObject([
          {
            job: { id: messageId, name: TEST_QUEUE, data: { workspaceId: "ws_test_dlq", testValue: "hook-test" } },
            meta: { workspaceId: "ws_test_dlq", failedCount: 0, insertedAt: expect.any(Date) },
          },
        ])
        expect(hookCalls[0].error.message).toBe("intentional failure")

        // The onDLQ hook resolves `hookCalled` from inside the DLQ-move
        // transaction's savepoint — i.e. before the outer transaction commits.
        // Wait until the committed DLQ state is visible on a fresh connection
        // rather than reading once and racing the commit (INV-22).
        await waitForCondition(
          async () => (await QueueRepository.getById(pool, messageId))?.dlqAt != null,
          2000,
          `Message ${messageId} did not reach a committed DLQ state`
        )
        const message = await QueueRepository.getById(pool, messageId)
        expect(message).not.toBeNull()
        expect(message!.dlqAt).not.toBeNull()
      } finally {
        await manager.stop()
      }
    })

    test("should still move to DLQ even if hook throws (hook runs in savepoint)", async () => {
      let hookCallCount = 0
      let resolveHookCalled: () => void
      const hookCalled = new Promise<void>((resolve) => {
        resolveHookCalled = resolve
      })

      const failingHandler: JobHandler<TestJobData> = async () => {
        throw new Error("intentional failure")
      }

      const throwingHook: OnDLQHook<TestJobData> = async (_querier, _job, _error, _meta) => {
        hookCallCount++
        resolveHookCalled()
        throw new Error("hook failure")
      }

      const manager = new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
        maxRetries: 1,
        pollIntervalMs: 50,
        lockDurationMs: 5000,
        baseBackoffMs: 100,
      })

      manager.registerHandler(TEST_QUEUE, failingHandler as JobHandler<unknown>, {
        hooks: { onDLQ: throwingHook as OnDLQHook<unknown> },
      })

      const now = new Date()
      const messageId = `queue_test_${Date.now()}`

      await QueueRepository.insert(pool, {
        id: messageId,
        queueName: TEST_QUEUE,
        workspaceId: "ws_test_dlq",
        payload: { workspaceId: "ws_test_dlq", testValue: "savepoint-test" },
        processAfter: now,
        insertedAt: now,
      })

      manager.start()

      try {
        await Promise.race([
          hookCalled,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout waiting for hook")), 5000)),
        ])

        // The hook fires inside the DLQ transaction, so the move is visible only after it commits.
        await waitForCondition(
          async () => (await QueueRepository.getById(pool, messageId))?.dlqAt != null,
          5000,
          "Timeout waiting for the DLQ move to commit"
        )

        const message = await QueueRepository.getById(pool, messageId)
        expect(message).not.toBeNull()
        // Message SHOULD be in DLQ - hook failure doesn't prevent DLQ move
        // Hook runs in a savepoint, so its failure is isolated
        expect(message!.dlqAt).not.toBeNull()
        // Hook was called once
        expect(hookCallCount).toBe(1)
      } finally {
        await manager.stop()
      }
    })
  })

  describe("AI spend denial", () => {
    test("should defer a job denied by a spend limit without spending a retry", async () => {
      const attempts: number[] = []
      const deniedHandler: JobHandler<TestJobData> = async (job) => {
        attempts.push(job.attempt)
        throw new AISpendDeniedError({ workspaceId: "ws_test_spend", functionId: "image-caption" }, "workspace_limit")
      }

      const manager = new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
        deferFor: deferSpendDeniedJob,
        maxRetries: 1,
        pollIntervalMs: 50,
        lockDurationMs: 5000,
      })
      manager.registerHandler(TEST_QUEUE, deniedHandler as JobHandler<unknown>)

      const now = new Date()
      const messageId = `queue_test_spend_${Date.now()}`
      await QueueRepository.insert(pool, {
        id: messageId,
        queueName: TEST_QUEUE,
        workspaceId: "ws_test_spend",
        payload: { workspaceId: "ws_test_spend", testValue: "spend" },
        processAfter: now,
        insertedAt: now,
      })

      manager.start()
      try {
        await waitForCondition(
          async () => (await QueueRepository.getById(pool, messageId))?.lastError != null,
          5000,
          `Message ${messageId} was not deferred`
        )
      } finally {
        await manager.stop()
      }

      const message = await QueueRepository.getById(pool, messageId)
      expect({
        attempts,
        failedCount: message!.failedCount,
        dlqAt: message!.dlqAt,
        completedAt: message!.completedAt,
        claimedBy: message!.claimedBy,
        deferredAtLeast25Minutes: message!.processAfter!.getTime() - now.getTime() > 25 * 60 * 1000,
      }).toEqual({
        attempts: [0],
        failedCount: 0,
        dlqAt: null,
        completedAt: null,
        claimedBy: null,
        deferredAtLeast25Minutes: true,
      })
    })
  })

  describe("tier budgets", () => {
    const INTERACTIVE_QUEUE = "test.tier.interactive" as JobQueueName
    const HEAVY_QUEUE = "test.tier.heavy" as JobQueueName
    const HUNG_INTERACTIVE_QUEUE = "test.tier.interactive.hung" as JobQueueName

    beforeEach(async () => {
      await pool.query("DELETE FROM queue_messages WHERE queue_name IN ($1, $2, $3)", [
        INTERACTIVE_QUEUE,
        HEAVY_QUEUE,
        HUNG_INTERACTIVE_QUEUE,
      ])
      await pool.query("DELETE FROM queue_tokens WHERE queue_name IN ($1, $2, $3)", [
        INTERACTIVE_QUEUE,
        HEAVY_QUEUE,
        HUNG_INTERACTIVE_QUEUE,
      ])
    })

    test("heavy tier can't starve interactive tier under load", async () => {
      // Track max concurrent by tier.
      let heavyInFlight = 0
      let interactiveInFlight = 0
      let heavyPeak = 0
      let interactivePeak = 0

      // Heavy handler blocks so the tier's budget stays saturated.
      let releaseHeavy: () => void = () => {}
      const heavyBlocked = new Promise<void>((resolve) => {
        releaseHeavy = resolve
      })
      const heavyHandler: JobHandler<TestJobData> = async () => {
        heavyInFlight++
        heavyPeak = Math.max(heavyPeak, heavyInFlight)
        try {
          await heavyBlocked
        } finally {
          heavyInFlight--
        }
      }

      let interactiveCompleted = 0
      const interactiveHandler: JobHandler<TestJobData> = async () => {
        interactiveInFlight++
        interactivePeak = Math.max(interactivePeak, interactiveInFlight)
        await new Promise((resolve) => setTimeout(resolve, 30))
        interactiveInFlight--
        interactiveCompleted++
      }

      const manager = new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
        pollIntervalMs: 50,
        lockDurationMs: 10_000,
        // claimBatchSize=1 forces each token to claim exactly one message, so
        // tier budget (tokens in flight) equals concurrent handler count —
        // otherwise one token could claim all messages and hide the tier
        // parallelism we're trying to exercise.
        claimBatchSize: 1,
        processingConcurrency: 1,
        tiers: {
          interactive: { maxActiveTokens: 3 },
          heavy: { maxActiveTokens: 2 },
        },
      })

      manager.registerHandler(HEAVY_QUEUE, heavyHandler as JobHandler<unknown>, {
        tier: "heavy",
        fairness: "none",
      })
      manager.registerHandler(INTERACTIVE_QUEUE, interactiveHandler as JobHandler<unknown>, {
        tier: "interactive",
        fairness: "none",
      })

      // Seed many heavy jobs (enough to over-subscribe the heavy budget if it
      // leaked into other tiers) and a few interactive jobs.
      const now = new Date()
      for (let i = 0; i < 10; i++) {
        await QueueRepository.insert(pool, {
          id: `queue_tier_heavy_${i}_${Date.now()}`,
          queueName: HEAVY_QUEUE,
          workspaceId: "ws_test_tier",
          payload: { workspaceId: "ws_test_tier", testValue: `h${i}` },
          processAfter: now,
          insertedAt: now,
        })
      }
      for (let i = 0; i < 5; i++) {
        await QueueRepository.insert(pool, {
          id: `queue_tier_interactive_${i}_${Date.now()}`,
          queueName: INTERACTIVE_QUEUE,
          workspaceId: "ws_test_tier",
          payload: { workspaceId: "ws_test_tier", testValue: `i${i}` },
          processAfter: now,
          insertedAt: now,
        })
      }

      manager.start()

      try {
        // Interactive jobs should drain even while heavy is fully saturated
        // and blocked. If the tier budgets were shared, the heavy jobs would
        // claim all 3 slots and interactive work would wait forever.
        await waitForCondition(
          async () => interactiveCompleted >= 5,
          5000,
          "Interactive jobs did not drain while heavy tier was saturated"
        )

        // Heavy tier should never exceed its budget (2).
        expect(heavyPeak).toBeLessThanOrEqual(2)
        // Interactive tier should actually use parallelism — with 5 jobs and
        // a budget of 3, we expect at least 2 concurrent handlers at some
        // point, proving the tiers drain independently of blocked heavy work.
        expect(interactivePeak).toBeGreaterThanOrEqual(2)
      } finally {
        releaseHeavy()
        await manager.stop()
        await pool.query("DELETE FROM queue_messages WHERE queue_name IN ($1, $2)", [INTERACTIVE_QUEUE, HEAVY_QUEUE])
        await pool.query("DELETE FROM queue_tokens WHERE queue_name IN ($1, $2)", [INTERACTIVE_QUEUE, HEAVY_QUEUE])
      }
    })

    test("should lease newly arrived work while another token's handler hangs", async () => {
      let releaseBlocked: () => void = () => {}
      const blocked = new Promise<void>((resolve) => {
        releaseBlocked = resolve
      })

      let blockedStarted = false
      let fastCompleted = 0

      const handler: JobHandler<TestJobData> = async (job) => {
        if (job.data.testValue === "block") {
          blockedStarted = true
          await blocked
          return
        }

        fastCompleted++
      }

      const manager = new QueueManager<JobDataMap>({
        pool,
        queueRepository: QueueRepository,
        tokenPoolRepository: TokenPoolRepository,
        pollIntervalMs: 50,
        lockDurationMs: 10_000,
        claimBatchSize: 1,
        processingConcurrency: 1,
        tiers: {
          interactive: { maxActiveTokens: 2 },
        },
      })

      manager.registerHandler(HUNG_INTERACTIVE_QUEUE, handler as JobHandler<unknown>, {
        tier: "interactive",
        fairness: "none",
      })

      const workspaceId = "ws_test_tier_hung"
      const now = new Date()

      await QueueRepository.insert(pool, {
        id: `queue_tier_hung_block_${Date.now()}`,
        queueName: HUNG_INTERACTIVE_QUEUE,
        workspaceId,
        payload: { workspaceId, testValue: "block" },
        processAfter: now,
        insertedAt: now,
      })

      manager.start()

      try {
        await waitForCondition(
          async () => blockedStarted,
          5000,
          "Timed out waiting for the first interactive token to start"
        )

        await QueueRepository.insert(pool, {
          id: `queue_tier_hung_fast_${Date.now()}`,
          queueName: HUNG_INTERACTIVE_QUEUE,
          workspaceId,
          payload: { workspaceId, testValue: "fast" },
          processAfter: new Date(),
          insertedAt: new Date(),
        })

        await waitForCondition(
          async () => fastCompleted === 1,
          5000,
          "Fresh interactive work starved while another token was hung"
        )
      } finally {
        releaseBlocked()
        await manager.stop()
        await pool.query("DELETE FROM queue_messages WHERE queue_name = $1", [HUNG_INTERACTIVE_QUEUE])
        await pool.query("DELETE FROM queue_tokens WHERE queue_name = $1", [HUNG_INTERACTIVE_QUEUE])
      }
    })
  })
})
