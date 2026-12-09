import {
  ingestBatchSchema,
  type IngestBatchResponse,
  type IngestOffContainersResponse,
  type IngestOp,
  type IngestOpResult,
} from "@threahq/types"
import { IngestRefusedError, type IngestTarget, type VouchOutcome, type VouchRequest } from "./target"
import { responseJsonOrNull } from "@threahq/backend-common"

const REQUEST_TIMEOUT_MS = 30_000

/**
 * Statuses a later attempt of the same request can pass; every other 4xx is final. A refused key (401, 403) is fixed by
 * rotating it, so events wait in the queue for that instead of dying on their first attempt.
 */
function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 401 || status === 403 || status === 408 || status === 429
}

async function errorCode(response: Response): Promise<{ code: string; details: unknown }> {
  const error = (await responseJsonOrNull(response)) as { code?: unknown; details?: unknown } | null
  return {
    code: typeof error?.code === "string" ? error.code : `HTTP_${response.status}`,
    details: error?.details ?? null,
  }
}

/**
 * The memory service's ingest API (`POST /api/ingest/v1/batch`, `/vouch`, `GET /api/ingest/v1/containers/off`,
 * docs/memory/runbook.md) behind an integration key. A batch is checked against the shared contract before it leaves,
 * so a body memory would refuse is never sent.
 */
export class MemoryIngestClient implements IngestTarget {
  private readonly baseUrl: string
  private readonly integrationKey: string

  constructor(options: { baseUrl: string; integrationKey: string }) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "")
    this.integrationKey = options.integrationKey
  }

  async deliver(ops: IngestOp[]): Promise<IngestOpResult[]> {
    const batch = ingestBatchSchema.safeParse({ ops })
    if (!batch.success) {
      const details = batch.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
      throw new IngestRefusedError(null, "INVALID_BATCH", details)
    }

    const response = await this.post("/api/ingest/v1/batch", batch.data)
    if (response.ok) {
      const body = (await responseJsonOrNull(response)) as IngestBatchResponse | null
      if (!Array.isArray(body?.results)) throw new Error(`Memory ingest answered ${response.status} without results`)
      return body.results
    }
    if (isTransientStatus(response.status)) throw new Error(`Memory ingest answered HTTP ${response.status}`)
    const { code, details } = await errorCode(response)
    throw new IngestRefusedError(response.status, code, details)
  }

  async vouch(request: VouchRequest): Promise<VouchOutcome> {
    const response = await this.post("/api/ingest/v1/vouch", request)
    if (response.ok) {
      const body = (await responseJsonOrNull(response)) as { finishUrl?: unknown } | null
      if (typeof body?.finishUrl !== "string")
        throw new Error(`Memory vouch answered ${response.status} without finishUrl`)
      return { kind: "vouched", finishUrl: body.finishUrl }
    }
    const { code } = await errorCode(response)
    if (response.status === 403 && code === "USER_NOT_ELIGIBLE") return { kind: "not_eligible" }
    if (response.status === 404 && code === "NOT_FOUND") return { kind: "link_not_found" }
    throw new Error(`Memory vouch answered HTTP ${response.status} ${code}`)
  }

  async listOffContainers(): Promise<string[]> {
    const response = await fetch(`${this.baseUrl}/api/ingest/v1/containers/off`, {
      headers: { authorization: `Bearer ${this.integrationKey}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Memory off list answered HTTP ${response.status}`)
    const body = (await responseJsonOrNull(response)) as Partial<IngestOffContainersResponse> | null
    if (!Array.isArray(body?.externalIds)) throw new Error(`Memory off list answered ${response.status} without ids`)
    return body.externalIds
  }

  private post(path: string, body: unknown): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.integrationKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  }
}
