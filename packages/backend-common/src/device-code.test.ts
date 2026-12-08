import { describe, expect, test } from "bun:test"
import { formatUserCode, mintUserCode, normalizeUserCode, USER_CODE_ALPHABET, USER_CODE_LENGTH } from "./device-code"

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
})
