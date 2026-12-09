import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { DEFAULT_KDF_PARAMS, deriveKEK, generateSalt, type KdfParams } from "./passphrase"
import { unwrapPrivate, wrapPrivate } from "./keys"

export const PIN_MIN_DIGITS = 6
export const PIN_MAX_DIGITS = 8

export const MAX_PIN_ATTEMPTS = 5

const PIN_PATTERN = new RegExp(`^\\d{${PIN_MIN_DIGITS},${PIN_MAX_DIGITS}}$`)

export function isValidPin(pin: string): boolean {
  return PIN_PATTERN.test(pin)
}

export interface PinWrappedKey {
  pinWrappedPrivate: string
  pinSalt: string
  pinKdfParams: KdfParams
}

export async function wrapPrivateKeyWithPin(
  privateKey: CryptoKey,
  pin: string,
  params: KdfParams = DEFAULT_KDF_PARAMS
): Promise<PinWrappedKey> {
  if (!isValidPin(pin)) throw new Error("PIN must be 6–8 digits")
  const salt = generateSalt()
  const kek = await deriveKEK(pin, salt, params)
  const bundle = await wrapPrivate(privateKey, kek)
  return { pinWrappedPrivate: bytesToBase64(bundle), pinSalt: bytesToBase64(salt), pinKdfParams: params }
}

export async function unwrapPrivateKeyWithPin(wrapped: PinWrappedKey, pin: string): Promise<CryptoKey> {
  const kek = await deriveKEK(pin, base64ToBytes(wrapped.pinSalt), wrapped.pinKdfParams)
  return unwrapPrivate(base64ToBytes(wrapped.pinWrappedPrivate), kek)
}
