import { describe, expect, spyOn, test } from "bun:test"

import { logger } from "../logger"
import { PostHogLogShipper, type PostHogLogShipperParams } from "./otlp-logs"

interface RecordedCall {
  url: string
  init: RequestInit
}

function createShipper(overrides: Partial<PostHogLogShipperParams> = {}): {
  shipper: PostHogLogShipper
  calls: RecordedCall[]
  responses: Array<() => Response>
} {
  const calls: RecordedCall[] = []
  const responses: Array<() => Response> = []
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    const factory = responses.shift()
    return factory ? factory() : new Response(null, { status: 200 })
  }) as typeof fetch

  const shipper = new PostHogLogShipper({
    config: { projectToken: "phc_test", host: "https://eu.i.posthog.com", logsLevel: "warn" },
    service: "backend",
    region: "eu-north-1",
    environment: "production",
    fetchImpl,
    maxBatch: 100,
    maxQueue: 1000,
    flushIntervalMs: 1_000_000,
    ...overrides,
  })

  return { shipper, calls, responses }
}

describe("PostHogLogShipper", () => {
  test("posts the full OTLP request for one info line", async () => {
    const { shipper, calls } = createShipper()
    shipper.write(
      JSON.stringify({
        level: 30,
        time: 1_700_000_000_000,
        msg: "hello",
        pid: 1,
        hostname: "h",
        workspaceId: "ws_1",
      })
    )
    await shipper.flush()

    const call = calls[0]!
    const headers = Object.fromEntries(new Headers(call.init.headers as HeadersInit))
    expect({ url: call.url, headers, body: JSON.parse(call.init.body as string) }).toEqual({
      url: "https://eu.i.posthog.com/i/v1/logs",
      headers: { authorization: "Bearer phc_test", "content-type": "application/json" },
      body: {
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "threa-backend" } },
                { key: "deployment.environment", value: { stringValue: "production" } },
                { key: "cloud.region", value: { stringValue: "eu-north-1" } },
              ],
            },
            scopeLogs: [
              {
                scope: { name: "pino" },
                logRecords: [
                  {
                    timeUnixNano: "1700000000000000000",
                    severityNumber: 9,
                    severityText: "INFO",
                    body: { stringValue: "hello" },
                    attributes: [{ key: "workspaceId", value: { stringValue: "ws_1" } }],
                  },
                ],
              },
            ],
          },
        ],
      },
    })

    await shipper.shutdown()
  })

  test("drops the oldest queued record on overflow and counts it", async () => {
    const { shipper, calls } = createShipper({ maxQueue: 2 })

    shipper.write(JSON.stringify({ level: 30, time: 1, msg: "first" }))
    shipper.write(JSON.stringify({ level: 30, time: 2, msg: "second" }))
    shipper.write(JSON.stringify({ level: 30, time: 3, msg: "third" }))

    expect(shipper.stats()).toEqual({ queued: 2, droppedForOverflow: 1, droppedForParse: 0, droppedBatches: 0 })

    await shipper.flush()
    const body = JSON.parse(calls[0]!.init.body as string)
    const msgs = body.resourceLogs[0].scopeLogs[0].logRecords.map(
      (record: { body: { stringValue: string } }) => record.body.stringValue
    )
    expect(msgs).toEqual(["second", "third"])

    await shipper.shutdown()
  })

  test("retries once after a failing response, then drops the batch", async () => {
    const { shipper, calls, responses } = createShipper()
    responses.push(() => new Response(null, { status: 500 }))
    responses.push(() => new Response(null, { status: 500 }))

    shipper.write(JSON.stringify({ level: 50, time: 1, msg: "boom" }))
    await shipper.flush()

    expect(calls.length).toBe(2)
    expect(shipper.stats()).toEqual({ queued: 0, droppedForOverflow: 0, droppedForParse: 0, droppedBatches: 1 })

    await shipper.shutdown()
  })

  test("should not call the pino logger when a batch post fails or a line is dropped", async () => {
    const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const
    const spies = levels.map((level) => spyOn(logger, level))
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      const { shipper } = createShipper({
        maxQueue: 1,
        fetchImpl: (async () => {
          throw new Error("network down")
        }) as unknown as typeof fetch,
      })
      shipper.write("not json")
      shipper.write("42")
      shipper.write(JSON.stringify({ level: 50, time: 1, msg: "first" }))
      shipper.write(JSON.stringify({ level: 50, time: 2, msg: "second" }))
      await shipper.flush()
      await shipper.shutdown()

      expect(Object.fromEntries(levels.map((level, i) => [level, spies[i]!.mock.calls.length]))).toEqual({
        trace: 0,
        debug: 0,
        info: 0,
        warn: 0,
        error: 0,
        fatal: 0,
      })
    } finally {
      for (const spy of spies) spy.mockRestore()
      stderr.mockRestore()
    }
  })

  test("should stay quiet on a clean shutdown and report only when logs were lost", async () => {
    const stderr = spyOn(process.stderr, "write").mockImplementation(() => true)
    try {
      const { shipper: clean } = createShipper()
      await clean.shutdown()
      expect(stderr).toHaveBeenCalledTimes(0)

      const { shipper: dirty } = createShipper({
        fetchImpl: (async () => {
          throw new Error("network down")
        }) as unknown as typeof fetch,
      })
      dirty.write(JSON.stringify({ level: 50, time: 1, msg: "lost" }))
      await dirty.shutdown()

      expect(stderr.mock.calls.map((call) => String(call[0])).join("\n")).toContain("logs were dropped or left queued")
    } finally {
      stderr.mockRestore()
    }
  })
})
