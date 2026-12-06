import type { IngestOp, IngestOpResult } from "@threahq/types"

/**
 * Where normalized Slack data goes. `deliver` applies one batch (at most `INGEST_MAX_OPS` ops) and answers one result
 * per op, `index` pointing into `ops`. A failure that can heal (the target down, overloaded or unreachable) throws
 * anything but `IngestRefusedError`, and the caller retries later.
 */
export interface IngestTarget {
  deliver(ops: IngestOp[]): Promise<IngestOpResult[]>
}

/** The target refused the batch in a way the same request can never pass: a malformed body, a bad key. */
export class IngestRefusedError extends Error {
  constructor(
    readonly status: number | null,
    readonly code: string,
    readonly details: unknown
  ) {
    super(`Ingest refused the batch: ${code}`)
    this.name = "IngestRefusedError"
  }
}
