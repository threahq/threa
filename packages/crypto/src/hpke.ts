import { Aes256Gcm, CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core"

let suite: CipherSuite | null = null

export function getSuite(): CipherSuite {
  if (!suite) {
    suite = new CipherSuite({
      kem: new DhkemX25519HkdfSha256(),
      kdf: new HkdfSha256(),
      aead: new Aes256Gcm(),
    })
  }
  return suite
}

export async function generateKeyPair(): Promise<CryptoKeyPair> {
  return getSuite().kem.generateKeyPair()
}

export async function importRecipientPublicKey(raw: Uint8Array | ArrayBuffer): Promise<CryptoKey> {
  const buf = raw instanceof Uint8Array ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : raw
  return getSuite().kem.deserializePublicKey(buf)
}

const PKCS8_ALG_ID_X25519 = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
])

export async function importRecipientPrivateKey(
  raw: Uint8Array | ArrayBuffer,
  opts?: { extractable?: boolean }
): Promise<CryptoKey> {
  const buf = raw instanceof Uint8Array ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : raw
  if (opts?.extractable === false) {
    const rawPriv = new Uint8Array(buf)
    const pkcs8 = new Uint8Array(PKCS8_ALG_ID_X25519.length + rawPriv.length)
    pkcs8.set(PKCS8_ALG_ID_X25519, 0)
    pkcs8.set(rawPriv, PKCS8_ALG_ID_X25519.length)
    return crypto.subtle.importKey("pkcs8", pkcs8, { name: "X25519" }, false, ["deriveBits"])
  }
  return getSuite().kem.deserializePrivateKey(buf)
}

export async function exportPublicKey(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await getSuite().kem.serializePublicKey(key))
}

export async function exportPrivateKey(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await getSuite().kem.serializePrivateKey(key))
}

export interface SealResult {
  enc: Uint8Array<ArrayBuffer>
  ct: Uint8Array<ArrayBuffer>
}

export async function seal(params: {
  recipientPublicKey: CryptoKey
  plaintext: Uint8Array
  aad?: Uint8Array
}): Promise<SealResult> {
  const response = await getSuite().seal(
    { recipientPublicKey: params.recipientPublicKey },
    params.plaintext,
    params.aad
  )
  return {
    enc: new Uint8Array(response.enc),
    ct: new Uint8Array(response.ct),
  }
}

export async function open(params: {
  recipientPrivateKey: CryptoKey
  enc: Uint8Array
  ct: Uint8Array
  aad?: Uint8Array
}): Promise<Uint8Array<ArrayBuffer>> {
  const buf = await getSuite().open(
    { recipientKey: params.recipientPrivateKey, enc: params.enc },
    params.ct,
    params.aad
  )
  return new Uint8Array(buf)
}
