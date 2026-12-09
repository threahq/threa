import { argon2id } from "hash-wasm"

export interface KdfParams {
  algorithm: "argon2id"
  m: number
  t: number
  p: number
  version: number
}

export const DEFAULT_KDF_PARAMS: KdfParams = {
  algorithm: "argon2id",
  m: 64 * 1024,
  t: 3,
  p: 1,
  version: 19,
}

const KEK_LENGTH_BYTES = 32

export async function deriveKEK(
  passphrase: string,
  salt: Uint8Array,
  params: KdfParams = DEFAULT_KDF_PARAMS
): Promise<CryptoKey> {
  if (params.algorithm !== "argon2id") {
    throw new Error(`Unsupported KDF algorithm: ${params.algorithm}`)
  }

  const raw = (await argon2id({
    password: passphrase,
    salt,
    iterations: params.t,
    parallelism: params.p,
    memorySize: params.m,
    hashLength: KEK_LENGTH_BYTES,
    outputType: "binary",
  })) as Uint8Array
  const rawBuf = new Uint8Array(raw)

  return crypto.subtle.importKey("raw", rawBuf, { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
}

export function generateSalt(): Uint8Array {
  const salt = new Uint8Array(16)
  crypto.getRandomValues(salt)
  return salt
}
