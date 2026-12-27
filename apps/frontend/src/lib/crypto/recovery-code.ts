import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { deriveHkdfKek, unwrapPrivate, wrapPrivate } from "./keys"
import { generateSalt } from "./passphrase"

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const CODE_BYTES = 20
const CODE_CHARS = 32
const GROUP_SIZE = 4
const RECOVERY_SLOT_INFO = "threa-e2e-recovery-slot-v1"

const CROCKFORD_ALIASES: Record<string, string> = { O: "0", I: "1", L: "1" }

export class InvalidRecoveryCodeError extends Error {
  constructor() {
    super(`A recovery code is ${CODE_CHARS} letters and numbers`)
    this.name = "InvalidRecoveryCodeError"
  }
}

function encodeCrockford(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ""
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += CROCKFORD_ALPHABET[(value << (5 - bits)) & 31]
  return out
}

function decodeCrockford(chars: string): Uint8Array {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of chars) {
    const index = CROCKFORD_ALPHABET.indexOf(char)
    if (index < 0) throw new InvalidRecoveryCodeError()
    value = ((value << 5) | index) & 0xffff
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

function formatGroups(chars: string): string {
  return chars.match(new RegExp(`.{1,${GROUP_SIZE}}`, "g"))!.join("-")
}

export interface RecoveryCode {
  code: string
  bytes: Uint8Array
}

export function generateRecoveryCode(): RecoveryCode {
  const bytes = new Uint8Array(CODE_BYTES)
  crypto.getRandomValues(bytes)
  return { code: formatGroups(encodeCrockford(bytes)), bytes }
}

export function parseRecoveryCode(input: string): Uint8Array {
  const chars = input
    .toUpperCase()
    .replace(/[\s\-_]/g, "")
    .replace(/[OIL]/g, (char) => CROCKFORD_ALIASES[char]!)
  if (chars.length !== CODE_CHARS) throw new InvalidRecoveryCodeError()
  return decodeCrockford(chars)
}

export async function wrapPrivateKeyWithRecoveryCode(
  privateKey: CryptoKey,
  codeBytes: Uint8Array
): Promise<{ wrappedPrivate: string; kdfSalt: string }> {
  const salt = generateSalt()
  const kek = await deriveHkdfKek(codeBytes, salt, RECOVERY_SLOT_INFO)
  return { wrappedPrivate: bytesToBase64(await wrapPrivate(privateKey, kek)), kdfSalt: bytesToBase64(salt) }
}

export async function unwrapPrivateKeyWithRecoveryCode(
  slot: { wrappedPrivate: string; kdfSalt: string },
  codeBytes: Uint8Array,
  expectedPublicKey: Uint8Array
): Promise<CryptoKey> {
  const kek = await deriveHkdfKek(codeBytes, base64ToBytes(slot.kdfSalt), RECOVERY_SLOT_INFO)
  return unwrapPrivate(base64ToBytes(slot.wrappedPrivate), kek, expectedPublicKey)
}
