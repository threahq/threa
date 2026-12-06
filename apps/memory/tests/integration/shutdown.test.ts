import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import { Pool } from "pg"
import {
  DebouncedOutboxHandler,
  OutboxRepository,
  QueueManager,
  sql,
  TokenPoolRepository,
} from "@threahq/backend-common"
import { MemoryJobQueues } from "@threahq/memory"
import { startMemoryTestApp, until, type MemoryTestApp } from "../app"
import { author, container, message } from "../ingest-ops"

/** Holds every call to `target[method]` until `open()`, then lets each through; `held` settles once they all have. */
function holdCalls<T extends object, K extends keyof T>(target: T, method: K) {
  const original = target[method] as (...args: unknown[]) => Promise<unknown>
  const gate = Promise.withResolvers<void>()
  const calls: Promise<unknown>[] = []
  ;(spyOn(target, method) as any).mockImplementation((...args: unknown[]) => {
    const call = gate.promise.then(() => original.apply(target, args))
    calls.push(call)
    return call
  })
  return { calls, open: () => gate.resolve(), held: () => Promise.allSettled(calls) }
}

/** Calls `open` once the real `stop` of any `cls` instance has begun. */
function openOnStop(cls: { prototype: { stop: () => unknown } }, open: () => void) {
  const originalStop = cls.prototype.stop
  spyOn(cls.prototype, "stop").mockImplementation(function (this: unknown) {
    const stopping = originalStop.call(this)
    open()
    return stopping
  })
}

const conversation = [
  author("U0SYNTHA1", "Synthetic Ada"),
  container("C0SYNTH01", "public", { name: "general" }),
  message("C0SYNTH01", 10, "U0SYNTHA1", "Synthetic launch moves to the second week of March"),
]

describe("memory service shutdown", () => {
  let app: MemoryTestApp | undefined

  afterEach(async () => {
    mock.restore()
    await app?.stop()
    app = undefined
  })

  /** Resolves `memory.stop()`, then lets the held work run on, and counts the pool checkouts made after stop resolved. */
  async function poolCheckoutsAfterStop(running: MemoryTestApp, held: () => Promise<unknown>): Promise<number> {
    const connect = spyOn(Pool.prototype, "connect")
    await running.memory.stop()
    const atStop = connect.mock.calls.length
    await held()
    await new Promise((resolve) => setImmediate(resolve))
    return connect.mock.calls.length - atStop
  }

  test("stop waits for a token lease already in flight and runs none of the jobs it leased", async () => {
    app = await startMemoryTestApp("shutdown_lease")
    const running = app
    const { workspaceId, integrationKey } = await running.createWorkspace()
    const lease = holdCalls(TokenPoolRepository, "batchLeaseTokens")
    openOnStop(QueueManager, lease.open)

    expect((await running.ingest(integrationKey, conversation)).status).toBe(200)
    await until(async () => {
      const result = await running.db.pool.query(sql`
        SELECT id FROM queue_messages
        WHERE workspace_id = ${workspaceId} AND queue_name = ${MemoryJobQueues.BOUNDARY_EXTRACT}
      `)
      return result.rows[0] ?? null
    })
    await until(() => (lease.calls.length > 0 ? true : null))

    const checkouts = await poolCheckoutsAfterStop(running, lease.held)
    const claims = await running.db.pool.query<{ claimed_count: number }>(sql`
      SELECT claimed_count FROM queue_messages
      WHERE workspace_id = ${workspaceId} AND queue_name = ${MemoryJobQueues.BOUNDARY_EXTRACT}
    `)
    expect({ checkouts, claims: claims.rows }).toEqual({ checkouts: 0, claims: [{ claimed_count: 0 }] })
  })

  test("stop waits for an outbox handler batch already running", async () => {
    app = await startMemoryTestApp("shutdown_outbox")
    const running = app
    const { integrationKey } = await running.createWorkspace()
    const fetch = holdCalls(OutboxRepository, "fetchAfterId")
    openOnStop(DebouncedOutboxHandler, fetch.open)

    expect((await running.ingest(integrationKey, conversation)).status).toBe(200)
    await until(() => (fetch.calls.length > 0 ? true : null))

    expect(await poolCheckoutsAfterStop(running, fetch.held)).toBe(0)
  })
})
