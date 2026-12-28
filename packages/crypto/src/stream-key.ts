import { base64ToBytes, bytesToBase64, concatBytes, utf8Decode, utf8Encode } from "./encoding"
import { importRecipientPublicKey, open as hpkeOpen, seal as hpkeSeal } from "./hpke"

export const STREAM_ENVELOPE_VERSION = 2
const SSK_LENGTH = 32
const IV_LENGTH = 12

function assertBoundAad(fn: string, aad: Uint8Array): void {
  if (aad.length === 0) {
    throw new Error(`${fn}: aad must be non-empty (see buildMessageAad/buildWrapAad)`)
  }
}

export function generateStreamKey(): Uint8Array<ArrayBuffer> {
  const key = new Uint8Array(SSK_LENGTH)
  crypto.getRandomValues(key)
  return key
}

export interface StreamEnvelope {
  v: number
  keyGeneration: number
  iv: string
  aad: string
}

export interface SealMessageInput {
  key: Uint8Array
  keyGeneration: number
  payload: Uint8Array | string
  aad: Uint8Array
}

export interface SealMessageResult {
  envelope: StreamEnvelope
  ciphertext: Uint8Array<ArrayBuffer>
}

export async function sealMessage(input: SealMessageInput): Promise<SealMessageResult> {
  if (input.key.length !== SSK_LENGTH) {
    throw new Error(`sealMessage: SSK must be ${SSK_LENGTH} bytes, got ${input.key.length}`)
  }
  assertBoundAad("sealMessage", input.aad)

  const iv = new Uint8Array(IV_LENGTH)
  crypto.getRandomValues(iv)

  const plaintext: Uint8Array<ArrayBuffer> =
    typeof input.payload === "string" ? utf8Encode(input.payload) : new Uint8Array(input.payload)
  const aad: Uint8Array<ArrayBuffer> = new Uint8Array(input.aad)

  const sskKey = await crypto.subtle.importKey("raw", new Uint8Array(input.key), { name: "AES-GCM" }, false, [
    "encrypt",
  ])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, sskKey, plaintext)
  )

  return {
    envelope: {
      v: STREAM_ENVELOPE_VERSION,
      keyGeneration: input.keyGeneration,
      iv: bytesToBase64(iv),
      aad: bytesToBase64(aad),
    },
    ciphertext,
  }
}

export interface OpenMessageInput {
  key: Uint8Array
  envelope: StreamEnvelope
  ciphertext: Uint8Array
}

export async function openMessage(input: OpenMessageInput): Promise<Uint8Array<ArrayBuffer>> {
  if (input.envelope.v !== STREAM_ENVELOPE_VERSION) {
    throw new Error(`Unsupported stream envelope version: ${input.envelope.v}`)
  }
  if (input.key.length !== SSK_LENGTH) {
    throw new Error(`openMessage: SSK must be ${SSK_LENGTH} bytes, got ${input.key.length}`)
  }

  const aad = base64ToBytes(input.envelope.aad)
  const sskKey = await crypto.subtle.importKey("raw", new Uint8Array(input.key), { name: "AES-GCM" }, false, [
    "decrypt",
  ])
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(input.envelope.iv), additionalData: aad },
      sskKey,
      new Uint8Array(input.ciphertext)
    )
  )
  return plaintext
}

export async function openMessageAsString(input: OpenMessageInput): Promise<string> {
  return utf8Decode(await openMessage(input))
}

export interface StreamKeyWrap {
  enc: Uint8Array<ArrayBuffer>
  ct: Uint8Array<ArrayBuffer>
}

export interface WrapStreamKeyInput {
  key: Uint8Array
  recipientPublicKey: Uint8Array
  aad: Uint8Array
}

export async function wrapStreamKey(input: WrapStreamKeyInput): Promise<StreamKeyWrap> {
  if (input.key.length !== SSK_LENGTH) {
    throw new Error(`wrapStreamKey: SSK must be ${SSK_LENGTH} bytes, got ${input.key.length}`)
  }
  assertBoundAad("wrapStreamKey", input.aad)
  const recipient = await importRecipientPublicKey(input.recipientPublicKey)
  const sealed = await hpkeSeal({ recipientPublicKey: recipient, plaintext: new Uint8Array(input.key), aad: input.aad })
  return { enc: sealed.enc, ct: sealed.ct }
}

export interface UnwrapStreamKeyInput {
  enc: Uint8Array
  ct: Uint8Array
  recipientPrivateKey: CryptoKey
  aad: Uint8Array
}

export async function unwrapStreamKey(input: UnwrapStreamKeyInput): Promise<Uint8Array<ArrayBuffer>> {
  assertBoundAad("unwrapStreamKey", input.aad)
  const key = await hpkeOpen({
    recipientPrivateKey: input.recipientPrivateKey,
    enc: input.enc,
    ct: input.ct,
    aad: input.aad,
  })
  if (key.length !== SSK_LENGTH) {
    throw new Error(`unwrapStreamKey: recovered key is ${key.length} bytes, expected ${SSK_LENGTH}`)
  }
  return key
}

export function buildWrapAad(parts: {
  streamId: string
  keyGeneration: number
  recipientKeyId: string
}): Uint8Array<ArrayBuffer> {
  if (parts.streamId.length === 0 || parts.recipientKeyId.length === 0) {
    throw new Error("buildWrapAad: streamId and recipientKeyId must be non-empty")
  }
  if (parts.streamId.includes("|") || parts.recipientKeyId.includes("|")) {
    throw new Error("buildWrapAad: streamId and recipientKeyId must not contain '|'")
  }
  if (!Number.isInteger(parts.keyGeneration) || parts.keyGeneration < 0) {
    throw new Error("buildWrapAad: keyGeneration must be a non-negative integer")
  }
  return concatBytes(
    utf8Encode(parts.streamId),
    utf8Encode("|"),
    utf8Encode(String(parts.keyGeneration)),
    utf8Encode("|"),
    utf8Encode(parts.recipientKeyId)
  )
}

export function buildNameAad(parts: { streamId: string; keyGeneration: number }): Uint8Array<ArrayBuffer> {
  if (parts.streamId.length === 0) {
    throw new Error("buildNameAad: streamId must be non-empty")
  }
  if (parts.streamId.includes("|")) {
    throw new Error("buildNameAad: streamId must not contain '|'")
  }
  if (!Number.isInteger(parts.keyGeneration) || parts.keyGeneration < 0) {
    throw new Error("buildNameAad: keyGeneration must be a non-negative integer")
  }
  return concatBytes(
    utf8Encode(parts.streamId),
    utf8Encode("|"),
    utf8Encode("name"),
    utf8Encode("|"),
    utf8Encode(String(parts.keyGeneration))
  )
}

export function buildDecisionAad(parts: {
  streamId: string
  decisionId: string
  requesterBotId: string
}): Uint8Array<ArrayBuffer> {
  return decisionAad("buildDecisionAad", "decision", parts.streamId, parts.decisionId, parts.requesterBotId)
}

export function buildDecisionNoteAad(parts: {
  streamId: string
  decisionId: string
  decidedBy: string
}): Uint8Array<ArrayBuffer> {
  return decisionAad("buildDecisionNoteAad", "decision-note", parts.streamId, parts.decisionId, parts.decidedBy)
}

function decisionAad(
  fn: string,
  label: string,
  streamId: string,
  decisionId: string,
  actorId: string
): Uint8Array<ArrayBuffer> {
  for (const [name, value] of [
    ["streamId", streamId],
    ["decisionId", decisionId],
    ["actorId", actorId],
  ] as const) {
    if (value.length === 0) throw new Error(`${fn}: ${name} must be non-empty`)
    if (value.includes("|")) throw new Error(`${fn}: ${name} must not contain '|'`)
  }
  return concatBytes(
    utf8Encode(streamId),
    utf8Encode("|"),
    utf8Encode(label),
    utf8Encode("|"),
    utf8Encode(decisionId),
    utf8Encode("|"),
    utf8Encode(actorId)
  )
}

export function buildSummaryAad(parts: { streamId: string; keyGeneration: number }): Uint8Array<ArrayBuffer> {
  if (parts.streamId.length === 0) {
    throw new Error("buildSummaryAad: streamId must be non-empty")
  }
  if (parts.streamId.includes("|")) {
    throw new Error("buildSummaryAad: streamId must not contain '|'")
  }
  if (!Number.isInteger(parts.keyGeneration) || parts.keyGeneration < 0) {
    throw new Error("buildSummaryAad: keyGeneration must be a non-negative integer")
  }
  return concatBytes(
    utf8Encode(parts.streamId),
    utf8Encode("|"),
    utf8Encode("summary"),
    utf8Encode("|"),
    utf8Encode(String(parts.keyGeneration))
  )
}

export function buildTranscriptAad(parts: {
  rootStreamId: string
  streamId: string
  sessionId: string
  keyGeneration: number
}): Uint8Array<ArrayBuffer> {
  for (const [name, value] of [
    ["rootStreamId", parts.rootStreamId],
    ["streamId", parts.streamId],
    ["sessionId", parts.sessionId],
  ] as const) {
    if (value.length === 0) throw new Error(`buildTranscriptAad: ${name} must be non-empty`)
    if (value.includes("|")) throw new Error(`buildTranscriptAad: ${name} must not contain '|'`)
  }
  if (!Number.isInteger(parts.keyGeneration) || parts.keyGeneration < 0) {
    throw new Error("buildTranscriptAad: keyGeneration must be a non-negative integer")
  }
  return concatBytes(
    utf8Encode(parts.rootStreamId),
    utf8Encode("|"),
    utf8Encode("transcript"),
    utf8Encode("|"),
    utf8Encode(parts.streamId),
    utf8Encode("|"),
    utf8Encode(parts.sessionId),
    utf8Encode("|"),
    utf8Encode(String(parts.keyGeneration))
  )
}
