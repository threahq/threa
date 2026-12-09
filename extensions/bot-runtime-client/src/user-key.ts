import { argon2id } from "hash-wasm"
import { importRecipientPrivateKey, type WebCryptoKey } from "./crypto"

/** Argon2id parameters of the bundle from `GET /api/v1/workspaces/{ws}/me/e2e-key`; wire format shared with the web app. */

export interface KdfParams {
  algorithm: "argon2id"
  /** Memory cost in kibibytes (Argon2 `m`). */
  m: number
  /** Iteration count (Argon2 `t`). */
  t: number
  /** Parallelism degree (Argon2 `p`). */
  p: number
  /** Argon2 algorithm version. 19 = `0x13`, current as of RFC 9106. */
  version: number
}

export const DEFAULT_KDF_PARAMS: KdfParams = {
  algorithm: "argon2id",
  m: 64 * 1024,
  t: 3,
  p: 1,
  version: 19,
}

const KEK_LENGTH_BYTES = 32
const PRIVATE_BUNDLE_VERSION = 1
const IV_LENGTH = 12
const ARGON2_VERSION = 19

/** Returns the 32-byte AES-GCM key-encryption key, non-extractable. */
export async function deriveKEK(
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams = DEFAULT_KDF_PARAMS
): Promise<WebCryptoKey> {
  if (params.algorithm !== "argon2id") {
    throw new Error(`Unsupported KDF algorithm: ${params.algorithm}`)
  }
  if (params.version !== ARGON2_VERSION) {
    throw new Error(`Unsupported Argon2 version: ${params.version}`)
  }

  const raw = (await argon2id({
    password: passphrase,
    salt,
    iterations: params.t,
    parallelism: params.p,
    memorySize: params.m,
    hashLength: KEK_LENGTH_BYTES,
    outputType: "binary",
  })) as Uint8Array

  return crypto.subtle.importKey("raw", new Uint8Array(raw), { name: "AES-GCM" }, false, ["decrypt"])
}

/** The GCM tag rejected the derived KEK: a wrong passphrase, or a tampered bundle. */
export class WrongPassphraseError extends Error {
  constructor() {
    super("Wrapped private bundle did not open with this passphrase")
    this.name = "WrongPassphraseError"
  }
}

/**
 * Opens a `[version (1) | iv (12) | AES-GCM ciphertext]` bundle into the X25519 private key.
 * @throws WrongPassphraseError on a tag mismatch; a different error for a malformed or unsupported bundle.
 */
export async function unwrapPrivate(bundle: Uint8Array, kek: WebCryptoKey): Promise<WebCryptoKey> {
  if (bundle.length < 1 + IV_LENGTH + 1) {
    throw new Error("Wrapped private bundle is too short")
  }
  const version = bundle[0]
  if (version !== PRIVATE_BUNDLE_VERSION) {
    throw new Error(`Unsupported private bundle version: ${version}`)
  }
  const iv = bundle.slice(1, 1 + IV_LENGTH)
  const ciphertext = bundle.slice(1 + IV_LENGTH)
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, kek, ciphertext).catch(() => {
    throw new WrongPassphraseError()
  })
  const privBytes = new Uint8Array(plaintext)
  return importRecipientPrivateKey(privBytes)
}

export interface UnlockUserKeyInput {
  passphrase: string
  /** `encryptedPrivateBundle` exactly as the API returns it. */
  encryptedPrivateBundle: Uint8Array
  /** `kdfSalt` exactly as the API returns it. */
  kdfSalt: Uint8Array
  kdfParams: KdfParams
}

/** @throws WrongPassphraseError for a wrong passphrase or tampered bundle. */
export async function unlockUserKey(input: UnlockUserKeyInput): Promise<WebCryptoKey> {
  const kek = await deriveKEK(input.passphrase, input.kdfSalt, input.kdfParams)
  return unwrapPrivate(input.encryptedPrivateBundle, kek)
}
