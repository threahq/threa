import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { bytesToBase64Url, deriveHkdfKek, unwrapPrivate, wrapPrivate } from "./keys"

const PASSKEY_SLOT_INFO = "threa-e2e-passkey-slot-v1"
const PRF_SALT_BYTES = 32

export class PasskeyCancelledError extends Error {
  constructor() {
    super("The passkey prompt was closed")
    this.name = "PasskeyCancelledError"
  }
}

export class PasskeyAlreadyAddedError extends Error {
  constructor() {
    super("This passkey can already unlock encryption")
    this.name = "PasskeyAlreadyAddedError"
  }
}

export class PasskeyPrfUnsupportedError extends Error {
  constructor() {
    super("This passkey can't unlock encryption")
    this.name = "PasskeyPrfUnsupportedError"
  }
}

export interface PasskeyRegistration {
  credentialId: string
  prfSalt: string
  prfOutput: Uint8Array
  label: string
}

export interface PasskeySlotRef {
  credentialId: string
  prfSalt: string
}

type PrfExtensionOutput = { prf?: { enabled?: boolean; results?: { first?: BufferSource } } }

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(n)
  crypto.getRandomValues(bytes)
  return bytes
}

function prfFirst(credential: PublicKeyCredential): Uint8Array | null {
  const first = (credential.getClientExtensionResults() as PrfExtensionOutput).prf?.results?.first
  if (!first) return null
  return ArrayBuffer.isView(first)
    ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
    : new Uint8Array(first)
}

function rethrowCeremonyError(err: unknown): never {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "AbortError") throw new PasskeyCancelledError()
    if (err.name === "InvalidStateError") throw new PasskeyAlreadyAddedError()
  }
  throw err
}

function platformName(): string | null {
  const ua = navigator.userAgent
  if (/iPhone/.test(ua)) return "iPhone"
  if (/iPad/.test(ua)) return "iPad"
  if (/Android/.test(ua)) return "Android"
  if (/CrOS/.test(ua)) return "Chromebook"
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac"
  if (/Windows/.test(ua)) return "Windows"
  if (/Linux/.test(ua)) return "Linux"
  return null
}

function defaultPasskeyLabel(attachment: string | null): string {
  if (attachment === "cross-platform") return "Phone or security key"
  const platform = platformName()
  return platform ? `${platform} passkey` : "Passkey"
}

export function isWebAuthnAvailable(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials?.create
}

export async function registerPasskey(opts: {
  userHandle: string
  userName: string
  displayName: string
  excludeCredentialIds: string[]
}): Promise<PasskeyRegistration> {
  const prfSaltBytes = randomBytes(PRF_SALT_BYTES)
  let created: PublicKeyCredential | null
  try {
    created = (await navigator.credentials.create({
      publicKey: {
        rp: { id: window.location.hostname, name: "Threa" },
        user: { id: new TextEncoder().encode(opts.userHandle), name: opts.userName, displayName: opts.displayName },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        excludeCredentials: opts.excludeCredentialIds.map((id) => ({
          type: "public-key" as const,
          id: base64ToBytes(id),
        })),
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        extensions: { prf: { eval: { first: prfSaltBytes } } },
      },
    })) as PublicKeyCredential | null
  } catch (err) {
    rethrowCeremonyError(err)
  }
  if (!created) throw new PasskeyCancelledError()

  const credentialId = bytesToBase64(new Uint8Array(created.rawId))
  const prfSalt = bytesToBase64(prfSaltBytes)
  const prf = (created.getClientExtensionResults() as PrfExtensionOutput).prf
  if (prf?.enabled === false) throw new PasskeyPrfUnsupportedError()
  const prfOutput = prfFirst(created) ?? (await evaluatePasskeyPrf([{ credentialId, prfSalt }])).prfOutput
  return { credentialId, prfSalt, prfOutput, label: defaultPasskeyLabel(created.authenticatorAttachment) }
}

export async function evaluatePasskeyPrf<T extends PasskeySlotRef>(
  slots: T[]
): Promise<{ slot: T; prfOutput: Uint8Array }> {
  if (slots.length === 0) throw new Error("No passkey can unlock encryption yet")
  const evalByCredential = Object.fromEntries(
    slots.map((slot) => [bytesToBase64Url(base64ToBytes(slot.credentialId)), { first: base64ToBytes(slot.prfSalt) }])
  )
  let asserted: PublicKeyCredential | null
  try {
    asserted = (await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId: window.location.hostname,
        allowCredentials: slots.map((slot) => ({ type: "public-key", id: base64ToBytes(slot.credentialId) })),
        userVerification: "required",
        extensions: { prf: { evalByCredential } },
      },
    })) as PublicKeyCredential | null
  } catch (err) {
    rethrowCeremonyError(err)
  }
  if (!asserted) throw new PasskeyCancelledError()

  const rawId = bytesToBase64(new Uint8Array(asserted.rawId))
  const slot = slots.find((candidate) => candidate.credentialId === rawId)
  if (!slot) throw new Error("That passkey isn't one of the ways to unlock encryption")
  const prfOutput = prfFirst(asserted)
  if (!prfOutput) throw new PasskeyPrfUnsupportedError()
  return { slot, prfOutput }
}

export async function wrapPrivateKeyWithPasskey(privateKey: CryptoKey, prfOutput: Uint8Array): Promise<string> {
  const kek = await deriveHkdfKek(prfOutput, new Uint8Array(0), PASSKEY_SLOT_INFO)
  return bytesToBase64(await wrapPrivate(privateKey, kek))
}

export async function unwrapPrivateKeyWithPasskey(
  wrappedPrivate: string,
  prfOutput: Uint8Array,
  expectedPublicKey: Uint8Array
): Promise<CryptoKey> {
  const kek = await deriveHkdfKek(prfOutput, new Uint8Array(0), PASSKEY_SLOT_INFO)
  return unwrapPrivate(base64ToBytes(wrappedPrivate), kek, expectedPublicKey)
}
