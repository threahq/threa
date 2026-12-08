import { describe, expect, it } from "bun:test"
import type { Request, Response } from "express"
import { HttpError } from "@threahq/backend-common"
import { PERF_CAPTURE_MAX_SAMPLES } from "@threahq/types"
import { createPerfDiagnosticsHandlers } from "./handlers"
import type { PerfDiagnosticsService } from "./service"

const captured: unknown[] = []
const service = {
  createCapture: async (args: { capture: unknown }) => {
    captured.push(args.capture)
    return { id: "perfcap_x" }
  },
} as unknown as PerfDiagnosticsService

const handlers = createPerfDiagnosticsHandlers({ perfDiagnosticsService: service })

function request(body: unknown): Request {
  return { body, workspaceId: "ws_1", user: { id: "usr_1" } } as unknown as Request
}

function response(): Response & { statusCode: number | null; body: unknown } {
  const res = {
    statusCode: null as number | null,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(payload: unknown) {
      res.body = payload
      return res
    },
  }
  return res as unknown as Response & { statusCode: number | null; body: unknown }
}

const validCapture = {
  captureId: "cap_1",
  appVersion: "1.2.3",
  deviceClass: "mid",
  startedAt: "2026-08-02T09:00:00.000Z",
  samples: [{ name: "bootstrap.fetch", at: 1, value: 12 }],
}

async function failure(body: unknown): Promise<HttpError> {
  try {
    await handlers.create(request(body), response())
  } catch (err) {
    return err as HttpError
  }
  throw new Error("expected the handler to reject")
}

describe("perf-capture create handler", () => {
  it("should retain timeline read and background write measurements on upload", async () => {
    const samples = [
      { name: "timeline.rangeReadStarted", at: 1, count: 1 },
      { name: "timeline.rangeRead", at: 2, value: 4 },
      { name: "timeline.rangeRows", at: 3, value: 50 },
      { name: "timeline.unsentReadStarted", at: 4, count: 1 },
      { name: "timeline.unsentRead", at: 5, value: 6 },
      { name: "timeline.unsentRows", at: 6, value: 0 },
      { name: "stream.appendStarted", at: 7, count: 1 },
      { name: "stream.appendTx", at: 8, value: 3 },
      { name: "stream.patchStarted", at: 9, count: 1 },
      { name: "stream.eventPatch", at: 10, value: 2 },
    ]
    const res = response()
    await handlers.create(request({ ...validCapture, samples }), res)
    expect({ statusCode: res.statusCode, capture: captured.at(-1) }).toEqual({
      statusCode: 201,
      capture: { ...validCapture, samples },
    })
  })

  it("drops samples with unknown mark names and stores the rest", async () => {
    // A Pages deploy runs ahead of Railway, so a client one release ahead may
    // send names this build's closed set doesn't know — the capture survives,
    // the unknown samples never enter storage.
    const res = response()
    await handlers.create(
      request({
        ...validCapture,
        samples: [
          { name: "bootstrap.fetch", at: 1, value: 12 },
          { name: "future.unknownMark", at: 2, value: 3 },
        ],
      }),
      res
    )
    expect({
      statusCode: res.statusCode,
      samples: (captured.at(-1) as { samples: { name: string }[] }).samples.map((s) => s.name),
    }).toEqual({ statusCode: 201, samples: ["bootstrap.fetch"] })
  })

  it("rejects a capture over the sample cap", async () => {
    const samples = Array.from({ length: PERF_CAPTURE_MAX_SAMPLES + 1 }, (_, i) => ({ name: "liveQuery.rerun", at: i }))
    const err = await failure({ ...validCapture, samples })
    expect({ status: err.status, code: err.code }).toEqual({ status: 400, code: "VALIDATION_ERROR" })
  })

  it("rejects unknown top-level fields", async () => {
    const err = await failure({ ...validCapture, streamId: "stream_1" })
    expect({ status: err.status, code: err.code }).toEqual({ status: 400, code: "VALIDATION_ERROR" })
  })
})
