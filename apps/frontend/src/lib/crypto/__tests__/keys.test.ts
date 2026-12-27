import { describe, expect, it } from "vitest"
import { generateUIK, unwrapPrivate, wrapPrivate, WRONG_IDENTITY_KEY_MESSAGE } from "../keys"
import { deriveKEK, generateSalt, DEFAULT_KDF_PARAMS } from "../passphrase"
import { encryptPayload, decryptPayloadAsString } from "@threahq/crypto"

const FAST_PARAMS = { ...DEFAULT_KDF_PARAMS, m: 8 * 1024, t: 1 }

describe("UIK lifecycle", () => {
  it("wraps and unwraps the private key correctly with the same passphrase", async () => {
    const uik = await generateUIK()
    const salt = generateSalt()
    const kek = await deriveKEK("correct-horse-battery-staple", salt, FAST_PARAMS)

    const wrapped = await wrapPrivate(uik.privateKey, kek)
    expect(wrapped.length).toBeGreaterThan(13)
    expect(wrapped[0]).toBe(1)

    const kekAgain = await deriveKEK("correct-horse-battery-staple", salt, FAST_PARAMS)
    const unwrapped = await unwrapPrivate(wrapped, kekAgain, uik.publicKey)

    const { envelope } = await encryptPayload({
      payload: "secret",
      recipients: [{ recipientKeyId: "e2ek_self", publicKey: uik.publicKey }],
    })
    const decoded = await decryptPayloadAsString({
      envelope,
      privateKey: unwrapped,
      recipientKeyId: "e2ek_self",
    })
    expect(decoded).toBe("secret")
  })

  it("fails to unwrap with a wrong passphrase", async () => {
    const uik = await generateUIK()
    const salt = generateSalt()
    const kek = await deriveKEK("right-passphrase", salt, FAST_PARAMS)
    const wrapped = await wrapPrivate(uik.privateKey, kek)

    const wrongKek = await deriveKEK("wrong-passphrase", salt, FAST_PARAMS)
    await expect(unwrapPrivate(wrapped, wrongKek, uik.publicKey)).rejects.toThrow()
  })

  it("rejects a bundle with an unsupported version byte", async () => {
    const uik = await generateUIK()
    const salt = generateSalt()
    const kek = await deriveKEK("p", salt, FAST_PARAMS)
    const wrapped = await wrapPrivate(uik.privateKey, kek)
    const tampered = new Uint8Array(wrapped)
    tampered[0] = 99
    await expect(unwrapPrivate(tampered, kek, uik.publicKey)).rejects.toThrow(/Unsupported private bundle version/)
  })

  it("should refuse a slot that unwraps a different identity key than the ring's public key", async () => {
    const uik = await generateUIK()
    const other = await generateUIK()
    const kek = await deriveKEK("p", generateSalt(), FAST_PARAMS)
    const wrapped = await wrapPrivate(other.privateKey, kek)
    await expect(unwrapPrivate(wrapped, kek, uik.publicKey)).rejects.toThrow(WRONG_IDENTITY_KEY_MESSAGE)
  })
})
