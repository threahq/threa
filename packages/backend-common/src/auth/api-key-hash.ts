import { createHash, timingSafeEqual } from "crypto"

const STORED_KEY_PREFIX_LENGTH = 8

export function hashApiKey(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

export function verifyApiKey(value: string, row: { keyHash: string }): boolean {
  const valueHash = Buffer.from(hashApiKey(value), "hex")
  const storedHash = Buffer.from(row.keyHash, "hex")
  return storedHash.length === valueHash.length && timingSafeEqual(storedHash, valueHash)
}

/** The identifying slice stored beside a key's hash: the characters right after its key-type prefix. */
export function splitKeyPrefix(value: string, typePrefix: string): string {
  return value.slice(typePrefix.length, typePrefix.length + STORED_KEY_PREFIX_LENGTH)
}

export function findMissingScope<S extends string>(granted: ReadonlySet<string>, required: readonly S[]): S | null {
  return required.find((scope) => !granted.has(scope)) ?? null
}
