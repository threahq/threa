import { describe, expect, test } from "bun:test"
import { hashApiKey, splitKeyPrefix, verifyApiKey } from "./api-key-hash"

const value = "threa_uk_abcdefgh-fixture-secret"
const storedHash = "8ad91a8e8035c20f22fdb0206b00c4a58bcd85f9aba7f664cdd775ca28b152ef"

describe("api key primitives", () => {
  test("should hash and slice exactly as the keys already stored were", () => {
    expect({ hash: hashApiKey(value), prefix: splitKeyPrefix(value, "threa_uk_") }).toEqual({
      hash: storedHash,
      prefix: "abcdefgh",
    })
  })

  test("should verify only the value whose hash is stored", () => {
    expect({
      matching: verifyApiKey(value, { keyHash: storedHash }),
      otherValue: verifyApiKey(`${value}x`, { keyHash: storedHash }),
      malformedHash: verifyApiKey(value, { keyHash: "00" }),
    }).toEqual({ matching: true, otherValue: false, malformedHash: false })
  })
})
