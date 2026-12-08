import { describe, expect, it, jest } from "bun:test"
import { ThreaApiError } from "./client"
import type { ClaimedDelegation, DelegationClient, DelegationSummary } from "./delegation-client"
import { DelegationRunner, type DelegationExecutor } from "./delegation-runner"

function summary(id: string): DelegationSummary {
  return {
    id,
    streamId: "stream_1",
    title: `Task ${id}`,
    status: "open",
    createdAt: "2026-07-12T10:00:00.000Z",
    statusChangedAt: "2026-07-12T10:00:00.000Z",
  }
}

function claimed(id: string): ClaimedDelegation {
  return {
    ...summary(id),
    status: "claimed",
    brief: "Do the thing.",
    contextRefs: [],
    claimToken: `token-${id}`,
    claimExpiresAt: "2026-07-12T10:15:00.000Z",
  }
}

interface StubCalls {
  listOpen: number
  claims: Array<{ id: string; idempotencyKey?: string }>
  completes: Array<{ id: string; token: string; resultMarkdown?: string; metadata?: Record<string, string> }>
  fails: Array<{ id: string; token: string; errorMessage: string }>
  releases: Array<{ id: string; token: string }>
  statuses: Array<{ id: string; note: string }>
  heartbeats: number
  accessRequests: string[]
}

function stubClient(overrides: {
  queue?: DelegationSummary[][]
  claimError?: (id: string) => Error | null
  failError?: Error
}): {
  client: DelegationClient
  calls: StubCalls
} {
  const calls: StubCalls = {
    listOpen: 0,
    claims: [],
    completes: [],
    fails: [],
    releases: [],
    statuses: [],
    heartbeats: 0,
    accessRequests: [],
  }
  const queue = overrides.queue ?? [[]]
  const client = {
    listOpen: async () => {
      const batch = queue[Math.min(calls.listOpen, queue.length - 1)]
      calls.listOpen += 1
      return batch
    },
    claim: async (id: string, body: { claimedByLabel: string; idempotencyKey?: string }) => {
      calls.claims.push({ id, idempotencyKey: body.idempotencyKey })
      const error = overrides.claimError?.(id)
      if (error) throw error
      return claimed(id)
    },
    heartbeat: async () => {
      calls.heartbeats += 1
      return { claimExpiresAt: "2026-07-12T10:30:00.000Z" }
    },
    reportStatus: async (id: string, _token: string, note: string) => {
      calls.statuses.push({ id, note })
      return summary(id)
    },
    complete: async (
      id: string,
      token: string,
      body: { resultMarkdown?: string; metadata?: Record<string, string> }
    ) => {
      calls.completes.push({ id, token, ...body })
      return { ...summary(id), status: "completed" }
    },
    fail: async (id: string, token: string, errorMessage: string) => {
      calls.fails.push({ id, token, errorMessage })
      if (overrides.failError) throw overrides.failError
      return { ...summary(id), status: "failed" }
    },
    release: async (id: string, token: string) => {
      calls.releases.push({ id, token })
      return { ...summary(id), status: "open" }
    },
    requestAccess: async (id: string) => {
      calls.accessRequests.push(id)
      return { requestId: `bar_${id}`, status: "open" }
    },
  } as unknown as DelegationClient
  return { client, calls }
}

function makeRunner(
  client: DelegationClient,
  executor: DelegationExecutor,
  opts: Partial<ConstructorParameters<typeof DelegationRunner>[0]> = {}
) {
  return new DelegationRunner({
    client,
    executor,
    claimedByLabel: "Test rig",
    // Long intervals: tests drive the runner via notifyAvailable(), never timers.
    pollMs: 60 * 60 * 1000,
    heartbeatMs: 60 * 60 * 1000,
    ...opts,
  })
}

const flush = () => new Promise((r) => setTimeout(r, 20))

describe("DelegationRunner", () => {
  it("claims with a fresh idempotency key (persisted first) and completes with the executor's result", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_1")], []] })
    const persisted: Array<{ id: string; key: string }> = []
    const runner = makeRunner(
      client,
      async (task, ctx) => {
        await ctx.reportStatus("working")
        return { resultMarkdown: `Done: ${task.title}`, metadata: { "github.pr": "https://x/1" } }
      },
      { persistIdempotencyKey: (id, key) => void persisted.push({ id, key }) }
    )

    runner.start()
    await flush()
    runner.stop()

    expect(calls.claims).toHaveLength(1)
    expect(calls.claims[0]?.idempotencyKey).toBeTruthy()
    expect(persisted[0]).toMatchObject({ id: "dlg_1", key: calls.claims[0]?.idempotencyKey })
    expect(calls.statuses).toEqual([{ id: "dlg_1", note: "working" }])
    expect(calls.completes).toEqual([
      {
        id: "dlg_1",
        token: "token-dlg_1",
        resultMarkdown: "Done: Task dlg_1",
        metadata: { "github.pr": "https://x/1" },
      },
    ])
    expect(calls.fails).toHaveLength(0)
  })

  it("fails the delegation with the executor's error message", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_1")], []] })
    const runner = makeRunner(client, async () => {
      throw new Error("build exploded")
    })

    runner.start()
    await flush()
    runner.stop()

    expect(calls.fails).toEqual([{ id: "dlg_1", token: "token-dlg_1", errorMessage: "build exploded" }])
    expect(calls.completes).toHaveLength(0)
  })

  it("contains a synchronous executor throw, clears its heartbeat, and continues draining", async () => {
    jest.useFakeTimers()
    try {
      const { client, calls } = stubClient({
        queue: [[summary("dlg_sync"), summary("dlg_next")], [summary("dlg_next")], []],
      })
      const runner = makeRunner(
        client,
        ((task: ClaimedDelegation) => {
          if (task.id === "dlg_sync") throw new Error("sync exploded")
          return Promise.resolve({ resultMarkdown: "done" })
        }) as DelegationExecutor,
        { heartbeatMs: 10 }
      )

      runner.start()
      for (let index = 0; calls.listOpen < 3 && index < 100; index += 1) await Promise.resolve()

      expect(calls.fails).toEqual([{ id: "dlg_sync", token: "token-dlg_sync", errorMessage: "sync exploded" }])
      expect(calls.completes.map((call) => call.id)).toEqual(["dlg_next"])
      expect(calls.releases).toEqual([])
      jest.advanceTimersByTime(100)
      await Promise.resolve()
      expect(calls.heartbeats).toBe(0)
      await runner.stop()
    } finally {
      jest.useRealTimers()
    }
  })

  it("skips quietly past lost claim races (409) and vanished tasks (404), claiming the next", async () => {
    const { client, calls } = stubClient({
      queue: [[summary("dlg_taken"), summary("dlg_gone"), summary("dlg_ours")], []],
      claimError: (id) => {
        if (id === "dlg_taken") return new ThreaApiError("conflict", 409, "DELEGATION_NOT_OPEN")
        if (id === "dlg_gone") return new ThreaApiError("gone", 404, "NOT_FOUND")
        return null
      },
    })
    const runner = makeRunner(client, async () => ({ resultMarkdown: "ok" }))

    runner.start()
    await flush()
    runner.stop()

    expect(calls.claims.map((c) => c.id)).toEqual(["dlg_taken", "dlg_gone", "dlg_ours"])
    expect(calls.completes.map((c) => c.id)).toEqual(["dlg_ours"])
  })

  it("runs one delegation at a time and drains the rest afterwards", async () => {
    const order: string[] = []
    const { client } = stubClient({ queue: [[summary("dlg_1"), summary("dlg_2")], [summary("dlg_2")], []] })
    const runner = makeRunner(client, async (task) => {
      order.push(`start:${task.id}`)
      await new Promise((r) => setTimeout(r, 5))
      order.push(`end:${task.id}`)
      return { resultMarkdown: "ok" }
    })

    runner.start()
    await flush()
    await flush()
    runner.stop()

    // Strict serialization: dlg_1 finishes before dlg_2 starts.
    expect(order).toEqual(["start:dlg_1", "end:dlg_1", "start:dlg_2", "end:dlg_2"])
  })

  it("renews the lease on the heartbeat interval while executing", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_1")], []] })
    const runner = makeRunner(
      client,
      async () => {
        await new Promise((r) => setTimeout(r, 40))
        return { resultMarkdown: "ok" }
      },
      { heartbeatMs: 10 }
    )

    runner.start()
    await new Promise((r) => setTimeout(r, 80))
    runner.stop()

    expect(calls.heartbeats).toBeGreaterThanOrEqual(2)
  })

  it("files an access request exactly once when a nudged id 404s (no stream grant)", async () => {
    const { client, calls } = stubClient({
      queue: [[]],
      claimError: (id) => (id === "dlg_nudged" ? new ThreaApiError("gone", 404, "NOT_FOUND") : null),
    })
    const runner = makeRunner(client, async () => ({}))

    runner.start()
    await flush()
    runner.notifyAvailable({ delegationId: "dlg_nudged" })
    await flush()
    // Re-nudge for the same id: claim 404s again, but the request is not re-filed.
    runner.notifyAvailable({ delegationId: "dlg_nudged" })
    await flush()
    runner.stop()

    expect(calls.claims.map((c) => c.id)).toEqual(["dlg_nudged", "dlg_nudged"])
    expect(calls.accessRequests).toEqual(["dlg_nudged"])
  })

  for (const trigger of ["nudge", "poll"] as const) {
    it(`stop wins while a ${trigger} claim is in flight`, async () => {
      let releaseClaim!: (task: ClaimedDelegation) => void
      let claimStarted!: () => void
      const started = new Promise<void>((resolve) => (claimStarted = resolve))
      const calls: StubCalls["releases"] = []
      const client = {
        listOpen: async () => (trigger === "poll" ? [summary("dlg_race")] : []),
        claim: () =>
          new Promise<ClaimedDelegation>((resolve) => {
            releaseClaim = resolve
            claimStarted()
          }),
        release: async (id: string, token: string) => {
          calls.push({ id, token })
        },
      } as unknown as DelegationClient
      let executions = 0
      const runner = makeRunner(client, async () => {
        executions += 1
      })

      runner.start()
      if (trigger === "nudge") runner.notifyAvailable({ delegationId: "dlg_race" })
      await started
      const stopped = runner.stop()
      releaseClaim(claimed("dlg_race"))
      await stopped

      expect({ executions, calls }).toEqual({
        executions: 0,
        calls: [{ id: "dlg_race", token: "token-dlg_race" }],
      })
    })
  }

  it("releases a stale pre-stop claim after restart without executing it", async () => {
    let resolveOld!: (task: ClaimedDelegation) => void
    let listCount = 0
    const releases: Array<{ id: string; token: string }> = []
    const executions: string[] = []
    const client = {
      listOpen: async () => {
        listCount += 1
        if (listCount === 1) return [summary("dlg_old")]
        if (listCount === 2) return [summary("dlg_new")]
        return []
      },
      claim: async (id: string) =>
        id === "dlg_old" ? new Promise<ClaimedDelegation>((resolve) => (resolveOld = resolve)) : claimed(id),
      release: async (id: string, token: string) => {
        releases.push({ id, token })
      },
      complete: async () => summary("done"),
    } as unknown as DelegationClient
    const runner = makeRunner(
      client,
      async (task) => {
        executions.push(task.id)
      },
      { shutdownWaitMs: 5 }
    )

    runner.start()
    await flush()
    await runner.stop()
    runner.start()
    await flush()
    resolveOld(claimed("dlg_old"))
    await flush()
    await runner.stop()

    expect(executions).toEqual(["dlg_new"])
    expect(releases).toEqual([{ id: "dlg_old", token: "token-dlg_old" }])
  })

  it("keeps executing after a transient status-report failure", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_live")], []] })
    client.reportStatus = async () => {
      throw new ThreaApiError("unavailable", 500, "INTERNAL")
    }
    const runner = makeRunner(client, async (_task, ctx) => {
      await ctx.reportStatus("working")
      return { resultMarkdown: "done" }
    })
    runner.start()
    await flush()
    await runner.stop()
    expect({
      completes: calls.completes.map((call) => call.id),
      fails: calls.fails,
      releases: calls.releases,
    }).toEqual({
      completes: ["dlg_live"],
      fails: [],
      releases: [],
    })
  })

  it("aborts on heartbeat 404 and never completes or releases the lost claim", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_lost")], []] })
    client.heartbeat = async () => {
      calls.heartbeats += 1
      throw new ThreaApiError("lost", 404, "NOT_FOUND")
    }
    let aborted = false
    const runner = makeRunner(
      client,
      async (_task, ctx) => {
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener(
            "abort",
            () => {
              aborted = true
              resolve()
            },
            { once: true }
          )
        )
        return { resultMarkdown: "must not complete" }
      },
      { heartbeatMs: 5 }
    )
    runner.start()
    await new Promise((resolve) => setTimeout(resolve, 30))
    await runner.stop()
    expect({ aborted, completes: calls.completes, fails: calls.fails, releases: calls.releases }).toEqual({
      aborted: true,
      completes: [],
      fails: [],
      releases: [],
    })
  })

  it("controlled stop aborts active work and releases instead of completing or failing", async () => {
    const { client, calls } = stubClient({ queue: [[summary("dlg_active")], []] })
    let started!: () => void
    const executionStarted = new Promise<void>((resolve) => (started = resolve))
    const runner = makeRunner(client, async (_task, ctx) => {
      started()
      await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }))
      return { resultMarkdown: "must not complete" }
    })
    runner.start()
    await executionStarted
    await runner.stop()
    expect({ completes: calls.completes, fails: calls.fails, releases: calls.releases }).toEqual({
      completes: [],
      fails: [],
      releases: [{ id: "dlg_active", token: "token-dlg_active" }],
    })
  })
})
