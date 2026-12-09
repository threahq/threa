import { describe, expect, it } from "vitest"
import { generateUIK } from "../keys"
import { DEFAULT_KDF_PARAMS } from "../passphrase"
import { isValidPin, unwrapPrivateKeyWithPin, wrapPrivateKeyWithPin } from "../pin-device-key"

const FAST_PARAMS = { ...DEFAULT_KDF_PARAMS, m: 8 * 1024, t: 1 }

describe("isValidPin", () => {
  it("accepts 6–8 digit PINs and rejects everything else", () => {
    expect(isValidPin("123456")).toBe(true)
    expect(isValidPin("12345678")).toBe(true)
    expect(isValidPin("12345")).toBe(false)
    expect(isValidPin("123456789")).toBe(false)
    expect(isValidPin("12 456")).toBe(false)
    expect(isValidPin("abcdef")).toBe(false)
    expect(isValidPin("")).toBe(false)
  })
})

describe("wrapPrivateKeyWithPin / unwrapPrivateKeyWithPin", () => {
  it("round-trips the UIK private key under the correct PIN", async () => {
    const uik = await generateUIK()
    const wrapped = await wrapPrivateKeyWithPin(uik.privateKey, "135790", FAST_PARAMS)
    expect(wrapped.pinWrappedPrivate.length).toBeGreaterThan(0)
    expect(wrapped.pinSalt.length).toBeGreaterThan(0)

    const recovered = await unwrapPrivateKeyWithPin(wrapped, "135790")
    expect(recovered).toBeDefined()
    expect(recovered.extractable).toBe(true)
  })

  it("rejects the wrong PIN (AES-GCM tag check fails)", async () => {
    const uik = await generateUIK()
    const wrapped = await wrapPrivateKeyWithPin(uik.privateKey, "135790", FAST_PARAMS)
    await expect(unwrapPrivateKeyWithPin(wrapped, "999999")).rejects.toThrow()
  })
})
