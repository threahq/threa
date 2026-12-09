import {
  LargeUploadError,
  uploadFileInParts,
  type LargeUploadFile,
  type LargeUploadedAttachment,
} from "../../../extensions/bot-runtime-client/src/large-upload"

const FETCH_TIMEOUT_MS = 30_000
// An upload's deadline grows with its size: the server stores and scans the file
// before answering, so a flat deadline fails large files it has already kept.
const UPLOAD_MIN_BYTES_PER_MS = 256
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const

/** The service a client calls: its name in the errors the client writes itself, and whether its keys carry scopes. */
export interface ApiProduct {
  label: string
  scopedKeys: boolean
}

export const THREA_API: ApiProduct = { label: "Threa API", scopedKeys: true }
export const MEMORY_API: ApiProduct = { label: "Memory API", scopedKeys: false }

function deriveHint(status: number, code: string | undefined, scopedKeys: boolean): string | undefined {
  // Object storage, not the Threa API, answered: neither hint applies.
  if (code === "STORAGE") return undefined
  if (status === 404 && scopedKeys) {
    return "A 404 can mean the resource does not exist OR that this API key lacks the scope required to see it."
  }
  if (status === 429) {
    return "Rate limited after retrying with backoff; retry later."
  }
  return undefined
}

export class ThreaApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly hint?: string
  readonly details?: Record<string, unknown>

  constructor(args: {
    status: number
    code?: string
    message: string
    details?: Record<string, unknown>
    scopedKeys?: boolean
  }) {
    super(args.message)
    this.name = "ThreaApiError"
    this.status = args.status
    this.code = args.code
    this.details = args.details
    this.hint = deriveHint(args.status, args.code, args.scopedKeys ?? THREA_API.scopedKeys)
  }
}

export interface ThreaApiClientOptions {
  baseUrl: string
  workspaceId: string
  apiKey: string
  /** Defaults to the Threa API. */
  product?: ApiProduct
  /** Injectable for tests so 429 backoff does not actually wait. Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>
  /** Injectable for tests. Defaults to 30s. */
  timeoutMs?: number
}

type Method = "GET" | "POST" | "PATCH" | "DELETE"
type Payload = { json: unknown } | { form: FormData }

export class ThreaApiClient {
  private readonly baseUrl: string
  private readonly workspaceId: string
  private readonly apiKey: string
  private readonly product: ApiProduct
  private readonly sleep: (ms: number) => Promise<void>
  private readonly timeoutMs: number

  constructor(opts: ThreaApiClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, "")
    this.workspaceId = opts.workspaceId
    this.apiKey = opts.apiKey
    this.product = opts.product ?? THREA_API
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.timeoutMs = opts.timeoutMs ?? FETCH_TIMEOUT_MS
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path)
  }

  post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>("POST", path, body === undefined ? undefined : { json: body }, headers)
  }

  postForm<T>(path: string, form: FormData, bodyBytes: number): Promise<T> {
    return this.request<T>("POST", path, { form }, undefined, {
      timeoutMs: this.timeoutMs + Math.ceil(bodyBytes / UPLOAD_MIN_BYTES_PER_MS),
    })
  }

  async uploadFileInParts(file: LargeUploadFile): Promise<LargeUploadedAttachment> {
    try {
      return await uploadFileInParts(
        { workspaceUrl: this.workspacePath(""), apiKey: this.apiKey, sleep: this.sleep },
        file
      )
    } catch (error) {
      if (!(error instanceof LargeUploadError)) throw error
      throw new ThreaApiError({
        status: error.status,
        code: error.code,
        message: error.message,
        details: error.details,
        scopedKeys: this.product.scopedKeys,
      })
    }
  }

  patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("PATCH", path, body === undefined ? undefined : { json: body })
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>("DELETE", path)
  }

  /** The timeout covers the response headers only: the caller streams the body, which may be large. */
  getRaw(path: string): Promise<Response> {
    return this.request<Response>("GET", path, undefined, undefined, { raw: true })
  }

  private workspacePath(path: string): string {
    return `${this.baseUrl}/api/v1/workspaces/${this.workspaceId}${path}`
  }

  private async request<T>(
    method: Method,
    path: string,
    payload?: Payload,
    extraHeaders?: Record<string, string>,
    { raw = false, timeoutMs = this.timeoutMs }: { raw?: boolean; timeoutMs?: number } = {}
  ): Promise<T> {
    const url = this.workspacePath(path)
    // 429 is safe to retry for any method: the request never executed server-side.
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController()
      // The timer must stay armed across the body read: fetch resolves at headers,
      // and response.json()/text() stream the body — clearing earlier would leave a
      // stalled body with no timeout at all.
      const timeout = setTimeout(() => controller.abort(), timeoutMs)
      let retryAfter429 = false
      try {
        const response = await fetch(url, {
          method,
          signal: controller.signal,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            ...(payload && "json" in payload ? { "Content-Type": "application/json" } : {}),
            ...(extraHeaders ?? {}),
          },
          ...(payload ? { body: "json" in payload ? JSON.stringify(payload.json) : payload.form } : {}),
        })
        if (response.status === 429 && attempt < RETRY_DELAYS_MS.length) {
          retryAfter429 = true
        } else {
          if (!response.ok) {
            throw await this.toError(response)
          }
          if (raw) return response as T
          if (response.status === 204) return undefined as T
          return (await response.json()) as T
        }
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw new ThreaApiError({
            status: 0,
            code: "TIMEOUT",
            message: `${this.product.label} ${method} ${path} timed out after ${timeoutMs}ms`,
            scopedKeys: this.product.scopedKeys,
          })
        }
        throw error
      } finally {
        clearTimeout(timeout)
      }
      if (retryAfter429) await this.sleep(RETRY_DELAYS_MS[attempt]!)
    }
  }

  private async toError(response: Response): Promise<ThreaApiError> {
    let code: string | undefined
    let message: string | undefined
    let details: Record<string, unknown> | undefined
    let issues: string[] = []
    if (response.headers.get("content-type")?.includes("application/json")) {
      try {
        const parsed = JSON.parse((await response.text()).slice(0, 4_000)) as {
          error?: unknown
          code?: unknown
          details?: unknown
        }
        if (typeof parsed.error === "string") message = parsed.error
        if (typeof parsed.code === "string") code = parsed.code
        if (Array.isArray(parsed.details)) {
          issues = parsed.details.flatMap(fieldIssue)
        } else if (parsed.details && typeof parsed.details === "object") {
          details = parsed.details as Record<string, unknown>
        }
      } catch {
        // INV-11-allow: a non-JSON body falls through to the status-line message
      }
    }
    const summary = message ?? `${this.product.label} ${response.status} ${response.statusText}`
    return new ThreaApiError({
      status: response.status,
      code,
      message: issues.length > 0 ? `${summary} (${issues.join("; ")})` : summary,
      details,
      scopedKeys: this.product.scopedKeys,
    })
  }
}

/** One `{ path, message }` validation issue as `path: message`, the shape the services list under `details`. */
function fieldIssue(issue: unknown): string[] {
  if (!issue || typeof issue !== "object") return []
  const { path, message } = issue as { path?: unknown; message?: unknown }
  if (typeof message !== "string") return []
  return [Array.isArray(path) && path.length > 0 ? `${path.join(".")}: ${message}` : message]
}
