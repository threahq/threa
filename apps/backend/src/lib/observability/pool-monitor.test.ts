import { describe, test, expect, spyOn, afterEach } from "bun:test"
import type { Pool, PoolClient } from "pg"
import { PoolMonitor } from "./pool-monitor"
import { logger } from "../logger"

function fakePool(totalCount: number, connected: number, idleCount = totalCount): Pool {
  return {
    totalCount,
    idleCount,
    waitingCount: 0,
    options: { max: 30 },
    _clients: Array.from({ length: totalCount }, (_, i) => ({ _connected: i < connected })),
    connect: () => Promise.reject(new Error("fake pool")),
    on: () => undefined,
  } as unknown as Pool
}

describe("PoolMonitor unconnected-client detection", () => {
  const spies: { mockRestore: () => void }[] = []

  function captureErrors() {
    const messages: string[] = []
    const spy = spyOn(logger, "error").mockImplementation(((_data: unknown, msg?: string) => {
      messages.push(msg ?? "")
    }) as never)
    spies.push(spy)
    return messages
  }

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
  })

  test("should stay quiet while a client is still dialling", () => {
    const messages = captureErrors()
    const monitor = new PoolMonitor({ main: fakePool(5, 4) }, { disableLogging: true })

    monitor.start()
    monitor.stop()

    expect(messages).toEqual([])
  })

  test("should report a client still unconnected a sample later", () => {
    const messages = captureErrors()
    const monitor = new PoolMonitor({ main: fakePool(5, 4) }, { logIntervalMs: 1, disableLogging: true })

    monitor.start()
    monitor["logAllPoolStats"]()
    monitor.stop()

    expect(messages).toEqual([
      "Pool 'main' has held 1 unconnected client(s) for 2 samples; they are occupying pool slots without a connection",
    ])
  })
})

describe("PoolMonitor high-utilization holder detail", () => {
  const spies: { mockRestore: () => void }[] = []

  function captureWarnings(): Array<{ data: Record<string, unknown>; msg: string }> {
    const warnings: Array<{ data: Record<string, unknown>; msg: string }> = []
    const spy = spyOn(logger, "warn").mockImplementation(((data: Record<string, unknown>, msg?: string) => {
      warnings.push({ data, msg: msg ?? "" })
    }) as never)
    spies.push(spy)
    return warnings
  }

  function seedCheckout(monitor: PoolMonitor, query: string) {
    const client = { _activeQuery: { text: query } } as unknown as PoolClient
    const site = {
      stack: "Error: pool checkout\n    at handler (/app/apps/backend/src/features/streams/service.ts:10:2)",
    } as Error
    monitor["checkouts"].get("main")!.set(client, { acquiredAt: Date.now() - 5, site } as never)
  }

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore()
  })

  test("should attach holder details at 90% utilization with no waiting clients", () => {
    const warnings = captureWarnings()
    const monitor = new PoolMonitor({ main: fakePool(30, 30, 3) }, { disableLogging: true })
    seedCheckout(monitor, "select slow_query")

    monitor["logAllPoolStats"]()

    expect(warnings).toHaveLength(1)
    expect({ msg: warnings[0]!.msg, held: warnings[0]!.data.held }).toEqual({
      msg: "Pool 'main' utilization at 90%",
      held: 1,
    })
    const holder = warnings[0]!.data.holder0 as { query: string; site: string[]; heldMs: number }
    expect({ query: holder.query, hasSite: holder.site.length > 0 }).toEqual({
      query: "select slow_query",
      hasSite: true,
    })
  })

  test("should omit holder details below 90% utilization", () => {
    const warnings = captureWarnings()
    const monitor = new PoolMonitor({ main: fakePool(30, 30, 5) }, { disableLogging: true })
    seedCheckout(monitor, "select fast_query")

    monitor["logAllPoolStats"]()

    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.msg).toBe("Pool 'main' utilization at 83%")
    expect(warnings[0]!.data.held).toBeUndefined()
    expect(warnings[0]!.data.holder0).toBeUndefined()
  })

  test("should skip checkout instrumentation when tracking is disabled", () => {
    const warnings = captureWarnings()
    const pool = fakePool(30, 30, 3)
    const connect = pool.connect
    const monitor = new PoolMonitor({ main: pool }, { disableLogging: true, trackCheckouts: false })

    monitor["logAllPoolStats"]()

    expect({
      connectUnchanged: pool.connect === connect,
      held: warnings[0]?.data.held,
      msg: warnings[0]?.msg,
    }).toEqual({
      connectUnchanged: true,
      held: 0,
      msg: "Pool 'main' utilization at 90%",
    })
  })
})
