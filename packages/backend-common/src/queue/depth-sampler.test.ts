import { afterEach, describe, expect, it, spyOn, mock } from "bun:test"
import type { Pool } from "pg"
import { QueueDepthSampler } from "./depth-sampler"
import type { QueueDepthMetrics } from "./metrics"
import { QueueRepository } from "./repository"
import { logger } from "../logger"

const pool = {} as Pool

function fakeGauge() {
  const values: Record<string, number> = {}
  return {
    values,
    set(labels: { queue: string }, value: number) {
      values[labels.queue] = value
    },
    reset() {
      for (const key of Object.keys(values)) delete values[key]
    },
  }
}

function createMetrics() {
  const metrics = { pending: fakeGauge(), dlq: fakeGauge(), oldestPendingAgeSeconds: fakeGauge() }
  return metrics satisfies QueueDepthMetrics
}

describe("QueueDepthSampler.sampleOnce", () => {
  afterEach(() => {
    mock.restore()
  })

  it("sets gauges from repo rows", async () => {
    const oldest = new Date(Date.now() - 30_000)
    spyOn(QueueRepository, "depthByQueue").mockResolvedValue([
      { queueName: "embedding", pending: 3, oldestPendingAt: oldest, dlq: 1 },
      { queueName: "naming", pending: 0, oldestPendingAt: null, dlq: 0 },
    ])
    const metrics = createMetrics()

    await new QueueDepthSampler({ pool, metrics }).sampleOnce()

    expect(metrics.pending.values).toEqual({ embedding: 3, naming: 0 })
    expect(metrics.dlq.values).toEqual({ embedding: 1, naming: 0 })
    const ages = metrics.oldestPendingAgeSeconds.values
    expect(ages.naming).toBe(0)
    expect(ages.embedding).toBeGreaterThanOrEqual(29)
    expect(ages.embedding).toBeLessThan(60)
  })

  it("zeroes gauges for queues absent from the sample", async () => {
    const depth = spyOn(QueueRepository, "depthByQueue")
      .mockResolvedValueOnce([{ queueName: "embedding", pending: 5, oldestPendingAt: new Date(), dlq: 2 }])
      .mockResolvedValueOnce([])
    const metrics = createMetrics()

    const sampler = new QueueDepthSampler({ pool, metrics })
    await sampler.sampleOnce()
    await sampler.sampleOnce()

    expect(depth).toHaveBeenCalledTimes(2)
    expect(metrics.pending.values).toEqual({ embedding: 0 })
    expect(metrics.dlq.values).toEqual({ embedding: 0 })
    expect(metrics.oldestPendingAgeSeconds.values).toEqual({ embedding: 0 })
  })

  it("swallows a failing sample, resets the gauges and logs the error", async () => {
    spyOn(QueueRepository, "depthByQueue")
      .mockResolvedValueOnce([{ queueName: "embedding", pending: 5, oldestPendingAt: null, dlq: 2 }])
      .mockRejectedValueOnce(new Error("db down"))
    const error = spyOn(logger, "error").mockImplementation(() => {})
    const metrics = createMetrics()

    const sampler = new QueueDepthSampler({ pool, metrics })
    await sampler.sampleOnce()
    await sampler.sampleOnce()

    expect(error).toHaveBeenCalled()
    expect({
      pending: metrics.pending.values,
      dlq: metrics.dlq.values,
      age: metrics.oldestPendingAgeSeconds.values,
    }).toEqual({ pending: {}, dlq: {}, age: {} })
  })
})

describe("QueueDepthSampler lifecycle", () => {
  it("start() samples on the ticker and stop() drains", async () => {
    const depth = spyOn(QueueRepository, "depthByQueue").mockResolvedValue([
      { queueName: "embedding", pending: 4, oldestPendingAt: null, dlq: 0 },
    ])
    const metrics = createMetrics()

    const sampler = new QueueDepthSampler({ pool, metrics }, { intervalMs: 5 })
    sampler.start()
    await new Promise((resolve) => setTimeout(resolve, 40))
    await sampler.stop()

    const calls = depth.mock.calls.length
    expect(calls).toBeGreaterThan(1)
    expect(metrics.pending.values.embedding).toBe(4)

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(depth.mock.calls.length).toBe(calls)
  })
})
