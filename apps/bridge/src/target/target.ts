import type { IngestOp, IngestOpResult } from "@threahq/types"

export interface VouchRequest {
  linkToken: string
  externalUserId: string
  externalTeamId: string
}

export type VouchOutcome =
  | { kind: "vouched"; finishUrl: string }
  | { kind: "not_eligible" }
  | { kind: "link_not_found" }

export interface IngestTarget {
  deliver(ops: IngestOp[]): Promise<IngestOpResult[]>
  vouch(request: VouchRequest): Promise<VouchOutcome>
  listOffContainers(): Promise<string[]>
}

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
