import { describe, expect, it } from "vitest"
import { ApiError } from "@/api/client"
import {
  QUERY_LOAD_STATE,
  getQueryLoadState,
  isRecoverableBootstrapError,
  isTerminalBootstrapError,
  shouldSuppressBootstrapError,
} from "./query-load-state"

describe("getQueryLoadState", () => {
  it("returns fetching when query is pending and currently fetching", () => {
    expect(getQueryLoadState("pending", "fetching")).toBe(QUERY_LOAD_STATE.FETCHING)
  })
})

describe("isTerminalBootstrapError", () => {
  it("returns true for 403 and 404 API errors", () => {
    expect(isTerminalBootstrapError(new ApiError(403, "FORBIDDEN", "Forbidden"))).toBe(true)
    expect(isTerminalBootstrapError(new ApiError(404, "NOT_FOUND", "Not found"))).toBe(true)
  })
})

describe("isRecoverableBootstrapError", () => {
  it("returns true for rate limits, server errors, and transient non-api errors", () => {
    expect(isRecoverableBootstrapError(new ApiError(429, "RATE_LIMITED", "Slow down"))).toBe(true)
    expect(isRecoverableBootstrapError(new ApiError(503, "UNAVAILABLE", "Unavailable"))).toBe(true)
    expect(isRecoverableBootstrapError(new Error("socket closed"))).toBe(true)
  })
})

describe("shouldSuppressBootstrapError", () => {
  it("suppresses only recoverable errors when local data exists", () => {
    expect(shouldSuppressBootstrapError(new ApiError(429, "RATE_LIMITED", "Slow down"), true)).toBe(true)
    expect(shouldSuppressBootstrapError(new Error("socket closed"), true)).toBe(true)
    expect(shouldSuppressBootstrapError(new ApiError(404, "NOT_FOUND", "Not found"), true)).toBe(false)
    expect(shouldSuppressBootstrapError(new ApiError(429, "RATE_LIMITED", "Slow down"), false)).toBe(false)
    expect(shouldSuppressBootstrapError(null, true)).toBe(false)
  })
})
