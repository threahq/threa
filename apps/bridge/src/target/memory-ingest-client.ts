import { ingestBatchSchema, type IngestBatchResponse, type IngestOp, type IngestOpResult } from "@threahq/types"
import { IngestRefusedError, type IngestTarget } from "./target"

const REQUEST_TIMEOUT_MS = 30_000

/** Statuses a later attempt of the same request can pass; every other 4xx is final. */
function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429
}

/**
 * The memory service's ingest API (`POST /api/ingest/v1/batch`, docs/memory/runbook.md) behind an integration key.
 * A batch is checked against the shared contract before it leaves, so a body memory would refuse is never sent.
 */
export class MemoryIngestClient implements IngestTarget {
  private readonly url: string
  private readonly integrationKey: string

  constructor(options: { baseUrl: string; integrationKey: string }) {
    this.url = `${options.baseUrl.replace(/\/$/, "")}/api/ingest/v1/batch`
    this.integrationKey = options.integrationKey
  }

  async deliver(ops: IngestOp[]): Promise<IngestOpResult[]> {
    const batch = ingestBatchSchema.safeParse({ ops })
    if (!batch.success) {
      const details = batch.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
      throw new IngestRefusedError(null, "INVALID_BATCH", details)
    }

    const response = await fetch(this.url, {
      method: "POST",
      headers: { authorization: `Bearer ${this.integrationKey}`, "content-type": "application/json" },
      body: JSON.stringify(batch.data),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as IngestBatchResponse | null
      if (!Array.isArray(body?.results)) throw new Error(`Memory ingest answered ${response.status} without results`)
      return body.results
    }
    if (isTransientStatus(response.status)) throw new Error(`Memory ingest answered HTTP ${response.status}`)
    const error = (await response.json().catch(() => null)) as { code?: unknown; details?: unknown } | null
    const code = typeof error?.code === "string" ? error.code : `HTTP_${response.status}`
    throw new IngestRefusedError(response.status, code, error?.details ?? null)
  }
}
