import { parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@tiptap/react"
import type { StreamEvent } from "@threahq/types"
import {
  base64ToBytes,
  buildMessageAad,
  buildNameAad,
  bytesToBase64,
  decryptPayloadAsString,
  ENVELOPE_VERSION,
  isMessageAadFor,
  openMessageAsString,
  parseSealedPayload,
  sealMessage,
  serializeSealedPayload,
  STREAM_ENVELOPE_VERSION,
  type AttachmentRef,
  type Envelope,
  type SealedSourceItem,
  type StreamEnvelope,
} from "@threahq/crypto"
import { resolveStreamKey } from "./stream-key-cache"

export { parseSealedPayload } from "@threahq/crypto"

export interface SealStreamMessageInput {
  contentMarkdown: string
  streamId: string
  messageId: string
  senderId: string
  ssk: Uint8Array
  keyGeneration: number
  attachmentRefs?: AttachmentRef[]
  draftContentJson?: unknown
}

export interface SealStreamMessageResult {
  ciphertext: string
  envelope: StreamEnvelope
  e2eVersion: number
}

export async function sealStreamMessage(input: SealStreamMessageInput): Promise<SealStreamMessageResult> {
  const aad = buildMessageAad({
    streamId: input.streamId,
    messageId: input.messageId,
    senderId: input.senderId,
  })
  const { envelope, ciphertext } = await sealMessage({
    key: input.ssk,
    keyGeneration: input.keyGeneration,
    payload: serializeSealedPayload(input.contentMarkdown, {
      attachmentRefs: input.attachmentRefs,
      draftContentJson: input.draftContentJson,
    }),
    aad,
  })
  return { ciphertext: bytesToBase64(ciphertext), envelope, e2eVersion: STREAM_ENVELOPE_VERSION }
}

export async function sealStreamName(input: {
  name: string
  streamId: string
  ssk: Uint8Array
  keyGeneration: number
}): Promise<{ ciphertext: string; envelope: StreamEnvelope }> {
  const aad = buildNameAad({ streamId: input.streamId, keyGeneration: input.keyGeneration })
  const { envelope, ciphertext } = await sealMessage({
    key: input.ssk,
    keyGeneration: input.keyGeneration,
    payload: input.name,
    aad,
  })
  return { ciphertext: bytesToBase64(ciphertext), envelope }
}

export async function tryOpenStreamName(
  payload: { ciphertext?: string | null; envelope?: unknown },
  opts: DecryptMessageOpts
): Promise<string | null> {
  const env = parseStreamEnvelope(payload.envelope)
  if (!env || typeof payload.ciphertext !== "string") return null
  try {
    const ssk = await resolveStreamKey({
      workspaceId: opts.workspaceId,
      streamId: opts.rootStreamId ?? opts.streamId,
      keyGeneration: env.keyGeneration,
      recipientKeyId: opts.recipientKeyId,
      privateKey: opts.privateKey,
    })
    if (!ssk) return null
    return await openMessageAsString({ key: ssk, envelope: env, ciphertext: base64ToBytes(payload.ciphertext) })
  } catch {
    return null
  }
}

export interface SealedFor {
  messageIds: string[]
  senderId: string
}

export interface DecryptMessagePayload {
  contentMarkdown: string
  contentJson?: JSONContent
  ciphertext?: string
  envelope?: unknown
  e2eVersion?: number
  sealedFor: SealedFor | null
}

export interface SealedMessageEvent {
  ciphertext: string
  envelope: unknown
  contentMarkdown?: string
  contentJson?: JSONContent
  sealedFor: SealedFor
}

export function readSealedMessageEvent(event: StreamEvent): SealedMessageEvent | null {
  if (event.eventType !== "message_created") return null
  const payload = event.payload as Record<string, unknown> | undefined
  if (!payload || typeof payload.ciphertext !== "string" || !payload.envelope) return null
  const messageIds = [payload.messageId, payload.clientMessageId].filter((id): id is string => typeof id === "string")
  return {
    ciphertext: payload.ciphertext,
    envelope: payload.envelope,
    contentMarkdown: typeof payload.contentMarkdown === "string" ? payload.contentMarkdown : undefined,
    contentJson: payload.contentJson as JSONContent | undefined,
    sealedFor: { messageIds, senderId: event.actorId ?? "" },
  }
}

export interface DecryptedMessageContent {
  contentMarkdown: string
  contentJson: JSONContent
  attachmentRefs?: AttachmentRef[]
  sources?: SealedSourceItem[]
}

declare const decryptGatePassed: unique symbol

export type DecryptMessageOpts = DecryptMessageFields & { readonly [decryptGatePassed]: true }

export interface DecryptMessageFields {
  privateKey: CryptoKey
  recipientKeyId: string
  workspaceId: string
  streamId: string
  rootStreamId?: string
}

export async function tryDecryptMessagePayload(
  payload: DecryptMessagePayload,
  opts: DecryptMessageOpts
): Promise<DecryptedMessageContent | null> {
  const version = readEnvelopeVersion(payload.envelope)
  if (version === STREAM_ENVELOPE_VERSION) {
    return tryOpenStreamMessage(payload, opts)
  }
  return tryDecryptFanoutMessage(payload, opts)
}

async function tryOpenStreamMessage(
  payload: DecryptMessagePayload,
  opts: DecryptMessageOpts
): Promise<DecryptedMessageContent | null> {
  const env = parseStreamEnvelope(payload.envelope)
  if (!env || typeof payload.ciphertext !== "string") return null
  const streamId = opts.rootStreamId ?? opts.streamId
  if (payload.sealedFor && !isMessageAadFor(env.aad, { streamId, ...payload.sealedFor })) return null
  try {
    const ssk = await resolveStreamKey({
      workspaceId: opts.workspaceId,
      streamId,
      keyGeneration: env.keyGeneration,
      recipientKeyId: opts.recipientKeyId,
      privateKey: opts.privateKey,
    })
    if (!ssk) return null
    const raw = await openMessageAsString({
      key: ssk,
      envelope: env,
      ciphertext: base64ToBytes(payload.ciphertext),
    })
    const { contentMarkdown, attachmentRefs, sources, draftContentJson } = parseSealedPayload(raw)
    const contentJson = draftContentJson != null ? (draftContentJson as JSONContent) : parseMarkdown(contentMarkdown)
    return { contentMarkdown, contentJson, attachmentRefs, sources }
  } catch {
    return null
  }
}

async function tryDecryptFanoutMessage(
  payload: DecryptMessagePayload,
  opts: DecryptMessageOpts
): Promise<DecryptedMessageContent | null> {
  const env = parseEnvelope(payload.envelope)
  if (!env) return null
  try {
    const markdown = await decryptPayloadAsString({
      envelope: env,
      privateKey: opts.privateKey,
      recipientKeyId: opts.recipientKeyId,
    })
    return { contentMarkdown: markdown, contentJson: parseMarkdown(markdown), attachmentRefs: [], sources: [] }
  } catch {
    return null
  }
}

function readEnvelopeVersion(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null
  const v = (raw as { v?: unknown }).v
  return typeof v === "number" ? v : null
}

export function parseStreamEnvelope(raw: unknown): StreamEnvelope | null {
  if (!raw || typeof raw !== "object") return null
  const candidate = raw as Partial<StreamEnvelope>
  if (
    candidate.v !== STREAM_ENVELOPE_VERSION ||
    typeof candidate.keyGeneration !== "number" ||
    typeof candidate.iv !== "string" ||
    typeof candidate.aad !== "string"
  ) {
    return null
  }
  return candidate as StreamEnvelope
}

function parseEnvelope(raw: unknown): Envelope | null {
  if (!raw || typeof raw !== "object") return null
  const candidate = raw as Partial<Envelope>
  if (
    candidate.v !== ENVELOPE_VERSION ||
    typeof candidate.ciphertext !== "string" ||
    typeof candidate.iv !== "string" ||
    typeof candidate.aad !== "string" ||
    !Array.isArray(candidate.recipients)
  ) {
    return null
  }
  return candidate as Envelope
}
