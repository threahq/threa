import { describe, expect, test } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import { HttpError } from "../errors"
import type { AnalyticsEvent, AnalyticsReporter, ExceptionContext } from "../posthog/reporter"
import { createErrorHandler } from "./error-handler"

function makeRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.body = body
      return this
    },
  }
  return res as unknown as Response & { statusCode: number; body: unknown }
}

function makeRecordingReporter(): AnalyticsReporter & { calls: { error: unknown; context?: ExceptionContext }[] } {
  const calls: { error: unknown; context?: ExceptionContext }[] = []
  return {
    calls,
    captureException(error: unknown, context?: ExceptionContext) {
      calls.push({ error, context })
    },
    captureEvent(_event: AnalyticsEvent) {},
    async shutdown() {},
  }
}

const req = { path: "/x", method: "GET" } as unknown as Request
const next = (() => {}) as unknown as NextFunction

describe("errorHandler", () => {
  test("answers a body-parser failure with its 4xx status and a stable code, never reporting it", () => {
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })
    const bodyParserError = (type: string, status: number) =>
      Object.assign(new Error("Unexpected token n in JSON at position 1: {not json"), { type, status })
    const answer = (err: Error) => {
      const res = makeRes()
      errorHandler(err, req, res, next)
      return { status: res.statusCode, body: res.body }
    }

    expect({
      malformed: answer(bodyParserError("entity.parse.failed", 400)),
      oversized: answer(bodyParserError("entity.too.large", 413)),
      charset: answer(bodyParserError("charset.unsupported", 415)),
      aborted: answer(bodyParserError("request.aborted", 400)),
      reported: reporter.calls,
    }).toEqual({
      malformed: { status: 400, body: { error: "Request body is not valid JSON", code: "INVALID_PAYLOAD" } },
      oversized: { status: 413, body: { error: "Request body is too large", code: "PAYLOAD_TOO_LARGE" } },
      charset: { status: 415, body: { error: "Request body could not be read", code: "INVALID_PAYLOAD" } },
      aborted: { status: 400, body: { error: "Request body could not be read", code: "INVALID_PAYLOAD" } },
      reported: [],
    })
  })

  test("leaves an error that only looks like a body-parser failure alone", () => {
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })
    const res = makeRes()
    const err = Object.assign(new Error("upstream said no"), { type: "upstream.rejected", status: 409 })

    errorHandler(err, req, res, next)

    expect({ status: res.statusCode, body: res.body, reported: reporter.calls.map((call) => call.error) }).toEqual({
      status: 500,
      body: { error: "Internal server error", code: "INTERNAL_ERROR" },
      reported: [err],
    })
  })

  test("formats an HttpError with status, message, code, and details", () => {
    const res = makeRes()
    const errorHandler = createErrorHandler({ analyticsReporter: makeRecordingReporter() })

    errorHandler(
      new HttpError("Validation failed", {
        status: 400,
        code: "VALIDATION_ERROR",
        details: { name: ["Required"] },
      }),
      req,
      res,
      next
    )

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: { name: ["Required"] },
    })
  })

  test("omits code and details when not provided", () => {
    const res = makeRes()
    const errorHandler = createErrorHandler({ analyticsReporter: makeRecordingReporter() })

    errorHandler(new HttpError("Nope", { status: 404 }), req, res, next)

    expect(res.statusCode).toBe(404)
    expect(res.body).toEqual({ error: "Nope" })
  })

  test("surfaces unknown errors as a 500", () => {
    const res = makeRes()
    const errorHandler = createErrorHandler({ analyticsReporter: makeRecordingReporter() })

    errorHandler(new Error("boom"), req, res, next)

    expect(res.statusCode).toBe(500)
    expect(res.body).toEqual({ error: "Internal server error", code: "INTERNAL_ERROR" })
  })

  test("should capture an unexpected error with the request identity when the user is authenticated", () => {
    const res = makeRes()
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })
    const err = new Error("boom")
    const req = {
      path: "/x",
      method: "GET",
      authUser: { id: "user_01JQ8ZP4K6", email: "a@example.com", firstName: null, lastName: null, permissions: null },
    } as unknown as Request

    errorHandler(err, req, res, next)

    expect(reporter.calls).toEqual([
      {
        error: err,
        context: { distinctId: "user_01JQ8ZP4K6", properties: { path: "/x", method: "GET", status_code: 500 } },
      },
    ])
  })

  test("should replace entity ids in the reported path", () => {
    const res = makeRes()
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })
    const err = new Error("boom")
    const req = {
      path: "/api/streams/stream_01JQ8ZP4K6/read-state",
      method: "POST",
    } as unknown as Request

    errorHandler(err, req, res, next)

    expect(reporter.calls).toEqual([
      {
        error: err,
        context: { properties: { path: "/api/streams/:id/read-state", method: "POST", status_code: 500 } },
      },
    ])
  })

  test("should capture with no distinct id when unauthenticated", () => {
    const res = makeRes()
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })
    const err = new Error("boom")

    errorHandler(err, req, res, next)

    expect(reporter.calls).toEqual([
      {
        error: err,
        context: { properties: { path: "/x", method: "GET", status_code: 500 } },
      },
    ])
  })

  test("should not capture an HttpError", () => {
    const res = makeRes()
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter })

    errorHandler(new HttpError("Nope", { status: 404 }), req, res, next)

    expect(reporter.calls).toEqual([])
  })

  test("should report an anonymous request's failure by route template, method and error code only", () => {
    const res = makeRes()
    const reporter = makeRecordingReporter()
    const errorHandler = createErrorHandler({ analyticsReporter: reporter, isAnonymous: () => true })
    const req = {
      path: "/api/workspaces/ws_01SECRET/push/test/push_test_01SECRET",
      method: "GET",
      authUser: { id: "user_01SECRET", email: "a@example.com", firstName: null, lastName: null, permissions: null },
    } as unknown as Request

    errorHandler(Object.assign(new Error("timeout for user_01SECRET"), { code: "57014" }), req, res, next)

    expect({ status: res.statusCode, body: res.body, calls: reporter.calls }).toEqual({
      status: 500,
      body: { error: "Internal server error", code: "INTERNAL_ERROR" },
      calls: [
        {
          error: new Error("Unhandled error (57014)"),
          context: {
            properties: {
              path: "/api/workspaces/:id/push/test/:id",
              method: "GET",
              status_code: 500,
              error_code: "57014",
            },
          },
        },
      ],
    })
  })
})
