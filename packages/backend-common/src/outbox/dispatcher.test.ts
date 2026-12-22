import { describe, expect, it, mock } from "bun:test"
import { EventEmitter } from "node:events"
import type { Pool, PoolClient } from "pg"
import { OutboxDispatcher, type OutboxHandler } from "./dispatcher"

function makeHandler(listenerId: string): OutboxHandler & { handle: ReturnType<typeof mock> } {
  return { listenerId, handle: mock(() => {}) }
}

function makeHarness(outboxQuery: ReturnType<typeof mock>) {
  const client = Object.assign(new EventEmitter(), {
    query: mock(async () => ({ rows: [] })),
    release: mock(() => {}),
  })
  const listenPool = {
    connect: mock(async () => client as unknown as PoolClient),
    query: mock(async () => ({ rows: [] })),
  } as unknown as Pool
  const outboxPool = { query: outboxQuery } as unknown as Pool
  const handlers = [makeHandler("first"), makeHandler("second")]
  return { client, listenPool, outboxPool, handlers }
}

async function waitFor(predicate: () => boolean, timeoutMs = 200): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

describe("OutboxDispatcher", () => {
  it("should notify every handler immediately on a LISTEN notification", async () => {
    const outboxQuery = mock(async () => ({ rows: [] }))
    const { client, listenPool, outboxPool, handlers } = makeHarness(outboxQuery)
    const dispatcher = new OutboxDispatcher({ listenPool, outboxPool, fallbackPollMs: 60_000 })

    for (const handler of handlers) dispatcher.register(handler)

    try {
      await dispatcher.start()
      client.emit("notification", { channel: "outbox_events" })

      expect(handlers.map((handler) => handler.handle.mock.calls.length)).toEqual([1, 1])
    } finally {
      await dispatcher.stop()
    }
  })

  it("should skip the fallback fan-out when no listener has pending outbox work", async () => {
    const outboxQuery = mock(async () => ({ rows: [] }))
    const { listenPool, outboxPool, handlers } = makeHarness(outboxQuery)
    const dispatcher = new OutboxDispatcher({ listenPool, outboxPool, fallbackPollMs: 5 })

    for (const handler of handlers) dispatcher.register(handler)

    try {
      await dispatcher.start()
      await waitFor(() => outboxQuery.mock.calls.length > 0)
      await new Promise((resolve) => setTimeout(resolve, 15))

      expect(outboxQuery.mock.calls.length).toBeGreaterThan(0)
      expect(handlers.map((handler) => handler.handle.mock.calls.length)).toEqual([0, 0])
    } finally {
      await dispatcher.stop()
    }
  })

  it("should wake only the handlers whose listener has pending outbox work on fallback", async () => {
    const outboxQuery = mock(async () => ({ rows: [{ listener_id: "second" }] }))
    const { listenPool, outboxPool, handlers } = makeHarness(outboxQuery)
    const dispatcher = new OutboxDispatcher({ listenPool, outboxPool, fallbackPollMs: 5 })

    for (const handler of handlers) dispatcher.register(handler)

    try {
      await dispatcher.start()
      await waitFor(() => handlers[1].handle.mock.calls.length > 0)

      expect(handlers.map((handler) => handler.handle.mock.calls.length > 0)).toEqual([false, true])
    } finally {
      await dispatcher.stop()
    }
  })

  it("should wake every handler on fallback when the pending-work query fails", async () => {
    const outboxQuery = mock(async () => {
      throw new Error("pool exhausted")
    })
    const { listenPool, outboxPool, handlers } = makeHarness(outboxQuery)
    const dispatcher = new OutboxDispatcher({ listenPool, outboxPool, fallbackPollMs: 5 })

    for (const handler of handlers) dispatcher.register(handler)

    try {
      await dispatcher.start()
      await waitFor(() => handlers.every((handler) => handler.handle.mock.calls.length > 0))

      expect(handlers.map((handler) => handler.handle.mock.calls.length > 0)).toEqual([true, true])
    } finally {
      await dispatcher.stop()
    }
  })
})
