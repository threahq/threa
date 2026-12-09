import { describe, expect, test } from "bun:test"
import { readNonNegativeInt, readPositiveInt } from "./env"

describe("readPositiveInt", () => {
  test("returns the fallback when the variable is unset or blank", () => {
    expect([
      readPositiveInt({}, "POLL_MS", 500),
      readPositiveInt({ POLL_MS: "" }, "POLL_MS", 500),
      readPositiveInt({ POLL_MS: "  " }, "POLL_MS", 500),
      readPositiveInt({}, "POLL_MS"),
    ]).toEqual([500, 500, 500, undefined])
  })

  test("parses a positive integer, ignoring surrounding whitespace", () => {
    expect([
      readPositiveInt({ POLL_MS: "250" }, "POLL_MS", 500),
      readPositiveInt({ POLL_MS: " 7 " }, "POLL_MS"),
    ]).toEqual([250, 7])
  })

  test.each(["0", "-5", "5OO", "1.5", "1e3", "0x10", "abc", "99999999999999999999"])(
    "refuses %p instead of running the fallback",
    (raw) => {
      expect(() => readPositiveInt({ POLL_MS: raw }, "POLL_MS", 500)).toThrow(
        `POLL_MS must be a positive integer, got "${raw}"`
      )
    }
  )
})

describe("readNonNegativeInt", () => {
  test("accepts 0 as a deliberate value and falls back only when unset", () => {
    expect([
      readNonNegativeInt({ WARM: "0" }, "WARM", 15),
      readNonNegativeInt({ WARM: "3" }, "WARM", 15),
      readNonNegativeInt({}, "WARM", 15),
    ]).toEqual([0, 3, 15])
  })

  test.each(["-1", "two"])("refuses %p", (raw) => {
    expect(() => readNonNegativeInt({ WARM: raw }, "WARM", 15)).toThrow(
      `WARM must be a non-negative integer, got "${raw}"`
    )
  })
})
