import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { unwrapPrivate, wrapPrivate } from "./keys"

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(n)
  crypto.getRandomValues(b)
  return b
}

function buf(x: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(x)
}

async function importPrfKek(prfSecret: Uint8Array): Promise<CryptoKey> {
  if (prfSecret.byteLength < 32) throw new Error("PRF secret must be at least 32 bytes")
  return crypto.subtle.importKey("raw", prfSecret.slice(0, 32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
}

export async function wrapPrivateKeyWithPrf(privateKey: CryptoKey, prfSecret: Uint8Array): Promise<string> {
  const kek = await importPrfKek(prfSecret)
  return bytesToBase64(await wrapPrivate(privateKey, kek))
}

export async function unwrapPrivateKeyWithPrf(bundleB64: string, prfSecret: Uint8Array): Promise<CryptoKey> {
  const kek = await importPrfKek(prfSecret)
  return unwrapPrivate(base64ToBytes(bundleB64), kek)
}

export function isWebAuthnAvailable(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials?.create
}

export async function isPlatformAuthenticatorAvailable(): Promise<boolean> {
  if (!isWebAuthnAvailable()) return false
  try {
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
  } catch {
    return false
  }
}

export interface PrfRegistration {
  credentialId: string
  prfSalt: string
  prfSecret: Uint8Array
}

export async function registerPrfCredential(opts: {
  rpId: string
  rpName: string
  userId: Uint8Array
  userName: string
}): Promise<PrfRegistration> {
  const created = (await navigator.credentials.create({
    publicKey: {
      rp: { id: opts.rpId, name: opts.rpName },
      user: { id: buf(opts.userId), name: opts.userName, displayName: opts.userName },
      challenge: randomBytes(32),
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      extensions: { prf: {} },
    },
  })) as PublicKeyCredential | null
  if (!created) throw new Error("Biometric setup was cancelled")

  const credentialId = bytesToBase64(new Uint8Array(created.rawId))
  const prfSalt = bytesToBase64(randomBytes(32))
  const prfSecret = await getPrfSecret(credentialId, prfSalt)
  return { credentialId, prfSalt, prfSecret }
}

export function registerDeviceBiometric(userId: string): Promise<PrfRegistration> {
  return registerPrfCredential({
    rpId: window.location.hostname,
    rpName: "Threa",
    userId: new TextEncoder().encode(userId),
    userName: userId,
  })
}

export async function getPrfSecret(credentialIdB64: string, prfSaltB64: string): Promise<Uint8Array> {
  const asserted = (await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ type: "public-key", id: buf(base64ToBytes(credentialIdB64)) }],
      userVerification: "required",
      extensions: { prf: { eval: { first: buf(base64ToBytes(prfSaltB64)) } } },
    },
  })) as PublicKeyCredential | null
  if (!asserted) throw new Error("Biometric unlock was cancelled")
  const ext = asserted.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }
  const first = ext.prf?.results?.first
  if (!first) throw new Error("This device's authenticator didn't return a biometric secret")
  return new Uint8Array(first)
}
