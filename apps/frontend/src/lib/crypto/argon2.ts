import { argon2id } from "hash-wasm"

export interface Argon2idInput {
  password: string
  salt: Uint8Array
  iterations: number
  parallelism: number
  memorySize: number
  hashLength: number
}

export type Argon2idReply = { hash: Uint8Array<ArrayBuffer> } | { error: string }

export async function argon2idHash(input: Argon2idInput): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array((await argon2id({ ...input, outputType: "binary" })) as Uint8Array)
}

export function argon2idOffMainThread(input: Argon2idInput): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof Worker === "undefined") return argon2idHash(input)
  const worker = new Worker(new URL("./argon2-worker.ts", import.meta.url), { type: "module" })
  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Argon2idReply>) => {
      if ("hash" in data) resolve(data.hash)
      else reject(new Error(data.error))
    }
    worker.onerror = (event) => reject(new Error(event.message || "Argon2id worker failed"))
    worker.postMessage(input)
  }).finally(() => worker.terminate())
}
