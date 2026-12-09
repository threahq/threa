import { createHash, randomBytes, randomInt } from "node:crypto"

export const USER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXYZ23456789"
export const USER_CODE_LENGTH = 8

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

export function normalizeUserCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "")
}

export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}
