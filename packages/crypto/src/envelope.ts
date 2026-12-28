import { bytesToBase64, base64ToBytes, concatBytes, utf8Decode, utf8Encode } from "./encoding"
import { importRecipientPublicKey, open as hpkeOpen, seal as hpkeSeal } from "./hpke"

export const ENVELOPE_VERSION = 1
const MESSAGE_KEY_LENGTH = 32
const IV_LENGTH = 12

export interface EnvelopeRecipientPublic {
  recipientKeyId: string
  publicKey: Uint8Array
}

export interface EnvelopeRecipient {
  recipientKeyId: string
  enc: string
  ct: string
}

export interface Envelope {
  v: number
  ciphertext: string
  iv: string
  aad: string
  recipients: EnvelopeRecipient[]
}

export interface EncryptInput {
  payload: Uint8Array | string
  recipients: EnvelopeRecipientPublic[]
  aad?: Uint8Array
}

export interface EncryptResult {
  envelope: Envelope
}

export async function encryptPayload(input: EncryptInput): Promise<EncryptResult> {
  if (input.recipients.length === 0) {
    throw new Error("encryptPayload: at least one recipient is required")
  }

  const messageKeyBytes = new Uint8Array(MESSAGE_KEY_LENGTH)
  crypto.getRandomValues(messageKeyBytes)

  const iv = new Uint8Array(IV_LENGTH)
  crypto.getRandomValues(iv)

  const plaintext: Uint8Array<ArrayBuffer> =
    typeof input.payload === "string" ? utf8Encode(input.payload) : new Uint8Array(input.payload)
  const aad: Uint8Array<ArrayBuffer> = input.aad ? new Uint8Array(input.aad) : new Uint8Array(0)

  const messageKey = await crypto.subtle.importKey("raw", messageKeyBytes, { name: "AES-GCM" }, false, ["encrypt"])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, messageKey, plaintext)
  )

  const recipients: EnvelopeRecipient[] = await Promise.all(
    input.recipients.map(async (recipient) => {
      const pubKey = await importRecipientPublicKey(recipient.publicKey)
      const sealed = await hpkeSeal({
        recipientPublicKey: pubKey,
        plaintext: messageKeyBytes,
        aad,
      })
      return {
        recipientKeyId: recipient.recipientKeyId,
        enc: bytesToBase64(sealed.enc),
        ct: bytesToBase64(sealed.ct),
      }
    })
  )

  return {
    envelope: {
      v: ENVELOPE_VERSION,
      ciphertext: bytesToBase64(ciphertext),
      iv: bytesToBase64(iv),
      aad: bytesToBase64(aad),
      recipients,
    },
  }
}

export interface DecryptInput {
  envelope: Envelope
  privateKey: CryptoKey
  recipientKeyId: string
}

export async function decryptPayload(input: DecryptInput): Promise<Uint8Array> {
  if (input.envelope.v !== ENVELOPE_VERSION) {
    throw new Error(`Unsupported envelope version: ${input.envelope.v}`)
  }

  const entry = input.envelope.recipients.find((r) => r.recipientKeyId === input.recipientKeyId)
  if (!entry) {
    throw new Error(`Envelope is not addressed to ${input.recipientKeyId}`)
  }

  const aad = base64ToBytes(input.envelope.aad)
  const messageKeyBytes = await hpkeOpen({
    recipientPrivateKey: input.privateKey,
    enc: base64ToBytes(entry.enc),
    ct: base64ToBytes(entry.ct),
    aad,
  })

  const messageKey = await crypto.subtle.importKey("raw", messageKeyBytes, { name: "AES-GCM" }, false, ["decrypt"])
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(input.envelope.iv), additionalData: aad },
      messageKey,
      base64ToBytes(input.envelope.ciphertext)
    )
  )
  return plaintext
}

export async function decryptPayloadAsString(input: DecryptInput): Promise<string> {
  return utf8Decode(await decryptPayload(input))
}

export function buildMessageAad(parts: { streamId: string; messageId: string; senderId: string }): Uint8Array {
  return concatBytes(
    utf8Encode(parts.streamId),
    utf8Encode("|"),
    utf8Encode(parts.messageId),
    utf8Encode("|"),
    utf8Encode(parts.senderId)
  )
}

export interface MessageAadBinding {
  streamId: string
  messageIds: readonly string[]
  senderId: string
}

export function isMessageAadFor(aadBase64: string, expected: MessageAadBinding): boolean {
  if (expected.streamId.length === 0 || expected.senderId.length === 0) return false
  return expected.messageIds.some(
    (messageId) =>
      messageId.length > 0 &&
      isAadFor(aadBase64, buildMessageAad({ streamId: expected.streamId, messageId, senderId: expected.senderId }))
  )
}

export function isAadFor(aadBase64: string, expected: Uint8Array): boolean {
  let aad: Uint8Array
  try {
    aad = base64ToBytes(aadBase64)
  } catch {
    return false
  }
  return bytesEqual(aad, expected)
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
