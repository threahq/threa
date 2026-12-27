import { vi } from "vitest"
import { bytesToBase64 } from "@threahq/crypto"
import { ApiError } from "@/api/client"
import { E2eKeyErrorCodes, e2eKeysApi, type E2eKeyRing, type E2eKeySlot, type NewE2eSlot } from "@/api/e2e-keys"
import { DEFAULT_KDF_PARAMS } from "@/lib/crypto/passphrase"

export const FAST_KDF_PARAMS = { ...DEFAULT_KDF_PARAMS, m: 8 * 1024, t: 1 }

export interface FakeE2eKeyServer {
  ring: E2eKeyRing | null
}

function toSlot(slot: NewE2eSlot, id: string): E2eKeySlot {
  return {
    id,
    kind: slot.kind,
    wrappedPrivate: slot.wrappedPrivate,
    createdAt: new Date().toISOString(),
    label: slot.kind === "passkey" ? slot.label : null,
    credentialId: slot.kind === "passkey" ? slot.credentialId : null,
    prfSalt: slot.kind === "passkey" ? slot.prfSalt : null,
    kdfSalt: slot.kind === "passkey" ? null : slot.kdfSalt,
    kdfParams: slot.kind === "passphrase" ? slot.kdfParams : null,
  }
}

function unlockSlotCount(slots: E2eKeySlot[]): number {
  return slots.filter((slot) => slot.kind === "passkey" || slot.kind === "passphrase").length
}

function conflict(code: string): ApiError {
  return new ApiError(409, code, code)
}

export function installFakeE2eKeyServer(): FakeE2eKeyServer {
  const server: FakeE2eKeyServer = { ring: null }
  let keyCounter = 0
  let slotCounter = 0
  const nextSlotId = () => `e2eslot_test_${++slotCounter}`

  vi.spyOn(e2eKeysApi, "get").mockImplementation(async () => server.ring)
  vi.spyOn(e2eKeysApi, "setup").mockImplementation(async (_workspaceId, input) => {
    const recovery = input.slots.filter((slot) => slot.kind === "recovery").length
    if (recovery !== 1 || unlockSlotCount(input.slots.map((slot) => toSlot(slot, ""))) === 0) {
      throw new ApiError(400, "VALIDATION_ERROR", "A key needs one recovery slot and one way to unlock")
    }
    server.ring = {
      key: { keyId: `e2ek_test_${++keyCounter}`, publicKey: input.publicKey, createdAt: new Date().toISOString() },
      slots: input.slots.map((slot) => toSlot(slot, nextSlotId())),
    }
    return server.ring
  })
  vi.spyOn(e2eKeysApi, "addSlot").mockImplementation(async (_workspaceId, input) => {
    const ring = server.ring
    if (!ring || ring.key.keyId !== input.keyId) throw conflict(E2eKeyErrorCodes.KEY_MISMATCH)
    const incoming = input.slot
    if (incoming.kind === "passkey" && ring.slots.some((slot) => slot.credentialId === incoming.credentialId)) {
      throw conflict(E2eKeyErrorCodes.SLOT_EXISTS)
    }
    const slot = toSlot(incoming, nextSlotId())
    const kept = incoming.kind === "passkey" ? ring.slots : ring.slots.filter((s) => s.kind !== incoming.kind)
    server.ring = { ...ring, slots: [...kept, slot] }
    return { slot }
  })
  vi.spyOn(e2eKeysApi, "removeSlot").mockImplementation(async (_workspaceId, slotId) => {
    const ring = server.ring
    const slot = ring?.slots.find((s) => s.id === slotId)
    if (!ring || !slot) throw new ApiError(404, "NOT_FOUND", "Slot not found")
    if (slot.kind === "recovery") throw conflict(E2eKeyErrorCodes.RECOVERY_SLOT_REQUIRED)
    const remaining = ring.slots.filter((s) => s.id !== slotId)
    if (unlockSlotCount(remaining) === 0) throw conflict(E2eKeyErrorCodes.LAST_UNLOCK_SLOT)
    server.ring = { ...ring, slots: remaining }
  })
  vi.spyOn(e2eKeysApi, "revoke").mockImplementation(async () => {
    server.ring = null
  })
  return server
}

interface FakeCredential {
  rawId: Uint8Array<ArrayBuffer>
  secret: Uint8Array<ArrayBuffer>
}

export interface FakeAuthenticator {
  credentials: FakeCredential[]
  choose: (credentialId: string | null) => void
  cancelNext: () => void
  prfAtCreate: boolean
}

function bytesOf(source: BufferSource): Uint8Array<ArrayBuffer> {
  if (!ArrayBuffer.isView(source)) return new Uint8Array(source.slice(0))
  return new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer)
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function prf(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return crypto.subtle.sign("HMAC", key, salt)
}

function credentialResponse(rawId: Uint8Array<ArrayBuffer>, first: ArrayBuffer | undefined) {
  return {
    rawId: rawId.buffer,
    authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({ prf: { enabled: true, results: first ? { first } : undefined } }),
  }
}

export function installFakeAuthenticator(): FakeAuthenticator {
  let chosen: string | null = null
  let cancel = false
  const authenticator: FakeAuthenticator = {
    credentials: [],
    choose: (credentialId) => {
      chosen = credentialId
    },
    cancelNext: () => {
      cancel = true
    },
    prfAtCreate: true,
  }
  const takeCancel = () => {
    const cancelled = cancel
    cancel = false
    return cancelled
  }

  const credentials = {
    create: vi.fn(async (options: CredentialCreationOptions) => {
      if (takeCancel()) throw new DOMException("The operation was cancelled", "NotAllowedError")
      const publicKey = options.publicKey!
      const excluded = (publicKey.excludeCredentials ?? []).map((c) => bytesToBase64(bytesOf(c.id)))
      if (authenticator.credentials.some((c) => excluded.includes(bytesToBase64(c.rawId)))) {
        throw new DOMException("Already registered", "InvalidStateError")
      }
      const credential: FakeCredential = {
        rawId: crypto.getRandomValues(new Uint8Array(16)),
        secret: crypto.getRandomValues(new Uint8Array(32)),
      }
      authenticator.credentials.push(credential)
      const salt = (publicKey.extensions as { prf?: { eval?: { first: BufferSource } } }).prf?.eval?.first
      const first = authenticator.prfAtCreate && salt ? await prf(credential.secret, bytesOf(salt)) : undefined
      return credentialResponse(credential.rawId, first)
    }),
    get: vi.fn(async (options: CredentialRequestOptions) => {
      if (takeCancel()) throw new DOMException("The operation was cancelled", "NotAllowedError")
      const publicKey = options.publicKey!
      const allowed = (publicKey.allowCredentials ?? []).map((c) => bytesToBase64(bytesOf(c.id)))
      const usable = authenticator.credentials.filter((c) => allowed.includes(bytesToBase64(c.rawId)))
      const credential = chosen ? usable.find((c) => bytesToBase64(c.rawId) === chosen) : usable[0]
      if (!credential) throw new DOMException("No passkey available", "NotAllowedError")
      const evalByCredential = (
        publicKey.extensions as { prf?: { evalByCredential?: Record<string, { first: BufferSource }> } }
      ).prf?.evalByCredential
      const salt = evalByCredential?.[toBase64Url(credential.rawId)]?.first
      return credentialResponse(credential.rawId, salt ? await prf(credential.secret, bytesOf(salt)) : undefined)
    }),
  }
  vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {})
  Object.defineProperty(navigator, "credentials", { value: credentials, configurable: true, writable: true })
  return authenticator
}

export function uninstallFakeAuthenticator(): void {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, "credentials")
}
