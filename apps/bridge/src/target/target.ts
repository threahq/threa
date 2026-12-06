import type { IngestOp, IngestOpResult } from "@threahq/types"

export interface VouchRequest {
  /** Memory's link token from `/slack/connect?link=`: a bearer secret for one sign-in. */
  linkToken: string
  externalUserId: string
  /** The team id the user's `author.upsert` carries. */
  externalTeamId: string
}

/**
 * `vouched`: send the browser to `finishUrl`. `not_eligible`: memory has no such user, or it is a guest, external or
 * deactivated. `link_not_found`: the link is unknown, already used or expired.
 */
export type VouchOutcome =
  | { kind: "vouched"; finishUrl: string }
  | { kind: "not_eligible" }
  | { kind: "link_not_found" }

/**
 * Where normalized Slack data goes. `deliver` applies one batch (at most `INGEST_MAX_OPS` ops) and answers one result
 * per op, `index` pointing into `ops`. A failure that can heal (the target down, overloaded or unreachable) throws
 * anything but `IngestRefusedError`, and the caller retries later. `vouch` tells the target which user signed in for a
 * `memory connect`; any answer other than the three outcomes throws. `listOffContainers` names the conversations the
 * target must not be sent messages for, and throws when it cannot answer.
 */
export interface IngestTarget {
  deliver(ops: IngestOp[]): Promise<IngestOpResult[]>
  vouch(request: VouchRequest): Promise<VouchOutcome>
  listOffContainers(): Promise<string[]>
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
