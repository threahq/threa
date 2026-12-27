import { useSyncExternalStore } from "react"
import {
  E2eKeyErrorCodes,
  e2eKeysApi,
  type E2eKeyInfo,
  type E2eKeyRing,
  type E2eKeySlot,
  type E2eSlotKind,
  type NewE2eSlot,
} from "@/api/e2e-keys"
import { ApiError } from "@/api/client"
import { clearAllDecrypted } from "@/lib/crypto/decrypted-cache"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { generateUIK, unwrapPrivate, wrapPrivate } from "@/lib/crypto/keys"
import { unwrapPrivateKeyFromDevice, wrapPrivateKeyForDevice } from "@/lib/crypto/device-wrap-key"
import {
  evaluatePasskeyPrf,
  PasskeyCancelledError,
  unwrapPrivateKeyWithPasskey,
  wrapPrivateKeyWithPasskey,
  type PasskeyRegistration,
} from "@/lib/crypto/passkey"
import {
  generateRecoveryCode,
  parseRecoveryCode,
  unwrapPrivateKeyWithRecoveryCode,
  wrapPrivateKeyWithRecoveryCode,
} from "@/lib/crypto/recovery-code"
import { DEFAULT_KDF_PARAMS, deriveKEK, generateSalt, type KdfParams } from "@/lib/crypto/passphrase"
import { db, type CachedE2eDeviceKey, type CachedE2eKey } from "@/db"

export type E2eSessionStatus = "unknown" | "no-key" | "locked" | "unlocking" | "unlocked"

export interface E2eSessionState {
  status: E2eSessionStatus
  keyId: string | null
  publicKey: Uint8Array | null
  privateKey: CryptoKey | null
  deviceTrusted: boolean
  error: string | null
}

export interface E2eUnlockSlotSummary {
  id: string
  kind: E2eSlotKind
  label: string | null
  createdAt: string
}

export interface DeviceTrustResult {
  trustRequested: boolean
  trustPersisted: boolean
}

export interface SetupResult extends DeviceTrustResult {
  recoveryCode: string
}

interface RingView {
  key: E2eKeyInfo
  publicKey: Uint8Array
  slots: E2eKeySlot[]
}

const INITIAL_STATE: E2eSessionState = {
  status: "unknown",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
}

const NO_SLOTS: readonly E2eUnlockSlotSummary[] = []

interface ScopeState {
  state: E2eSessionState
  ring: RingView | null
  slotSummaries: readonly E2eUnlockSlotSummary[]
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
    scope = { state: INITIAL_STATE, ring: null, slotSummaries: NO_SLOTS, loadGeneration: 0 }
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

function lockedState(ring: RingView): E2eSessionState {
  return { ...INITIAL_STATE, status: "locked", keyId: ring.key.keyId, publicKey: ring.publicKey }
}

function toRingView(ring: E2eKeyRing): RingView {
  return { key: ring.key, publicKey: base64ToBytes(ring.key.publicKey), slots: ring.slots }
}

function setRing(workspaceId: string, userId: string, ring: RingView | null): void {
  const scope = getOrCreateScope(workspaceId, userId)
  scope.ring = ring
  scope.slotSummaries = ring
    ? ring.slots.map((slot) => ({ id: slot.id, kind: slot.kind, label: slot.label, createdAt: slot.createdAt }))
    : NO_SLOTS
  emit(workspaceId, userId)
}

function ringFromCacheRow(row: CachedE2eKey | undefined): RingView | null {
  if (!row || !Array.isArray(row.slots)) return null
  return toRingView({ key: { keyId: row.keyId, publicKey: row.publicKey, createdAt: row.createdAt }, slots: row.slots })
}

async function writeCacheRow(workspaceId: string, userId: string, ring: RingView): Promise<void> {
  const row: CachedE2eKey = {
    id: scopeKey(workspaceId, userId),
    workspaceId,
    userId,
    keyId: ring.key.keyId,
    publicKey: ring.key.publicKey,
    slots: ring.slots,
    createdAt: ring.key.createdAt,
    _cachedAt: Date.now(),
  }
  await db.e2eKeys.put(row)
}

function warnCacheWrite(err: unknown): void {
  console.warn("[e2e] couldn't update this device's key cache; the server already has the change", err)
}

function readDeviceKey(workspaceId: string, userId: string): Promise<CachedE2eDeviceKey | undefined> {
  return db.e2eDeviceKeys.get(scopeKey(workspaceId, userId))
}

function isStayUnlockedRow(
  row: CachedE2eDeviceKey | undefined
): row is CachedE2eDeviceKey & Required<Pick<CachedE2eDeviceKey, "deviceWrapKey" | "deviceWrappedPrivate">> {
  return !!row?.deviceWrapKey && !!row.deviceWrappedPrivate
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
    id: scopeKey(workspaceId, userId),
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
    console.warn('[e2e] "stay unlocked" persist failed; staying unlocked for this session only', err)
    return false
  }
}

function deleteDeviceKey(workspaceId: string, userId: string): Promise<void> {
  return db.e2eDeviceKeys.delete(scopeKey(workspaceId, userId))
}

async function applyServerRing(
  workspaceId: string,
  userId: string,
  server: E2eKeyRing | null,
  generation: number
): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  if (!server) {
    await Promise.all([db.e2eKeys.delete(scopeKey(workspaceId, userId)), deleteDeviceKey(workspaceId, userId)])
    if (scope.loadGeneration !== generation) return
    setRing(workspaceId, userId, null)
    setState(workspaceId, userId, { ...INITIAL_STATE, status: "no-key" })
    return
  }

  const ring = toRingView(server)
  await writeCacheRow(workspaceId, userId, ring)
  if (scope.loadGeneration !== generation) return

  const rotatedAway = scope.state.keyId !== null && scope.state.keyId !== ring.key.keyId
  if (rotatedAway) {
    await deleteDeviceKey(workspaceId, userId)
    if (scope.loadGeneration !== generation) return
  }

  setRing(workspaceId, userId, ring)
  if (!rotatedAway && scope.state.status === "unlocked") {
    setState(workspaceId, userId, { keyId: ring.key.keyId, publicKey: ring.publicKey, error: null })
    return
  }
  setState(workspaceId, userId, lockedState(ring))
}

export async function loadE2eKeyForUser(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  if (scope.state.status === "unlocked") return
  const generation = ++scope.loadGeneration

  const [deviceKey, cachedRow] = await Promise.all([
    readDeviceKey(workspaceId, userId),
    db.e2eKeys.get(scopeKey(workspaceId, userId)),
  ])
  if (scope.loadGeneration !== generation) return

  const cachedRing = ringFromCacheRow(cachedRow)
  if (cachedRing) setRing(workspaceId, userId, cachedRing)

  let privateKey: CryptoKey | null = null
  if (isStayUnlockedRow(deviceKey)) {
    try {
      privateKey = await unwrapPrivateKeyFromDevice(deviceKey, base64ToBytes(deviceKey.publicKey))
    } catch {
      await deleteDeviceKey(workspaceId, userId).catch(() => {})
    }
  } else if (deviceKey) {
    await deleteDeviceKey(workspaceId, userId).catch(() => {})
  }
  if (scope.loadGeneration !== generation) return

  if (privateKey && deviceKey) {
    setState(workspaceId, userId, {
      status: "unlocked",
      keyId: deviceKey.keyId,
      publicKey: base64ToBytes(deviceKey.publicKey),
      privateKey,
      deviceTrusted: true,
      error: null,
    })
  } else if (cachedRing) {
    setState(workspaceId, userId, lockedState(cachedRing))
  }

  let server: E2eKeyRing | null
  try {
    server = await e2eKeysApi.get(workspaceId)
  } catch {
    return
  }
  if (scope.loadGeneration !== generation) return
  await applyServerRing(workspaceId, userId, server, generation)
}

export async function refreshE2eKeyRing(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = scope.loadGeneration
  const server = await e2eKeysApi.get(workspaceId)
  if (scope.loadGeneration !== generation) return
  await applyServerRing(workspaceId, userId, server, generation)
}

async function passkeySlot(privateKey: CryptoKey, registration: PasskeyRegistration): Promise<NewE2eSlot> {
  return {
    kind: "passkey",
    wrappedPrivate: await wrapPrivateKeyWithPasskey(privateKey, registration.prfOutput),
    credentialId: registration.credentialId,
    prfSalt: registration.prfSalt,
    label: registration.label,
  }
}

async function passphraseSlot(privateKey: CryptoKey, passphrase: string, params: KdfParams): Promise<NewE2eSlot> {
  const salt = generateSalt()
  const kek = await deriveKEK(passphrase, salt, params)
  return {
    kind: "passphrase",
    wrappedPrivate: bytesToBase64(await wrapPrivate(privateKey, kek)),
    kdfSalt: bytesToBase64(salt),
    kdfParams: params,
  }
}

async function recoverySlot(privateKey: CryptoKey, codeBytes: Uint8Array): Promise<NewE2eSlot> {
  return { kind: "recovery", ...(await wrapPrivateKeyWithRecoveryCode(privateKey, codeBytes)) }
}

export async function setupNewKey(
  workspaceId: string,
  userId: string,
  opts: { passphrase?: string; passkey?: PasskeyRegistration; stayUnlocked: boolean; kdfParams?: KdfParams }
): Promise<SetupResult> {
  if (!opts.passphrase && !opts.passkey) throw new Error("Choose a passkey or a passphrase to unlock with")
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { error: null })

  const uik = await generateUIK()
  const recovery = generateRecoveryCode()
  const slots: NewE2eSlot[] = []
  if (opts.passkey) slots.push(await passkeySlot(uik.privateKey, opts.passkey))
  if (opts.passphrase) {
    slots.push(await passphraseSlot(uik.privateKey, opts.passphrase, opts.kdfParams ?? DEFAULT_KDF_PARAMS))
  }
  slots.push(await recoverySlot(uik.privateKey, recovery.bytes))

  const ring = toRingView(await e2eKeysApi.setup(workspaceId, { publicKey: bytesToBase64(uik.publicKey), slots }))
  await Promise.all([
    writeCacheRow(workspaceId, userId, ring).catch(warnCacheWrite),
    deleteDeviceKey(workspaceId, userId).catch(warnCacheWrite),
  ])
  const trustPersisted = opts.stayUnlocked
    ? await tryPersistDeviceKey(workspaceId, userId, ring.key.keyId, ring.publicKey, uik.privateKey)
    : false

  if (scope.loadGeneration === generation) {
    setRing(workspaceId, userId, ring)
    setState(workspaceId, userId, {
      status: "unlocked",
      keyId: ring.key.keyId,
      publicKey: ring.publicKey,
      privateKey: uik.privateKey,
      deviceTrusted: trustPersisted,
      error: null,
    })
  }
  return { recoveryCode: recovery.code, trustRequested: opts.stayUnlocked, trustPersisted }
}

function slotsOfKind(ring: RingView, kind: E2eSlotKind): E2eKeySlot[] {
  return ring.slots.filter((slot) => slot.kind === kind)
}

function unlockErrorMessage(err: unknown): string | null {
  if (err instanceof PasskeyCancelledError) return null
  return err instanceof Error ? err.message : "Failed to unlock encrypted scratchpads"
}

async function unlockWithSlot(
  workspaceId: string,
  userId: string,
  stayUnlocked: boolean,
  open: (ring: RingView) => Promise<CryptoKey>
): Promise<DeviceTrustResult | undefined> {
  const scope = getOrCreateScope(workspaceId, userId)
  const ring = scope.ring
  if (!ring) throw new Error("No wrapped key available to unlock")
  const generation = ++scope.loadGeneration
  setState(workspaceId, userId, { status: "unlocking", error: null })

  let privateKey: CryptoKey
  try {
    privateKey = await open(ring)
  } catch (err) {
    if (scope.loadGeneration === generation) {
      setState(workspaceId, userId, { status: "locked", error: unlockErrorMessage(err), privateKey: null })
    }
    throw err
  }
  if (scope.loadGeneration !== generation) return

  const trustPersisted = stayUnlocked
    ? await tryPersistDeviceKey(workspaceId, userId, ring.key.keyId, ring.publicKey, privateKey)
    : false
  const existing = trustPersisted ? undefined : await readDeviceKey(workspaceId, userId).catch(() => undefined)
  const deviceTrusted = trustPersisted || (isStayUnlockedRow(existing) && existing.keyId === ring.key.keyId)
  if (scope.loadGeneration !== generation) return

  setState(workspaceId, userId, {
    status: "unlocked",
    keyId: ring.key.keyId,
    publicKey: ring.publicKey,
    privateKey,
    deviceTrusted,
    error: null,
  })
  await refreshE2eKeyRing(workspaceId, userId).catch(() => {})
  return { trustRequested: stayUnlocked, trustPersisted }
}

export function unlockWithPassphrase(
  workspaceId: string,
  userId: string,
  passphrase: string,
  opts: { stayUnlocked: boolean }
): Promise<DeviceTrustResult | undefined> {
  return unlockWithSlot(workspaceId, userId, opts.stayUnlocked, async (ring) => {
    const slot = slotsOfKind(ring, "passphrase")[0]
    if (!slot?.kdfSalt || !slot.kdfParams) throw new Error("No passphrase is set")
    const kek = await deriveKEK(passphrase, base64ToBytes(slot.kdfSalt), slot.kdfParams)
    return unwrapPrivate(base64ToBytes(slot.wrappedPrivate), kek, ring.publicKey)
  })
}

export function unlockWithPasskey(
  workspaceId: string,
  userId: string,
  opts: { stayUnlocked: boolean }
): Promise<DeviceTrustResult | undefined> {
  return unlockWithSlot(workspaceId, userId, opts.stayUnlocked, async (ring) => {
    const passkeys = slotsOfKind(ring, "passkey").flatMap((slot) =>
      slot.credentialId && slot.prfSalt
        ? [{ credentialId: slot.credentialId, prfSalt: slot.prfSalt, wrappedPrivate: slot.wrappedPrivate }]
        : []
    )
    const { slot, prfOutput } = await evaluatePasskeyPrf(passkeys)
    return unwrapPrivateKeyWithPasskey(slot.wrappedPrivate, prfOutput, ring.publicKey)
  })
}

export function unlockWithRecoveryCode(
  workspaceId: string,
  userId: string,
  code: string,
  opts: { stayUnlocked: boolean }
): Promise<DeviceTrustResult | undefined> {
  return unlockWithSlot(workspaceId, userId, opts.stayUnlocked, async (ring) => {
    const codeBytes = parseRecoveryCode(code)
    const slot = slotsOfKind(ring, "recovery")[0]
    if (!slot?.kdfSalt) throw new Error("No recovery code is set")
    return unwrapPrivateKeyWithRecoveryCode(
      { wrappedPrivate: slot.wrappedPrivate, kdfSalt: slot.kdfSalt },
      codeBytes,
      ring.publicKey
    )
  })
}

function requireUnlockedRing(workspaceId: string, userId: string): { privateKey: CryptoKey; ring: RingView } {
  const scope = getOrCreateScope(workspaceId, userId)
  const { status, privateKey, keyId } = scope.state
  if (status !== "unlocked" || !privateKey || !scope.ring || scope.ring.key.keyId !== keyId) {
    throw new Error("Unlock encrypted scratchpads before changing how you unlock")
  }
  return { privateKey, ring: scope.ring }
}

async function commitRingChange(
  workspaceId: string,
  userId: string,
  keyId: string,
  change: () => Promise<(slots: E2eKeySlot[]) => E2eKeySlot[]>
): Promise<void> {
  let apply: (slots: E2eKeySlot[]) => E2eKeySlot[]
  try {
    apply = await change()
  } catch (err) {
    if (ApiError.isApiError(err) && err.code === E2eKeyErrorCodes.KEY_MISMATCH) {
      await refreshE2eKeyRing(workspaceId, userId).catch(() => {})
    }
    throw err
  }
  const scope = getOrCreateScope(workspaceId, userId)
  if (!scope.ring || scope.ring.key.keyId !== keyId) return
  const ring: RingView = { ...scope.ring, slots: apply(scope.ring.slots) }
  setRing(workspaceId, userId, ring)
  await writeCacheRow(workspaceId, userId, ring).catch(warnCacheWrite)
}

async function addSlot(workspaceId: string, userId: string, build: (privateKey: CryptoKey) => Promise<NewE2eSlot>) {
  const { privateKey, ring } = requireUnlockedRing(workspaceId, userId)
  await commitNewSlot(workspaceId, userId, ring.key.keyId, await build(privateKey))
}

function commitNewSlot(workspaceId: string, userId: string, keyId: string, newSlot: NewE2eSlot): Promise<void> {
  return commitRingChange(workspaceId, userId, keyId, async () => {
    const { slot } = await e2eKeysApi.addSlot(workspaceId, { keyId, slot: newSlot })
    return (slots) => [...slots.filter((s) => slot.kind === "passkey" || s.kind !== slot.kind), slot]
  })
}

export function addPasskey(workspaceId: string, userId: string, registration: PasskeyRegistration): Promise<void> {
  return addSlot(workspaceId, userId, (privateKey) => passkeySlot(privateKey, registration))
}

export function setPassphrase(
  workspaceId: string,
  userId: string,
  passphrase: string,
  kdfParams: KdfParams = DEFAULT_KDF_PARAMS
): Promise<void> {
  return addSlot(workspaceId, userId, (privateKey) => passphraseSlot(privateKey, passphrase, kdfParams))
}

export async function regenerateRecoveryCode(workspaceId: string, userId: string): Promise<string> {
  const recovery = generateRecoveryCode()
  const { privateKey, ring } = requireUnlockedRing(workspaceId, userId)
  const newSlot = await recoverySlot(privateKey, recovery.bytes)
  try {
    await commitNewSlot(workspaceId, userId, ring.key.keyId, newSlot)
  } catch (err) {
    await refreshE2eKeyRing(workspaceId, userId).catch(() => {})
    throw err
  }
  return recovery.code
}

export async function removeSlot(workspaceId: string, userId: string, slotId: string): Promise<void> {
  const { ring } = requireUnlockedRing(workspaceId, userId)
  await commitRingChange(workspaceId, userId, ring.key.keyId, async () => {
    await e2eKeysApi.removeSlot(workspaceId, slotId)
    return (slots) => slots.filter((slot) => slot.id !== slotId)
  })
}

export function passkeyCredentialIds(workspaceId: string, userId: string): string[] {
  const ring = scopes.get(scopeKey(workspaceId, userId))?.ring
  if (!ring) return []
  return slotsOfKind(ring, "passkey").flatMap((slot) => (slot.credentialId ? [slot.credentialId] : []))
}

export async function revokeKeyForUser(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const generation = ++scope.loadGeneration
  await e2eKeysApi.revoke(workspaceId)
  if (scope.loadGeneration !== generation) return
  await applyServerRing(workspaceId, userId, null, generation)
}

export async function lock(workspaceId: string, userId: string): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  try {
    clearAllDecrypted()
  } finally {
    scope.loadGeneration++
    setState(workspaceId, userId, scope.ring ? lockedState(scope.ring) : INITIAL_STATE)
    await deleteDeviceKey(workspaceId, userId)
  }
}

export async function setDeviceTrust(workspaceId: string, userId: string, trust: boolean): Promise<void> {
  const scope = getOrCreateScope(workspaceId, userId)
  const { status, privateKey, keyId, publicKey } = scope.state
  if (trust) {
    if (status !== "unlocked" || !privateKey || !keyId || !publicKey) {
      throw new Error("Unlock encrypted scratchpads before staying unlocked on this device")
    }
    await persistDeviceKey(workspaceId, userId, keyId, publicKey, privateKey)
    setState(workspaceId, userId, { deviceTrusted: true })
    return
  }
  await deleteDeviceKey(workspaceId, userId)
  setState(workspaceId, userId, { deviceTrusted: false })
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

export function getE2eUnlockSlots(workspaceId: string, userId: string): readonly E2eUnlockSlotSummary[] {
  return scopes.get(scopeKey(workspaceId, userId))?.slotSummaries ?? NO_SLOTS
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

export function useE2eUnlockSlots(workspaceId: string, userId: string): readonly E2eUnlockSlotSummary[] {
  return useSyncExternalStore(
    (listener) => subscribe(workspaceId, userId, listener),
    () => getE2eUnlockSlots(workspaceId, userId),
    () => NO_SLOTS
  )
}

export function resetE2eSessionStoreCache(): void {
  scopes.clear()
  listeners.clear()
  clearAllDecrypted()
}
