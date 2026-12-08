import { describe, expect, test } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import { createOpsAccessMiddleware } from "./ops-access"

interface MockResponse {
  statusCode: number
  body: unknown
}

function createReq(remoteAddress: string, headers: Request["headers"] = {}): Request {
  return {
    ip: "should-not-be-used",
    headers,
    socket: { remoteAddress },
  } as unknown as Request
}

function createRes(): Response & MockResponse {
  return {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    },
  } as Response & MockResponse
}

describe("createOpsAccessMiddleware", () => {
  test("blocks non-internal addresses", () => {
    const middleware = createOpsAccessMiddleware()
    const req = createReq("8.8.8.8")
    const res = createRes()
    let nextCalled = false
    const next: NextFunction = () => {
      nextCalled = true
    }

    middleware(req, res, next)

    expect(nextCalled).toBe(false)
    expect(res.statusCode).toBe(403)
  })

  test("uses TCP peer address, not req.ip (which trusts X-Forwarded-For via trust proxy)", () => {
    const middleware = createOpsAccessMiddleware()
    // socket.remoteAddress is the real TCP peer (public IP),
    // even if req.ip is spoofed to loopback via X-Forwarded-For
    const req = createReq("8.8.8.8", { "x-forwarded-for": "127.0.0.1" } as Request["headers"])
    const res = createRes()
    let nextCalled = false
    const next: NextFunction = () => {
      nextCalled = true
    }

    middleware(req, res, next)

    expect(nextCalled).toBe(false)
    expect(res.statusCode).toBe(403)
  })
})
