import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { OutboxDispatcher } from "../../src/lib/outbox"
import { setupTestDatabase } from "./setup"

async function waitFor(predicate: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe("OutboxDispatcher fallback", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM outbox")
    await pool.query("DELETE FROM outbox_listeners")
    await pool.query("INSERT INTO outbox_listeners (listener_id, last_processed_id) VALUES ('fallback_test', 0)")
  })

  test("should skip the fallback fan-out while every listener is current", async () => {
    let calls = 0
    const dispatcher = new OutboxDispatcher({
      listenPool: pool,
      outboxPool: pool,
      fallbackPollMs: 10,
    })
    dispatcher.register({ listenerId: "fallback_test", handle: () => calls++ })

    try {
      await dispatcher.start()
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(calls).toBe(0)
    } finally {
      await dispatcher.stop()
    }
  })

  test("should ignore a backlog on a listener no registered handler owns", async () => {
    let calls = 0
    await pool.query("INSERT INTO outbox (event_type, payload) VALUES ('test:orphan', '{}')")
    await pool.query("UPDATE outbox_listeners SET last_processed_id = (SELECT MAX(id) FROM outbox)")
    await pool.query("INSERT INTO outbox_listeners (listener_id, last_processed_id) VALUES ('orphaned_listener', 0)")
    const dispatcher = new OutboxDispatcher({
      listenPool: pool,
      outboxPool: pool,
      fallbackPollMs: 10,
    })
    dispatcher.register({ listenerId: "fallback_test", handle: () => calls++ })

    try {
      await dispatcher.start()
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(calls).toBe(0)
    } finally {
      await dispatcher.stop()
    }
  })

  test("should wake handlers on fallback when missed notifications leave pending outbox work", async () => {
    let calls = 0
    const dispatcher = new OutboxDispatcher({
      listenPool: pool,
      outboxPool: pool,
      fallbackPollMs: 10,
    })
    dispatcher.register({ listenerId: "fallback_test", handle: () => calls++ })

    try {
      await dispatcher.start()
      await pool.query("INSERT INTO outbox (event_type, payload) VALUES ('test:fallback', '{}')")
      await waitFor(() => calls > 0)
      expect(calls).toBeGreaterThan(0)
    } finally {
      await dispatcher.stop()
    }
  })

  test("should leave a listener in retry backoff alone until retry_after is due", async () => {
    let calls = 0
    const dispatcher = new OutboxDispatcher({
      listenPool: pool,
      outboxPool: pool,
      fallbackPollMs: 10,
    })
    dispatcher.register({ listenerId: "fallback_test", handle: () => calls++ })

    try {
      await dispatcher.start()
      await pool.query("INSERT INTO outbox (event_type, payload) VALUES ('test:backoff', '{}')")
      await pool.query("UPDATE outbox_listeners SET retry_after = NOW() + interval '1 hour'")
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(calls).toBe(0)

      await pool.query("UPDATE outbox_listeners SET retry_after = NOW() - interval '1 second'")
      await waitFor(() => calls > 0)
      expect(calls).toBeGreaterThan(0)
    } finally {
      await dispatcher.stop()
    }
  })
})
