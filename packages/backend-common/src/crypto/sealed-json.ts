import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto"

const SEAL_VERSION = 2
const GCM_ALGORITHM = "aes-256-gcm"
const IV_LENGTH_BYTES = 12

export interface SealedJson extends Record<string, unknown> {
  v: number
  iv: string
  tag: string
  ciphertext: string
}

/**
 * `keyLabel` separates the keys derived from one secret; `aad` binds a ciphertext to its owner, so a payload copied to
 * another row does not open.
 */
export interface SealContext {
  secret: string
  keyLabel: string
  aad: string[]
}

function deriveKey(context: SealContext): Buffer {
  return createHmac("sha256", context.secret).update(`${context.keyLabel}:v${SEAL_VERSION}`).digest()
}

function additionalData(context: SealContext): Buffer {
  return Buffer.from(JSON.stringify(context.aad), "utf8")
}

export function sealJson(context: SealContext, value: unknown): SealedJson {
  const iv = randomBytes(IV_LENGTH_BYTES)
  const cipher = createCipheriv(GCM_ALGORITHM, deriveKey(context), iv)
  cipher.setAAD(additionalData(context))
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value), "utf8")), cipher.final()])
  return {
    v: SEAL_VERSION,
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  }
}

export function openJson<T>(context: SealContext, payload: Record<string, unknown>): T {
  const { v, iv, tag, ciphertext } = payload
  if (v !== SEAL_VERSION || typeof iv !== "string" || typeof tag !== "string" || typeof ciphertext !== "string") {
    throw new Error("Invalid sealed JSON payload")
  }
  const decipher = createDecipheriv(GCM_ALGORITHM, deriveKey(context), Buffer.from(iv, "base64url"))
  decipher.setAAD(additionalData(context))
  decipher.setAuthTag(Buffer.from(tag, "base64url"))
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()])
  return JSON.parse(plaintext.toString("utf8")) as T
}
