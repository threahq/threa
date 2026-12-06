import { describe, expect, test } from "bun:test"
import {
  formatUserCode,
  hashDeviceCode,
  mintDeviceCode,
  mintUserCode,
  normalizeUserCode,
  USER_CODE_ALPHABET,
  USER_CODE_LENGTH,
} from "./device-code"

describe("device codes", () => {
  test("a user code is eight symbols from the alphabet and round-trips through format and normalize", () => {
    const code = mintUserCode()
    const formatted = formatUserCode(code)

    expect({
      wellFormed: new RegExp(`^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`).test(code),
      formatted: /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(formatted),
      normalized: normalizeUserCode(formatted.toLowerCase()) === code,
    }).toEqual({ wellFormed: true, formatted: true, normalized: true })
  })

  test("normalize drops separators and case so a typed code matches the stored one", () => {
    expect(normalizeUserCode(" bcdf-ghjk ")).toBe("BCDFGHJK")
  })

  test("a device code is 32 random bytes in base64url and hashes to a stable SHA-256 hex digest", () => {
    const first = mintDeviceCode()
    const second = mintDeviceCode()

    expect({
      length: first.length,
      base64url: /^[A-Za-z0-9_-]+$/.test(first),
      distinct: first !== second,
      hash: hashDeviceCode("abc"),
    }).toEqual({
      length: 43,
      base64url: true,
      distinct: true,
      hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    })
  })
})
