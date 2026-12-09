import { useSyncExternalStore } from "react"
import { e2eKeysApi } from "@/api/e2e-keys"
import { clearAllDecrypted } from "@/lib/crypto/decrypted-cache"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { generateUIK, unwrapPrivate, wrapPrivate } from "@/lib/crypto/keys"
import { unwrapPrivateKeyFromDevice, wrapPrivateKeyForDevice } from "@/lib/crypto/device-wrap-key"
import {
  isValidPin,
  MAX_PIN_ATTEMPTS,
  unwrapPrivateKeyWithPin,
  wrapPrivateKeyWithPin,
  type PinWrappedKey,
} from "@/lib/crypto/pin-device-key"
import {
  getPrfSecret,
  unwrapPrivateKeyWithPrf,
  wrapPrivateKeyWithPrf,
  type PrfRegistration,
} from "@/lib/crypto/webauthn-device-key"
import { DEFAULT_KDF_PARAMS, deriveKEK, generateSalt, type KdfParams } from "@/lib/crypto/passphrase"
import { db, type CachedE2eDeviceKey, type CachedE2eKey } from "@/db"

export type E2eSessionStatus = "unknown" | "no-key" | "locked" | "unlocking" | "unlocked"

export interface E2eSessionState {
  status: E2eSessionStatus
  keyId: string | null
  publicKey: Uint8Array | null
  privateKey: CryptoKey | null
  deviceTrusted: boolean
  pinProtected?: boolean
  webauthnProtected?: boolean
  error: string | null
}

interface CachedKeyView {
  keyId: string
  publicKey: Uint8Array
  encryptedPrivateBundle: Uint8Array
  kdfSalt: Uint8Array
  kdfParams: KdfParams
}

export interface DeviceTrustResult {
  trustRequested: boolean
  trustPersisted: boolean
}

const INITIAL_STATE: E2eSessionState = {
  status: "unknown",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
}

const NO_UNLOCK_PROMPT = { pinProtected: false, webauthnProtected: false } as const

interface ScopeState {
  state: E2eSessionState
  cachedKey: CachedKeyView | null
  loadGeneration: number
}

const scopes = new Map<string, ScopeState>()
const listeners = new Map<string, Set<() => void>>()

function scopeKey(workspaceId: string, userId: string): string {
  return `${workspaceId}:${userId}`
}

function getOrCreateScope(workspaceId: string, userId: string): ScopeState {
  const key = scopeKey(workspaceId, userId)
  let scope = scopes.get(key)
  if (!scope) {
    scope = { state: INITIAL_STATE, cachedKey: null, loadGeneration: 0 }
    scopes.set(key, scope)
  }
  return scope
}

function emit(workspaceId: string, userId: string): void {
  const set = listeners.get(scopeKey(workspaceId, userId))
  if (!set) return
  for (const listener of set) listener()
}

function setState(workspaceId: string, userId: string, patch: Partial<E2eSessionState>): void {
  const scope = getOrCreateScope(workspaceId, userId)
  scope.state = { ...scope.state, ...patch }
  emit(workspaceId, userId)
}

function toCachedKeyView(row: CachedE2eKey): CachedKeyView {
  return {
    keyId: row.keyId,
    publicKey: base64ToBytes(row.publicKey),
    encryptedPrivateBundle: base64ToBytes(row.encryptedPrivateBundle),
    kdfSalt: base64ToBytes(row.kdfSalt),
    kdfParams: row.kdfParams,
  }
}

async function writeCacheRow(
  workspaceId: string,
  userId: string,
  view: CachedKeyView,
  createdAt: string
): Promise<void> {
  const row: CachedE2eKey = {
    id: `${workspaceId}:${userId}`,
    workspaceId,
    userId,
    keyId: view.keyId,
    publicKey: bytesToBase64(view.publicKey),
    encryptedPrivateBundle: bytesToBase64(view.encryptedPrivateBundle),
    kdfSalt: bytesToBase64(view.kdfSalt),
    kdfParams: view.kdfParams,
    createdAt,
    _cachedAt: Date.now(),
  }
  await db.e2eKeys.put(row)
}

function readDeviceKey(workspaceId: string, userId: string): Promise<CachedE2eDeviceKey | undefined> {
  return db.e2eDeviceKeys.get(`${workspaceId}:${userId}`)
}

async function persistDeviceKey(
  workspaceId: string,
  userId: string,
  keyId: string,
  publicKey: Uint8Array,
  privateKey: CryptoKey
): Promise<void> {
  const { deviceWrapKey, deviceWrappedPrivate } = await wrapPrivateKeyForDevice(privateKey)
  const row: CachedE2eDeviceKey = {
    id: `${workspaceId}:${userId}`,
    workspaceId,
    userId,
    keyId,
    publicKey: bytesToBase64(publicKey),
    deviceWrapKey,
    deviceWrappedPrivate,
    trustedAt: new Date().toISOString(),
  }
  await db.e2eDeviceKeys.put(row)
}

async function tryPersistDeviceKey(
  workspaceId: string,
  userId: string,
  keyId: string,
  publicKey: Uint8Array,
  privateKey: CryptoKey
): Promise<boolean> {
  try {
    await persistDeviceKey(workspaceId, userId, keyId, publicKey, privateKey)
    return true
  } catch (err) {
    console.warn('[e2e] "keep me unlocked" persist failed; staying unlocked for this session only', err)
    return false
  }
}

async function tryPersistPinDeviceKey(
  workspaceId: string,
  userId: string,
  keyId: string,
  publicKey: Uint8Array,
  wrapped: PinWrappedKey
): Promise<boolean> {
  try {
    const row: CachedE2eDeviceKey = {
      id: `${workspaceId}:${userId}`,
      workspaceId,
      userId,
      keyId,
      publicKey: bytesToBase64(publicKey),
      pinWrappedPrivate: wrapped.pinWrappedPrivate,
      pinSalt: wrapped.pinSalt,
      pinKdfParams: wrapped.pinKdfParams,
      pinFailedAttempts: 0,
      trustedAt: new Date().toISOString(),
    }
    await db.e2eDeviceKeys.put(row)
    return true
  } catch (err) {
    console.warn("[e2e] device PIN persist failed; staying unlocked for this session only", err)
    return false
  }
}

async function tryPersistWebAuthnDeviceKey(
  workspaceId: string,
  userId: string,
  keyId: string,
  publicKey: Uint8Array,
  webauthn: { credentialId: string; prfSalt: string; wrappedPrivate: string }
): Promise<boolean> {
  try {
    const row: CachedE2eDeviceKey = {
      id: `${workspaceId}:${userId}`,
      workspaceId,
      userId,
      keyId,
      publicKey: bytesToBase64(publicKey),
      webauthnCredentialId: webauthn.credentialId,
      webauthnPrfSalt: webauthn.prfSalt,
      webauthnWrappedPrivate: webauthn.wrappedPrivate,
      trustedAt: new Date().toISOString(),
    }
    await db.e2eDeviceKeys.put(row)
    return true
  } catch (err) {
    console.warn("[e2e] device biometric persist failed; staying unlocked for this session only", err)
    return false
  }
}

function deleteDeviceKey(workspaceId: string, userId: string): Promise<void> {
  return db.e2eDeviceKeys.delete(`${workspaceId}:${userId}`)
}

export async function loadE2eKeyForUser(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = ++scope.loadGeneration

  if (scope.state.status === "unlocked") return

  const [deviceKey, cachedRow] = await Promise.all([
    readDeviceKey(workspaceId, userId),
    db.e2eKeys.get(`${workspaceId}:${userId}`),
  ])
  if (scope.loadGeneration !== generation) return
  if (cachedRow) {
    scope.cachedKey = toCachedKeyView(cachedRow)
  }
  if (deviceKey?.deviceWrapKey && deviceKey.deviceWrappedPrivate) {
    let privateKey: CryptoKey | null = null
    try {
      privateKey = await unwrapPrivateKeyFromDevice({
        deviceWrapKey: deviceKey.deviceWrapKey,
        deviceWrappedPrivate: deviceKey.deviceWrappedPrivate,
      })
    } catch {
      await deleteDeviceKey(workspaceId, userId).catch(() => {})
    }
    if (scope.loadGeneration !== generation) return
    if (privateKey) {
      setState(workspaceId, userId, {
        status: "unlocked",
        keyId: deviceKey.keyId,
        publicKey: base64ToBytes(deviceKey.publicKey),
        privateKey,
        deviceTrusted: true,
        ...NO_UNLOCK_PROMPT,
        error: null,
      })
    } else if (cachedRow) {
      setState(workspaceId, userId, {
        status: "locked",
        ...NO_UNLOCK_PROMPT,
        keyId: scope.cachedKey!.keyId,
        publicKey: scope.cachedKey!.publicKey,
        deviceTrusted: false,
        error: null,
      })
    }
  } else if (deviceKey?.pinWrappedPrivate) {
    setState(workspaceId, userId, {
      status: "locked",
      keyId: deviceKey.keyId,
      publicKey: base64ToBytes(deviceKey.publicKey),
      deviceTrusted: false,
      ...NO_UNLOCK_PROMPT,
      pinProtected: true,
      error: null,
    })
  } else if (deviceKey?.webauthnWrappedPrivate) {
    setState(workspaceId, userId, {
      status: "locked",
      keyId: deviceKey.keyId,
      publicKey: base64ToBytes(deviceKey.publicKey),
      deviceTrusted: false,
      ...NO_UNLOCK_PROMPT,
      webauthnProtected: true,
      error: null,
    })
  } else if (cachedRow) {
    setState(workspaceId, userId, {
      status: "locked",
      ...NO_UNLOCK_PROMPT,
      keyId: scope.cachedKey!.keyId,
      publicKey: scope.cachedKey!.publicKey,
      deviceTrusted: false,
      error: null,
    })
  }

  let server: Awaited<ReturnType<typeof e2eKeysApi.get>>
  try {
    server = await e2eKeysApi.get(workspaceId)
  } catch {
    return
  }

  if (scope.loadGeneration !== generation) return

  if (!server) {
    scope.cachedKey = null
    await Promise.all([db.e2eKeys.delete(`${workspaceId}:${userId}`), deleteDeviceKey(workspaceId, userId)])
    setState(workspaceId, userId, {
      status: "no-key",
      keyId: null,
      publicKey: null,
      privateKey: null,
      deviceTrusted: false,
      ...NO_UNLOCK_PROMPT,
      error: null,
    })
    return
  }

  const view: CachedKeyView = {
    keyId: server.keyId,
    publicKey: base64ToBytes(server.publicKey),
    encryptedPrivateBundle: base64ToBytes(server.encryptedPrivateBundle),
    kdfSalt: base64ToBytes(server.kdfSalt),
    kdfParams: server.kdfParams,
  }
  await writeCacheRow(workspaceId, userId, view, server.createdAt)
  if (scope.loadGeneration !== generation) return
  scope.cachedKey = view

  const rotatedAway = scope.state.keyId !== null && scope.state.keyId !== view.keyId
  if (rotatedAway) {
    await deleteDeviceKey(workspaceId, userId)
    if (scope.loadGeneration !== generation) return
    setState(workspaceId, userId, {
      status: "locked",
      keyId: view.keyId,
      publicKey: view.publicKey,
      privateKey: null,
      deviceTrusted: false,
      ...NO_UNLOCK_PROMPT,
      error: null,
    })
    return
  }

  const live = getE2eSessionState(workspaceId, userId)
  if (live.status === "unlocked") {
    setState(workspaceId, userId, { keyId: view.keyId, publicKey: view.publicKey, error: null })
    return
  }
  setState(workspaceId, userId, {
    status: "locked",
    keyId: view.keyId,
    publicKey: view.publicKey,
    privateKey: null,
    deviceTrusted: live.deviceTrusted,
    error: null,
  })
}

export async function setupNewKey(
  workspaceId: string,
  userId: string,
  passphrase: string,
  opts?: {
    params?: KdfParams
    trustDevice?: boolean
    pin?: string
    webauthn?: { credentialId: string; prfSalt: string; prfSecret: Uint8Array }
  }
): Promise<DeviceTrustResult | undefined> {
  const params = opts?.params ?? DEFAULT_KDF_PARAMS
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { error: null })

  const salt = generateSalt()
  const kek = await deriveKEK(passphrase, salt, params)
  const uik = await generateUIK()
  const wrapped = await wrapPrivate(uik.privateKey, kek)

  const { key: serverKey } = await e2eKeysApi.set(workspaceId, {
    publicKey: bytesToBase64(uik.publicKey),
    encryptedPrivateBundle: bytesToBase64(wrapped),
    kdfSalt: bytesToBase64(salt),
    kdfParams: params,
  })
  if (scope.loadGeneration !== generation) return

  const view: CachedKeyView = {
    keyId: serverKey.keyId,
    publicKey: base64ToBytes(serverKey.publicKey),
    encryptedPrivateBundle: base64ToBytes(serverKey.encryptedPrivateBundle),
    kdfSalt: base64ToBytes(serverKey.kdfSalt),
    kdfParams: serverKey.kdfParams,
  }
  await writeCacheRow(workspaceId, userId, view, serverKey.createdAt)
  if (scope.loadGeneration !== generation) return

  const trustDevice = opts?.trustDevice ?? false
  const pin = opts?.pin
  const webauthn = opts?.webauthn
  let trustPersisted = false
  if (webauthn) {
    const wrappedPrivate = await wrapPrivateKeyWithPrf(uik.privateKey, webauthn.prfSecret)
    trustPersisted = await tryPersistWebAuthnDeviceKey(workspaceId, userId, view.keyId, view.publicKey, {
      credentialId: webauthn.credentialId,
      prfSalt: webauthn.prfSalt,
      wrappedPrivate,
    })
    if (scope.loadGeneration !== generation) return
  } else if (pin) {
    const wrapped = await wrapPrivateKeyWithPin(uik.privateKey, pin)
    trustPersisted = await tryPersistPinDeviceKey(workspaceId, userId, view.keyId, view.publicKey, wrapped)
    if (scope.loadGeneration !== generation) return
  } else if (trustDevice) {
    trustPersisted = await tryPersistDeviceKey(workspaceId, userId, view.keyId, view.publicKey, uik.privateKey)
    if (scope.loadGeneration !== generation) return
  }
  scope.cachedKey = view
  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: view.keyId,
    publicKey: view.publicKey,
    privateKey: uik.privateKey,
    deviceTrusted: trustPersisted,
    pinProtected: false,
    webauthnProtected: false,
    error: null,
  })
  return { trustRequested: trustDevice || !!pin || !!webauthn, trustPersisted }
}

export async function unlock(
  workspaceId: string,
  userId: string,
  passphrase: string,
  opts?: {
    trustDevice?: boolean
    pin?: string
    webauthn?: { credentialId: string; prfSalt: string; prfSecret: Uint8Array }
  }
): Promise<DeviceTrustResult | undefined> {
  const scope = getOrCreateScope(workspaceId, userId)
  const cached = scope.cachedKey
  if (!cached) {
    throw new Error("No wrapped key available to unlock")
  }
  const trustDevice = opts?.trustDevice ?? false
  const pin = opts?.pin
  const webauthn = opts?.webauthn
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { status: "unlocking", error: null })

  let privateKey: CryptoKey
  try {
    const kek = await deriveKEK(passphrase, cached.kdfSalt, cached.kdfParams)
    privateKey = await unwrapPrivate(cached.encryptedPrivateBundle, kek)
  } catch (err) {
    if (scope.loadGeneration === generation) {
      const message = err instanceof Error ? err.message : "Failed to unlock encrypted scratchpads"
      setState(workspaceId, userId, { status: "locked", error: message, privateKey: null })
    }
    throw err
  }

  if (scope.loadGeneration !== generation) return

  let trustPersisted = false
  if (webauthn) {
    const wrappedPrivate = await wrapPrivateKeyWithPrf(privateKey, webauthn.prfSecret)
    trustPersisted = await tryPersistWebAuthnDeviceKey(workspaceId, userId, cached.keyId, cached.publicKey, {
      credentialId: webauthn.credentialId,
      prfSalt: webauthn.prfSalt,
      wrappedPrivate,
    })
  } else if (pin) {
    const wrapped = await wrapPrivateKeyWithPin(privateKey, pin)
    trustPersisted = await tryPersistPinDeviceKey(workspaceId, userId, cached.keyId, cached.publicKey, wrapped)
  } else if (trustDevice) {
    trustPersisted = await tryPersistDeviceKey(workspaceId, userId, cached.keyId, cached.publicKey, privateKey)
  } else {
    try {
      await deleteDeviceKey(workspaceId, userId)
    } catch (err) {
      console.warn("[e2e] failed to clear device trust on unlock", err)
    }
  }
  if (scope.loadGeneration !== generation) return

  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: cached.keyId,
    publicKey: cached.publicKey,
    privateKey,
    deviceTrusted: trustPersisted,
    pinProtected: false,
    webauthnProtected: false,
    error: null,
  })
  return { trustRequested: trustDevice || !!pin || !!webauthn, trustPersisted }
}

export async function unlockWithPin(workspaceId: string, userId: string, pin: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const row = await readDeviceKey(workspaceId, userId)
  if (!row?.pinWrappedPrivate || !row.pinSalt || !row.pinKdfParams) {
    throw new Error("No device PIN is set")
  }
  const wrapped: PinWrappedKey = {
    pinWrappedPrivate: row.pinWrappedPrivate,
    pinSalt: row.pinSalt,
    pinKdfParams: row.pinKdfParams,
  }
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { status: "unlocking", error: null })

  let privateKey: CryptoKey
  try {
    privateKey = await unwrapPrivateKeyWithPin(wrapped, pin)
  } catch (err) {
    const attempts = (row.pinFailedAttempts ?? 0) + 1
    if (attempts >= MAX_PIN_ATTEMPTS) {
      await deleteDeviceKey(workspaceId, userId).catch(() => {})
      if (scope.loadGeneration === generation) {
        setState(workspaceId, userId, {
          status: "locked",
          ...NO_UNLOCK_PROMPT,
          privateKey: null,
          error: "Too many PIN attempts — unlock with your passphrase.",
        })
      }
    } else {
      await db.e2eDeviceKeys.update(`${workspaceId}:${userId}`, { pinFailedAttempts: attempts }).catch(() => {})
      if (scope.loadGeneration === generation) {
        const left = MAX_PIN_ATTEMPTS - attempts
        setState(workspaceId, userId, {
          status: "locked",
          ...NO_UNLOCK_PROMPT,
          pinProtected: true,
          privateKey: null,
          error: `Incorrect PIN — ${left} attempt${left === 1 ? "" : "s"} left.`,
        })
      }
    }
    throw err instanceof Error ? err : new Error("Incorrect PIN")
  }

  if (scope.loadGeneration !== generation) return

  await db.e2eDeviceKeys.update(`${workspaceId}:${userId}`, { pinFailedAttempts: 0 }).catch(() => {})
  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: row.keyId,
    publicKey: base64ToBytes(row.publicKey),
    privateKey,
    deviceTrusted: true,
    ...NO_UNLOCK_PROMPT,
    error: null,
  })
}

export async function unlockWithBiometric(workspaceId: string, userId: string): Promise<void> {
  const row = await readDeviceKey(workspaceId, userId)
  if (!row?.webauthnWrappedPrivate || !row.webauthnCredentialId || !row.webauthnPrfSalt) {
    throw new Error("No biometric unlock is set")
  }
  const prfSecret = await getPrfSecret(row.webauthnCredentialId, row.webauthnPrfSalt)
  await unlockWithWebAuthn(workspaceId, userId, prfSecret)
}

export async function unlockWithWebAuthn(workspaceId: string, userId: string, prfSecret: Uint8Array): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const row = await readDeviceKey(workspaceId, userId)
  if (!row?.webauthnWrappedPrivate) {
    throw new Error("No biometric unlock is set")
  }
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { status: "unlocking", error: null })

  let privateKey: CryptoKey
  try {
    privateKey = await unwrapPrivateKeyWithPrf(row.webauthnWrappedPrivate, prfSecret)
  } catch (err) {
    if (scope.loadGeneration === generation) {
      setState(workspaceId, userId, {
        status: "locked",
        ...NO_UNLOCK_PROMPT,
        webauthnProtected: true,
        privateKey: null,
        error: "Biometric unlock failed — try again or use your passphrase.",
      })
    }
    throw err instanceof Error ? err : new Error("Biometric unlock failed")
  }

  if (scope.loadGeneration !== generation) return

  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: row.keyId,
    publicKey: base64ToBytes(row.publicKey),
    privateKey,
    deviceTrusted: true,
    ...NO_UNLOCK_PROMPT,
    error: null,
  })
}

export async function rotatePassphrase(
  workspaceId: string,
  userId: string,
  oldPassphrase: string,
  newPassphrase: string,
  params: KdfParams = DEFAULT_KDF_PARAMS
): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const cached = scope.cachedKey
  if (!cached) throw new Error("No wrapped key available to rotate")
  const generation = ++scope.loadGeneration

  const oldKek = await deriveKEK(oldPassphrase, cached.kdfSalt, cached.kdfParams)
  const privateKey = await unwrapPrivate(cached.encryptedPrivateBundle, oldKek)

  const newSalt = generateSalt()
  const newKek = await deriveKEK(newPassphrase, newSalt, params)
  const wrapped = await wrapPrivate(privateKey, newKek)

  const { key: serverKey } = await e2eKeysApi.set(workspaceId, {
    publicKey: bytesToBase64(cached.publicKey),
    encryptedPrivateBundle: bytesToBase64(wrapped),
    kdfSalt: bytesToBase64(newSalt),
    kdfParams: params,
  })
  if (scope.loadGeneration !== generation) return

  const view: CachedKeyView = {
    keyId: serverKey.keyId,
    publicKey: base64ToBytes(serverKey.publicKey),
    encryptedPrivateBundle: base64ToBytes(serverKey.encryptedPrivateBundle),
    kdfSalt: base64ToBytes(serverKey.kdfSalt),
    kdfParams: serverKey.kdfParams,
  }
  await writeCacheRow(workspaceId, userId, view, serverKey.createdAt)
  if (scope.loadGeneration !== generation) return

  const keyIdChanged = view.keyId !== cached.keyId
  if (keyIdChanged) {
    await deleteDeviceKey(workspaceId, userId).catch(() => {})
    if (scope.loadGeneration !== generation) return
  }

  scope.cachedKey = view
  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: view.keyId,
    publicKey: view.publicKey,
    privateKey,
    deviceTrusted: keyIdChanged ? false : scope.state.deviceTrusted,
    ...NO_UNLOCK_PROMPT,
    error: null,
  })
}

export async function revokeKeyForUser(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = ++scope.loadGeneration
  await e2eKeysApi.revoke(workspaceId)
  if (scope.loadGeneration !== generation) return
  await Promise.all([db.e2eKeys.delete(`${workspaceId}:${userId}`), deleteDeviceKey(workspaceId, userId)])
  if (scope.loadGeneration !== generation) return
  scope.cachedKey = null
  setState(workspaceId, userId, {
    status: "no-key",
    keyId: null,
    publicKey: null,
    privateKey: null,
    deviceTrusted: false,
    error: null,
  })
}

export async function lock(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  try {
    clearAllDecrypted()
  } finally {
    scope.loadGeneration++
    if (!scope.cachedKey) {
      setState(workspaceId, userId, INITIAL_STATE)
    } else {
      setState(workspaceId, userId, {
        status: "locked",
        keyId: scope.cachedKey.keyId,
        publicKey: scope.cachedKey.publicKey,
        privateKey: null,
        deviceTrusted: false,
        error: null,
      })
    }
    await deleteDeviceKey(workspaceId, userId)
  }
}

export async function setDeviceTrust(workspaceId: string, userId: string, trust: boolean): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const { status, privateKey, keyId, publicKey } = scope.state
  if (trust) {
    if (status !== "unlocked" || !privateKey || !keyId || !publicKey) {
      throw new Error("Unlock encrypted scratchpads before trusting this device")
    }
    await persistDeviceKey(workspaceId, userId, keyId, publicKey, privateKey)
    setState(workspaceId, userId, { deviceTrusted: true })
    return
  }
  await deleteDeviceKey(workspaceId, userId)
  setState(workspaceId, userId, { deviceTrusted: false })
}

export type DeviceUnlockMethod = "none" | "remembered" | "pin" | "biometric"

export async function getDeviceUnlockMethod(workspaceId: string, userId: string): Promise<DeviceUnlockMethod> {
  const row = await readDeviceKey(workspaceId, userId)
  if (!row) return "none"
  if (row.webauthnWrappedPrivate) return "biometric"
  if (row.pinWrappedPrivate) return "pin"
  if (row.deviceWrappedPrivate) return "remembered"
  return "none"
}

export async function enrollDevicePin(workspaceId: string, userId: string, pin: string): Promise<void> {
  const { status, privateKey, keyId, publicKey } = getOrCreateScope(workspaceId, userId).state
  if (status !== "unlocked" || !privateKey || !keyId || !publicKey) {
    throw new Error("Unlock encrypted scratchpads before setting a PIN")
  }
  if (!isValidPin(pin)) throw new Error("PIN must be 6–8 digits")
  const wrapped = await wrapPrivateKeyWithPin(privateKey, pin)
  const persisted = await tryPersistPinDeviceKey(workspaceId, userId, keyId, publicKey, wrapped)
  if (!persisted) throw new Error("Couldn't save the PIN on this device")
  setState(workspaceId, userId, { deviceTrusted: true })
}

export async function enrollDeviceBiometric(
  workspaceId: string,
  userId: string,
  registration: PrfRegistration
): Promise<void> {
  const { status, privateKey, keyId, publicKey } = getOrCreateScope(workspaceId, userId).state
  if (status !== "unlocked" || !privateKey || !keyId || !publicKey) {
    throw new Error("Unlock encrypted scratchpads before adding biometric unlock")
  }
  const wrappedPrivate = await wrapPrivateKeyWithPrf(privateKey, registration.prfSecret)
  const persisted = await tryPersistWebAuthnDeviceKey(workspaceId, userId, keyId, publicKey, {
    credentialId: registration.credentialId,
    prfSalt: registration.prfSalt,
    wrappedPrivate,
  })
  if (!persisted) throw new Error("Couldn't save biometric unlock on this device")
  setState(workspaceId, userId, { deviceTrusted: true })
}

export function requireUnlockedPrivateKey(workspaceId: string, userId: string): CryptoKey {
  const scope = scopes.get(scopeKey(workspaceId, userId))
  if (!scope || scope.state.status !== "unlocked" || !scope.state.privateKey) {
    throw new Error("E2E session is locked")
  }
  return scope.state.privateKey
}

export function getE2eSessionState(workspaceId: string, userId: string): E2eSessionState {
  return scopes.get(scopeKey(workspaceId, userId))?.state ?? INITIAL_STATE
}

function subscribe(workspaceId: string, userId: string, listener: () => void): () => void {
  const key = scopeKey(workspaceId, userId)
  let set = listeners.get(key)
  if (!set) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = listeners.get(key)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(key)
  }
}

export function useE2eSession(workspaceId: string, userId: string): E2eSessionState {
  return useSyncExternalStore(
    (listener) => subscribe(workspaceId, userId, listener),
    () => getE2eSessionState(workspaceId, userId),
    () => INITIAL_STATE
  )
}

export function resetE2eSessionStoreCache(): void {
  scopes.clear()
  listeners.clear()
  clearAllDecrypted()
}
