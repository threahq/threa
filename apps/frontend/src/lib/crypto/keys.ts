import {
  bytesToBase64,
  exportPrivateKey,
  exportPublicKey,
  generateKeyPair,
  importRecipientPrivateKey,
} from "@threahq/crypto"

export const WRONG_IDENTITY_KEY_MESSAGE =
  "This unlocked a different encryption key than the one your account uses now. Try another way to unlock."

const PRIVATE_BUNDLE_VERSION = 1
const IV_LENGTH = 12

export interface UserIdentityKey {
  publicKey: Uint8Array
  privateKey: CryptoKey
}

export async function generateUIK(): Promise<UserIdentityKey> {
  const pair = await generateKeyPair()
  const publicKey = await exportPublicKey(pair.publicKey)
  return {
    publicKey,
    privateKey: pair.privateKey,
  }
}

export async function deriveHkdfKek(ikm: Uint8Array, salt: Uint8Array, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new Uint8Array(ikm), "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(salt), info: new TextEncoder().encode(info) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

export async function wrapPrivate(privateKey: CryptoKey, kek: CryptoKey): Promise<Uint8Array> {
  const privBytes = await exportPrivateKey(privateKey)
  const iv = new Uint8Array(IV_LENGTH)
  crypto.getRandomValues(iv)

  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, privBytes))

  const bundle = new Uint8Array(1 + IV_LENGTH + ciphertext.length)
  bundle[0] = PRIVATE_BUNDLE_VERSION
  bundle.set(iv, 1)
  bundle.set(ciphertext, 1 + IV_LENGTH)
  return bundle
}

export async function unwrapPrivate(
  bundle: Uint8Array,
  kek: CryptoKey,
  expectedPublicKey: Uint8Array
): Promise<CryptoKey> {
  if (bundle.length < 1 + IV_LENGTH + 1) {
    throw new Error("Wrapped private bundle is too short")
  }
  const version = bundle[0]
  if (version !== PRIVATE_BUNDLE_VERSION) {
    throw new Error(`Unsupported private bundle version: ${version}`)
  }
  const iv = bundle.slice(1, 1 + IV_LENGTH)
  const ciphertext = bundle.slice(1 + IV_LENGTH)
  const privBytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, kek, ciphertext))
  const privateKey = await importRecipientPrivateKey(privBytes, { extractable: true })
  const jwk = await crypto.subtle.exportKey("jwk", privateKey)
  if (jwk.x !== bytesToBase64Url(expectedPublicKey)) throw new Error(WRONG_IDENTITY_KEY_MESSAGE)
  return privateKey
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export async function fingerprintPublicKey(publicKey: Uint8Array): Promise<string> {
  const input = new Uint8Array(publicKey)
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input))
  const hex = Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")
  return hex.match(/.{1,4}/g)!.join(" ")
}
