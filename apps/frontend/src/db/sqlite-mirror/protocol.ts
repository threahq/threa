import type { OpfsTimings } from "./opfs-timings"
import type { EncodedRange } from "./key-codec"
import type { CommitLedger, MirrorEntry, MirrorQuery, MirrorRow, MirrorStoreSchema, MirrorWrite } from "./mirror-store"

export type MirrorReadRequest = (
  | { type: "get"; store: string; key: Uint8Array }
  | { type: "getMany"; store: string; keys: Uint8Array[] }
  | { type: "query"; store: string; query: MirrorQuery }
  | { type: "count"; store: string; index: string | null; range: EncodedRange }
) & { tx?: number }

export interface MirrorReadResults {
  get: string | undefined
  getMany: Array<string | undefined>
  query: MirrorRow[]
  count: number
}

export type MirrorRequest =
  | { type: "open"; idbName: string; schema: MirrorStoreSchema[] }
  | { type: "backfillBegin"; stores: readonly string[] }
  | { type: "backfillChunk"; store: string; entries: MirrorEntry[] }
  | { type: "checkpoint" }
  | { type: "begin"; tx: number; readonly: boolean; stores: readonly string[] }
  | { type: "write"; tx: number; write: MirrorWrite }
  | { type: "commit"; tx: number; ledger: CommitLedger }
  | { type: "committed"; ledger: CommitLedger }
  | { type: "rollback"; tx: number }
  | MirrorReadRequest

export interface OpenTimings extends OpfsTimings {
  wasmMs: number
  installMs: number
  installAttempts: number
  connectMs: number
  schemaMs: number
}

export type MirrorReply =
  | {
      ok: true
      ms: number
      timings?: OpenTimings
      result?: MirrorReadResults[keyof MirrorReadResults]
      failures?: number[]
      committed?: boolean | null
    }
  | { ok: false; error: string; message: string }

export interface MirrorTransport {
  request(request: MirrorRequest): Promise<MirrorReply>
  heardAt(): number
  close(): void
}

export interface WorkerEnvelope {
  id: number
  request: MirrorRequest
}

export type WorkerResponse = { id: number; progress: true } | { id: number; reply: MirrorReply }

export function txOf(request: MirrorRequest): number | undefined {
  return "tx" in request ? request.tx : undefined
}
