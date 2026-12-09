import { base64ToBytes, bytesToBase64, utf8Encode } from "./encoding"
import { generateStreamKey, openMessage, sealMessage, STREAM_ENVELOPE_VERSION } from "./stream-key"

export interface AttachmentRef {
  attachmentId: string
  key: string
  iv: string
  filename: string
  mimeType: string
  sizeBytes: number
}

export const ATTACHMENT_AAD = utf8Encode("threa-attachment-v1")
export const ATTACHMENT_KEY_GENERATION = 0

export interface EncryptedAttachment {
  ciphertext: Uint8Array<ArrayBuffer>
  key: string
  iv: string
}

export async function encryptAttachmentBytes(plaintext: Uint8Array): Promise<EncryptedAttachment> {
  const key = generateStreamKey()
  const { envelope, ciphertext } = await sealMessage({
    key,
    keyGeneration: ATTACHMENT_KEY_GENERATION,
    payload: plaintext,
    aad: ATTACHMENT_AAD,
  })
  return { ciphertext, key: bytesToBase64(key), iv: envelope.iv }
}

export async function decryptAttachmentBytes(input: {
  ciphertext: Uint8Array
  key: string
  iv: string
}): Promise<Uint8Array<ArrayBuffer>> {
  return openMessage({
    key: base64ToBytes(input.key),
    envelope: {
      v: STREAM_ENVELOPE_VERSION,
      keyGeneration: ATTACHMENT_KEY_GENERATION,
      iv: input.iv,
      aad: bytesToBase64(ATTACHMENT_AAD),
    },
    ciphertext: input.ciphertext,
  })
}
