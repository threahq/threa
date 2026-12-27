import {
  base64ToBytes,
  buildWrapAad,
  bytesToBase64,
  generateStreamKey,
  unwrapStreamKey,
  wrapStreamKey,
} from "@threahq/crypto"
import type { E2eKeyRollRecipient, E2eKeyWrapsResponse } from "@threahq/types"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"
import { registerDecryptedCache } from "./decrypted-cache"

interface CachedStreamKey {
  keyGeneration: number
  key: Uint8Array
}

const keys = new Map<string, Uint8Array>()
const currentGenerations = new Map<string, number>()
const inflight = new Map<string, Promise<Uint8Array | null>>()
const wrapsByStream = new Map<string, E2eKeyWrapsResponse>()
const wrapsInflight = new Map<string, Promise<E2eKeyWrapsResponse>>()

let lifecycle = 0

function keySlot(workspaceId: string, streamId: string, keyGeneration: number): string {
  return `${workspaceId}:${streamId}:${keyGeneration}`
}

function streamSlot(workspaceId: string, streamId: string): string {
  return `${workspaceId}:${streamId}`
}

export function getStreamKeyWraps(
  workspaceId: string,
  streamId: string,
  options?: { refresh?: boolean }
): Promise<E2eKeyWrapsResponse> {
  const slot = streamSlot(workspaceId, streamId)
  const cached = wrapsByStream.get(slot)
  if (cached && !options?.refresh) return Promise.resolve(cached)
  const pending = wrapsInflight.get(slot)
  if (pending) return pending

  const startLifecycle = lifecycle
  const holder: { promise?: Promise<E2eKeyWrapsResponse> } = {}
  holder.promise = e2eKeyWrapsApi
    .get(workspaceId, streamId)
    .then((data) => {
      if (startLifecycle === lifecycle && wrapsInflight.get(slot) === holder.promise) {
        wrapsByStream.set(slot, data)
        raiseCurrentGeneration(slot, data.currentKeyGeneration)
      }
      return data
    })
    .finally(() => {
      if (wrapsInflight.get(slot) === holder.promise) wrapsInflight.delete(slot)
    })
  wrapsInflight.set(slot, holder.promise)
  return holder.promise
}

function forgetStreamKeyWraps(workspaceId: string, streamId: string): void {
  const slot = streamSlot(workspaceId, streamId)
  wrapsByStream.delete(slot)
  wrapsInflight.delete(slot)
}

function raiseCurrentGeneration(slot: string, keyGeneration: number): void {
  const prior = currentGenerations.get(slot)
  if (prior === undefined || keyGeneration > prior) currentGenerations.set(slot, keyGeneration)
}

export interface ResolveStreamKeyInput {
  workspaceId: string
  streamId: string
  keyGeneration: number
  recipientKeyId: string
  privateKey: CryptoKey
}

export function putStreamKey(workspaceId: string, streamId: string, keyGeneration: number, key: Uint8Array): void {
  keys.set(keySlot(workspaceId, streamId, keyGeneration), key)
  raiseCurrentGeneration(streamSlot(workspaceId, streamId), keyGeneration)
}

export interface ProvisionOwnerStreamKeyInput {
  workspaceId: string
  streamId: string
  ownerKeyId: string
  ownerPublicKey: Uint8Array
}

export async function provisionOwnerStreamKey(input: ProvisionOwnerStreamKeyInput): Promise<void> {
  const startLifecycle = lifecycle
  const ssk = generateStreamKey()
  const wrap = await wrapStreamKey({
    key: ssk,
    recipientPublicKey: input.ownerPublicKey,
    aad: buildWrapAad({ streamId: input.streamId, keyGeneration: 0, recipientKeyId: input.ownerKeyId }),
  })
  await e2eKeyWrapsApi.store(input.workspaceId, input.streamId, {
    wrapEnc: bytesToBase64(wrap.enc),
    wrapCt: bytesToBase64(wrap.ct),
  })
  if (startLifecycle !== lifecycle) return
  forgetStreamKeyWraps(input.workspaceId, input.streamId)
  putStreamKey(input.workspaceId, input.streamId, 0, ssk)
}

export interface RekeyStreamInput {
  workspaceId: string
  streamId: string
  nextGeneration: number
  ownerKeyId: string
  ownerPublicKey: Uint8Array
  actorRecipients: E2eKeyRollRecipient[]
}

export async function rekeyStream(input: RekeyStreamInput): Promise<void> {
  const startLifecycle = lifecycle
  const ssk = generateStreamKey()
  const recipients = [
    { recipientKeyId: input.ownerKeyId, recipientKind: "user" as const, publicKey: input.ownerPublicKey },
    ...input.actorRecipients.map((r) => ({
      recipientKeyId: r.recipientKeyId,
      recipientKind: r.recipientKind,
      publicKey: base64ToBytes(r.publicKey),
    })),
  ]

  const wraps = await Promise.all(
    recipients.map(async (r) => {
      const wrap = await wrapStreamKey({
        key: ssk,
        recipientPublicKey: r.publicKey,
        aad: buildWrapAad({
          streamId: input.streamId,
          keyGeneration: input.nextGeneration,
          recipientKeyId: r.recipientKeyId,
        }),
      })
      return {
        recipientKeyId: r.recipientKeyId,
        recipientKind: r.recipientKind,
        wrapEnc: bytesToBase64(wrap.enc),
        wrapCt: bytesToBase64(wrap.ct),
      }
    })
  )

  await e2eKeyWrapsApi.roll(input.workspaceId, input.streamId, { keyGeneration: input.nextGeneration, wraps })
  if (startLifecycle !== lifecycle) return
  forgetStreamKeyWraps(input.workspaceId, input.streamId)
  putStreamKey(input.workspaceId, input.streamId, input.nextGeneration, ssk)
}

export interface ReviveActorWrapsInput {
  workspaceId: string
  streamId: string
  userId: string
  ownerKeyId: string
  ownerPrivateKey: CryptoKey
  refresh?: boolean
}

export type ReviveActorWrapsResult = "revived" | "none-missing" | "not-owner" | "no-key" | "retired"

export interface MissingActorWrap {
  recipient: E2eKeyRollRecipient
  keyGeneration: number
}

export function computeMissingActorWraps(
  data: Pick<E2eKeyWrapsResponse, "currentKeyGeneration" | "wraps"> & {
    liveActorRecipients: E2eKeyRollRecipient[] | undefined
  }
): MissingActorWrap[] {
  const { currentKeyGeneration, wraps } = data
  const hasWrap = (recipientKeyId: string, keyGeneration: number) =>
    wraps.some((w) => w.keyGeneration === keyGeneration && w.recipientKeyId === recipientKeyId)
  const enclaveHeldGenerations = [
    ...new Set(
      wraps
        .filter((w) => w.recipientKind === "enclave" && w.keyGeneration < currentKeyGeneration)
        .map((w) => w.keyGeneration)
    ),
  ]

  const missing: MissingActorWrap[] = []
  for (const recipient of data.liveActorRecipients ?? []) {
    if (!hasWrap(recipient.recipientKeyId, currentKeyGeneration)) {
      missing.push({ recipient, keyGeneration: currentKeyGeneration })
    }
    if (recipient.recipientKind !== "enclave") continue
    for (const keyGeneration of enclaveHeldGenerations) {
      if (!hasWrap(recipient.recipientKeyId, keyGeneration)) {
        missing.push({ recipient, keyGeneration })
      }
    }
  }
  return missing
}

const reviveInflight = new Map<string, Promise<ReviveActorWrapsResult>>()

export async function reviveStaleActorWraps(input: ReviveActorWrapsInput): Promise<ReviveActorWrapsResult> {
  const slot = streamSlot(input.workspaceId, input.streamId)
  const pending = reviveInflight.get(slot)
  if (pending) return pending

  const startLifecycle = lifecycle
  const holder: { promise?: Promise<ReviveActorWrapsResult> } = {}
  holder.promise = doReviveStaleActorWraps(input, startLifecycle).finally(() => {
    if (reviveInflight.get(slot) === holder.promise) reviveInflight.delete(slot)
  })
  reviveInflight.set(slot, holder.promise)
  return holder.promise
}

async function doReviveStaleActorWraps(
  input: ReviveActorWrapsInput,
  startLifecycle: number
): Promise<ReviveActorWrapsResult> {
  const data = await getStreamKeyWraps(input.workspaceId, input.streamId, { refresh: input.refresh })
  if (startLifecycle !== lifecycle) return "retired"
  const { currentKeyGeneration, ownerUserId } = data

  if (ownerUserId !== input.userId) return "not-owner"

  const missing = computeMissingActorWraps(data)
  if (missing.length === 0) return "none-missing"

  const sskByGeneration = new Map<number, Uint8Array>()
  for (const keyGeneration of new Set(missing.map((m) => m.keyGeneration))) {
    const ssk = await unwrapOwnerGeneration(input, data, keyGeneration, startLifecycle)
    if (startLifecycle !== lifecycle) return "retired"
    if (ssk) sskByGeneration.set(keyGeneration, ssk)
  }
  const wrappable = missing.filter((m) => sskByGeneration.has(m.keyGeneration))
  if (wrappable.length === 0) return "no-key"

  const rewraps = await Promise.all(
    wrappable.map(async ({ recipient, keyGeneration }) => {
      const wrap = await wrapStreamKey({
        key: sskByGeneration.get(keyGeneration)!,
        recipientPublicKey: base64ToBytes(recipient.publicKey),
        aad: buildWrapAad({
          streamId: input.streamId,
          keyGeneration,
          recipientKeyId: recipient.recipientKeyId,
        }),
      })
      return {
        keyGeneration,
        recipientKeyId: recipient.recipientKeyId,
        recipientKind: recipient.recipientKind,
        wrapEnc: bytesToBase64(wrap.enc),
        wrapCt: bytesToBase64(wrap.ct),
      }
    })
  )

  if (startLifecycle !== lifecycle) return "retired"
  await e2eKeyWrapsApi.reviveActorWraps(input.workspaceId, input.streamId, {
    keyGeneration: currentKeyGeneration,
    wraps: rewraps,
  })
  forgetStreamKeyWraps(input.workspaceId, input.streamId)
  return "revived"
}

async function unwrapOwnerGeneration(
  input: ReviveActorWrapsInput,
  data: Pick<E2eKeyWrapsResponse, "wraps">,
  keyGeneration: number,
  startLifecycle: number
): Promise<Uint8Array | null> {
  const cached = keys.get(keySlot(input.workspaceId, input.streamId, keyGeneration))
  if (cached) return cached

  const ownerWrap = data.wraps.find((w) => w.keyGeneration === keyGeneration && w.recipientKeyId === input.ownerKeyId)
  if (!ownerWrap) return null
  try {
    const key = await unwrapStreamKey({
      enc: base64ToBytes(ownerWrap.wrapEnc),
      ct: base64ToBytes(ownerWrap.wrapCt),
      recipientPrivateKey: input.ownerPrivateKey,
      aad: buildWrapAad({ streamId: input.streamId, keyGeneration, recipientKeyId: input.ownerKeyId }),
    })
    if (startLifecycle !== lifecycle) return null
    keys.set(keySlot(input.workspaceId, input.streamId, keyGeneration), key)
    return key
  } catch {
    return null
  }
}

export async function resolveStreamKey(input: ResolveStreamKeyInput): Promise<Uint8Array | null> {
  const slot = keySlot(input.workspaceId, input.streamId, input.keyGeneration)
  const cached = keys.get(slot)
  if (cached) return cached

  const pending = inflight.get(slot)
  if (pending) return pending

  const holder: { promise?: Promise<Uint8Array | null> } = {}
  holder.promise = fetchAndUnwrap(input, lifecycle, input.keyGeneration)
    .then((res) => res.key)
    .finally(() => {
      if (inflight.get(slot) === holder.promise) inflight.delete(slot)
    })

  inflight.set(slot, holder.promise)
  return holder.promise
}

export async function resolveCurrentStreamKey(
  input: Omit<ResolveStreamKeyInput, "keyGeneration">,
  options?: { refresh?: boolean }
): Promise<CachedStreamKey | null> {
  const cachedGen = currentGenerations.get(streamSlot(input.workspaceId, input.streamId))
  if (!options?.refresh && cachedGen !== undefined) {
    const cachedKey = keys.get(keySlot(input.workspaceId, input.streamId, cachedGen))
    if (cachedKey) return { keyGeneration: cachedGen, key: cachedKey }
  }

  const { keyGeneration, key } = await fetchAndUnwrap(input, lifecycle, undefined, options?.refresh)
  return key ? { keyGeneration, key } : null
}

async function fetchAndUnwrap(
  input: Omit<ResolveStreamKeyInput, "keyGeneration">,
  startLifecycle: number,
  keyGeneration?: number,
  refresh = false
): Promise<{ keyGeneration: number; key: Uint8Array | null }> {
  let data = await getStreamKeyWraps(input.workspaceId, input.streamId, { refresh })
  if (!refresh && keyGeneration !== undefined && keyGeneration > data.currentKeyGeneration) {
    data = await getStreamKeyWraps(input.workspaceId, input.streamId, { refresh: true })
  }
  const generation = keyGeneration ?? data.currentKeyGeneration
  if (startLifecycle !== lifecycle) return { keyGeneration: generation, key: null }

  const wrap = data.wraps.find((w) => w.keyGeneration === generation && w.recipientKeyId === input.recipientKeyId)
  if (!wrap) return { keyGeneration: generation, key: null }

  const key = await unwrapStreamKey({
    enc: base64ToBytes(wrap.wrapEnc),
    ct: base64ToBytes(wrap.wrapCt),
    recipientPrivateKey: input.privateKey,
    aad: buildWrapAad({ streamId: input.streamId, keyGeneration: generation, recipientKeyId: input.recipientKeyId }),
  })
  if (startLifecycle !== lifecycle) return { keyGeneration: generation, key: null }
  keys.set(keySlot(input.workspaceId, input.streamId, generation), key)
  return { keyGeneration: generation, key }
}

export function clearStreamKeyCache(): void {
  lifecycle++
  keys.clear()
  currentGenerations.clear()
  inflight.clear()
  reviveInflight.clear()
  wrapsByStream.clear()
  wrapsInflight.clear()
}

registerDecryptedCache(clearStreamKeyCache)
