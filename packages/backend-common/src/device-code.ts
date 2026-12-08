import { createHash, randomBytes, randomInt } from "node:crypto"

// No vowels or look-alikes (0/O, 1/I/L), so a code read aloud or typed from a
// phone screen survives. 8 characters from 28 symbols: ~3.8e11 combinations,
// only meaningful while a request is pending (15 minutes) and only reachable
// through a rate-limited lookup.
export const USER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXYZ23456789"
export const USER_CODE_LENGTH = 8

/** The secret an RFC 8628 device holds and polls with; only its hash is stored. */
export function mintDeviceCode(): string {
  return randomBytes(32).toString("base64url")
}

export function hashDeviceCode(deviceCode: string): string {
  return createHash("sha256").update(deviceCode).digest("hex")
}

export function mintUserCode(): string {
  let code = ""
  for (let i = 0; i < USER_CODE_LENGTH; i++) code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]
  return code
}

/** `ABCD-EFGH` and `abcdefgh` both name the same code. */
export function normalizeUserCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "")
}

export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}
