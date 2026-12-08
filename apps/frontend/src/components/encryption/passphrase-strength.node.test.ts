import { describe, expect, it } from "vitest"
import { scorePassphrase } from "./passphrase-strength"

describe("scorePassphrase", () => {
  it("scores a short single-class passphrase as weak", () => {
    expect(scorePassphrase("abcdefghij").level).toBeLessThanOrEqual(1)
  })

  it("rewards mixing character classes", () => {
    const sameLengthSimple = scorePassphrase("aaaaaaaaaaaaaa").level
    const sameLengthMixed = scorePassphrase("Aa1!Aa1!Aa1!Aa").level
    expect(sameLengthMixed).toBeGreaterThan(sameLengthSimple)
  })

  it("caps at level 4 (strong)", () => {
    expect(scorePassphrase("AbCdEf1!".repeat(8)).level).toBe(4)
  })
})
