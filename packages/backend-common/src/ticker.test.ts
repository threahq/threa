import { describe, it, expect, afterEach, vi } from "bun:test"
import { Ticker } from "./ticker"

describe("Ticker", () => {
  let ticker: Ticker

  afterEach(() => {
    if (ticker?.isRunning()) {
      ticker.stop()
    }
  })

  describe("basic functionality", () => {
    it("should not execute if already at max concurrency", async () => {
      let resolveCallback: (() => void) | null = null
      const callback = vi.fn(async () => {
        await new Promise<void>((resolve) => {
          resolveCallback = resolve
        })
      })

      ticker = new Ticker({
        name: "test",
        intervalMs: 50,
        maxConcurrency: 1,
      })

      ticker.start(callback)

      await new Promise((resolve) => setTimeout(resolve, 60))

      expect(callback).toHaveBeenCalledTimes(1)
      expect(ticker.getInFlightCount()).toBe(1)

      await new Promise((resolve) => setTimeout(resolve, 60))

      expect(callback).toHaveBeenCalledTimes(1)

      resolveCallback!()

      await new Promise((resolve) => setTimeout(resolve, 100))

      expect(callback).toHaveBeenCalledTimes(2)

      ticker.stop()
    })
  })

  describe("error handling", () => {
    it("should continue ticking after callback error", async () => {
      let callCount = 0
      const callback = vi.fn(async () => {
        callCount++
        if (callCount === 1) {
          throw new Error("First call fails")
        }
      })

      ticker = new Ticker({
        name: "test",
        intervalMs: 50,
        maxConcurrency: 1,
      })

      ticker.start(callback)

      await new Promise((resolve) => setTimeout(resolve, 130))

      ticker.stop()

      expect(callback.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  describe("drain", () => {
    it("should wait for all in-flight callbacks to complete", async () => {
      let completed = 0

      const callback = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        completed++
      })

      ticker = new Ticker({
        name: "test",
        intervalMs: 20,
        maxConcurrency: 3,
      })

      ticker.start(callback)

      await new Promise((resolve) => setTimeout(resolve, 50))

      ticker.stop()

      const inFlight = ticker.getInFlightCount()
      expect(inFlight).toBeGreaterThan(0)

      await ticker.drain()

      expect(ticker.getInFlightCount()).toBe(0)
      expect(completed).toBe(inFlight)
    })
  })
})
