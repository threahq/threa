import { describe, expect, it, mock, spyOn } from "bun:test"
import { QueueManager, type QueueManagerConfig } from "./manager"
import type { QueueMetrics } from "./metrics"
import { logger } from "../logger"

interface TestJobs {
  "test.agent": { workspaceId: string }
  "test.enclave": { workspaceId: string }
}

function createManager(overrides: Partial<QueueManagerConfig>) {
  return new QueueManager<TestJobs>({
    pool: {} as any,
    queueRepository: {} as any,
    tokenPoolRepository: {} as any,
    ...overrides,
  })
}

function recordingMetrics() {
  const calls: Array<[string, Record<string, string>]> = []
  const record = (metric: string) => (labels: Record<string, string>) => {
    calls.push([metric, labels])
  }
  const metrics: QueueMetrics = {
    enqueued: { inc: record("enqueued") },
    inFlight: { inc: record("inFlight.inc"), dec: record("inFlight.dec") },
    processed: { inc: record("processed") },
    duration: { observe: record("duration") },
    tokensStuck: { inc: record("tokensStuck") },
  }
  return { metrics, calls }
}

describe("QueueManager typing", () => {
  it("rejects payloads and queue names outside the host's job map", async () => {
    const manager = createManager({ queueRepository: { insert: mock(async () => {}) } as any })

    // @ts-expect-error -- payload is not the job data registered for "test.agent"
    await manager.send("test.agent", { wrong: 1 }).catch(() => {})
    // @ts-expect-error -- "test.unknown" is not a queue in the job map
    await manager.send("test.unknown", { workspaceId: "ws_1" }).catch(() => {})
  })
})

describe("QueueManager.send", () => {
  it("returns the provided message ID when duplicate idempotent send races", async () => {
    const duplicateError = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "queue_messages_pkey",
    })
    const insert = mock(async () => {
      throw duplicateError
    })
    const manager = createManager({ queueRepository: { insert } as any })

    const messageId = await manager.send(
      "test.agent",
      { workspaceId: "ws_1" },
      {
        messageId: "queue_rerun_session_1",
      }
    )

    expect(messageId).toBe("queue_rerun_session_1")
    expect(insert).toHaveBeenCalledTimes(1)
  })

  it("rethrows duplicate key errors when no idempotency message ID is provided", async () => {
    const duplicateError = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "queue_messages_pkey",
    })
    const insert = mock(async () => {
      throw duplicateError
    })
    const manager = createManager({ queueRepository: { insert } as any })

    await expect(manager.send("test.agent", { workspaceId: "ws_1" })).rejects.toThrow("duplicate")
  })

  it("inserts through the caller's querier instead of the pool when one is given", async () => {
    const pool = { name: "pool" }
    const transaction = { name: "transaction" }
    const insert = mock(async (_db: unknown, _params: unknown) => {})
    const manager = createManager({ pool: pool as any, queueRepository: { insert } as any })

    await manager.send("test.agent", { workspaceId: "ws_1" }, { querier: transaction as any })

    expect(insert.mock.calls.map(([db]) => db)).toEqual([transaction])
  })

  it("rethrows a duplicate idempotent send made inside the caller's transaction", async () => {
    const duplicateError = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "queue_messages_pkey",
    })
    const insert = mock(async () => {
      throw duplicateError
    })
    const manager = createManager({ queueRepository: { insert } as any })

    await expect(
      manager.send("test.agent", { workspaceId: "ws_1" }, { messageId: "queue_1", querier: {} as any })
    ).rejects.toThrow("duplicate")
  })
})

describe("QueueManager stuck token warning", () => {
  it("warns and records a metric when a token exceeds the stuck threshold", async () => {
    let releaseHandler: () => void = () => {}
    const blockedHandler = new Promise<void>((resolve) => {
      releaseHandler = resolve
    })

    const handler = mock(async () => {
      await blockedHandler
    })
    const warnSpy = spyOn(logger, "warn")
    const deleteToken = mock(async () => {})
    const { metrics, calls } = recordingMetrics()

    const manager = createManager({
      queueRepository: {
        batchClaimMessages: mock(async () => [
          {
            id: "queue_msg_1",
            queueName: "test.agent",
            workspaceId: "ws_1",
            payload: { workspaceId: "ws_1" },
            failedCount: 0,
            insertedAt: new Date(),
          },
        ]),
        batchRenewClaims: mock(async () => 1),
        complete: mock(async () => {}),
      } as any,
      tokenPoolRepository: {
        renewLease: mock(async () => true),
        deleteToken,
      } as any,
      metrics,
      stuckTokenWarnMs: 20,
      refreshIntervalMs: 1000,
    })

    manager.registerHandler("test.agent", handler)

    const tokenPromise = (manager as any).processToken({
      id: "token_1",
      queueName: "test.agent",
      workspaceId: "ws_1",
    })

    try {
      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(calls.filter(([metric]) => metric === "tokensStuck")).toEqual([
        ["tokensStuck", { queue: "test.agent", workspace_id: "ws_1" }],
      ])

      const stuckWarning = warnSpy.mock.calls.find((call) => call[1] === "Queue token exceeded stuck warning threshold")
      expect(stuckWarning).toBeDefined()
    } finally {
      releaseHandler()
      await tokenPromise
      warnSpy.mockRestore()
    }

    expect(deleteToken).toHaveBeenCalledTimes(1)
  })
})

describe("QueueManager per-queue maxRetries override", () => {
  function createFailureManager() {
    const fail = mock(async () => {})
    const failDlq = mock(async () => {})
    const manager = createManager({
      queueRepository: { fail, failDlq } as any,
      // Manager-wide default budget.
      maxRetries: 5,
    })
    return { manager, fail, failDlq }
  }

  const failingHandler = mock(async () => {
    throw new Error("park me")
  })

  it("keeps retrying past the manager default when the queue declares a larger budget", async () => {
    const { manager, fail, failDlq } = createFailureManager()
    manager.registerHandler("test.enclave", failingHandler, { maxRetries: 10 })

    // failedCount 5 would DLQ under the default (6 >= 5) but must retry under 10.
    await (manager as any).processMessage(
      {
        id: "qm_1",
        queueName: "test.enclave",
        workspaceId: "ws_1",
        payload: {},
        failedCount: 5,
        insertedAt: new Date(),
      },
      "worker_1",
      new Set<string>()
    )

    expect(fail).toHaveBeenCalledTimes(1)
    expect(failDlq).not.toHaveBeenCalled()
  })

  it("falls back to the manager default for queues without an override", async () => {
    const { manager, fail, failDlq } = createFailureManager()
    manager.registerHandler("test.agent", failingHandler)

    await (manager as any).processMessage(
      {
        id: "qm_2",
        queueName: "test.agent",
        workspaceId: "ws_1",
        payload: {},
        failedCount: 5,
        insertedAt: new Date(),
      },
      "worker_1",
      new Set<string>()
    )

    expect(failDlq).toHaveBeenCalledTimes(1)
    expect(fail).not.toHaveBeenCalled()
  })
})

describe("QueueManager deferFor", () => {
  class ParkedError extends Error {}

  function processFailure(manager: QueueManager<TestJobs>) {
    manager.registerHandler(
      "test.agent",
      mock(async () => {
        throw new ParkedError("over budget")
      })
    )
    return (manager as any).processMessage(
      {
        id: "qm_3",
        queueName: "test.agent",
        workspaceId: "ws_1",
        payload: {},
        failedCount: 0,
        insertedAt: new Date(),
      },
      "worker_1",
      new Set<string>()
    )
  }

  it("defers the job by the returned delay without spending a retry", async () => {
    const defer = mock(async () => {})
    const fail = mock(async () => {})
    const { metrics, calls } = recordingMetrics()
    const manager = createManager({
      queueRepository: { defer, fail } as any,
      metrics,
      deferFor: (error) => (error instanceof ParkedError ? 60_000 : null),
    })

    const before = Date.now()
    await processFailure(manager)

    const params = (defer.mock.calls[0] as unknown as [unknown, { reason: string; processAfter: Date }])[1]
    expect({
      deferCalls: defer.mock.calls.length,
      failCalls: fail.mock.calls.length,
      reason: params.reason,
      delayedAtLeastAMinute: params.processAfter.getTime() - before >= 60_000,
      processed: calls.filter(([metric]) => metric === "processed"),
    }).toEqual({
      deferCalls: 1,
      failCalls: 0,
      reason: "over budget",
      delayedAtLeastAMinute: true,
      processed: [["processed", { queue: "test.agent", status: "deferred", workspace_id: "ws_1" }]],
    })
  })

  it("fails the job when deferFor returns null", async () => {
    const defer = mock(async () => {})
    const fail = mock(async () => {})
    const manager = createManager({ queueRepository: { defer, fail } as any, deferFor: () => null })

    await processFailure(manager)

    expect({ deferCalls: defer.mock.calls.length, failCalls: fail.mock.calls.length }).toEqual({
      deferCalls: 0,
      failCalls: 1,
    })
  })
})
