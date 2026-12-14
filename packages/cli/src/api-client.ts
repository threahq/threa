import {
  LargeUploadError,
  uploadFileInParts,
  type LargeUploadFile,
  type LargeUploadedAttachment,
} from "../../../extensions/bot-runtime-client/src/large-upload"
import { IDEMPOTENCY_KEY_HEADER } from "./tools/constants"

const FETCH_TIMEOUT_MS = 30_000
const UPLOAD_MIN_BYTES_PER_MS = 256
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const
const MAX_RETRY_AFTER_MS = 60_000

/** The service a client calls: its name in the errors the client writes itself, and whether its keys carry scopes. */
export interface ApiProduct {
  label: string
  scopedKeys: boolean
}

export const THREA_API: ApiProduct = { label: "Threa API", scopedKeys: true }
export const MEMORY_API: ApiProduct = { label: "Memory API", scopedKeys: false }

function deriveHint(
  status: number,
  code: string | undefined,
  scopedKeys: boolean,
  details: Record<string, unknown> | undefined
): string | undefined {
  if (code === "STORAGE") return undefined
  if (code === "INSUFFICIENT_SCOPE") {
    return "This key lacks a scope the operation needs: ask the key's owner to add the scopes in details.requiredScopes to the key in Threa (Settings > API keys)."
  }
  if (code === "APPROVAL_REQUIRED") {
    return "A human must approve this call: ask your human to approve the card Threa posted to them. Poll getApproval with details.approvalId until it is approved, then retry the identical call with the one-time token in the Threa-Approval header."
  }
  if (status === 404 && scopedKeys) {
    return "Keys pinned to an API version before 2026-12-14 also get 404, not 403 INSUFFICIENT_SCOPE, when they lack the scope to see the resource."
  }
  if (status === 429) {
    const seconds = details?.retryAfterSeconds
    return typeof seconds === "number" ? `Rate limited; retry after ${seconds}s.` : "Rate limited; retry later."
  }
  return undefined
}

function retryAfterMs(response: Response): number | undefined {
  const value = response.headers.get("retry-after")
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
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
    this.hint = deriveHint(args.status, args.code, args.scopedKeys ?? THREA_API.scopedKeys, args.details)
  }
}

export interface ThreaApiClientOptions {
  baseUrl: string
  workspaceId: string
  apiKey: string
  /** Defaults to the Threa API. */
  product?: ApiProduct
  /** Waits out 429 backoff. Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>
  /** Defaults to 30s. */
  timeoutMs?: number
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
type Payload = { json: unknown } | { form: FormData }

export class ThreaApiClient {
  private readonly baseUrl: string
  private readonly workspaceId: string
  private readonly apiKey: string
  private readonly product: ApiProduct
  readonly sleep: (ms: number) => Promise<void>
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

  send<T>(method: HttpMethod, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>(method, path, body === undefined ? undefined : { json: body }, headers)
  }

  /** The timeout covers the response headers only: the caller streams the body, which may be large. */
  getRaw(path: string): Promise<Response> {
    return this.request<Response>("GET", path, undefined, undefined, { raw: true })
  }

  private workspacePath(path: string): string {
    return `${this.baseUrl}/api/v1/workspaces/${this.workspaceId}${path}`
  }

  private async request<T>(
    method: HttpMethod,
    path: string,
    payload?: Payload,
    extraHeaders?: Record<string, string>,
    { raw = false, timeoutMs = this.timeoutMs }: { raw?: boolean; timeoutMs?: number } = {}
  ): Promise<T> {
    const url = this.workspacePath(path)
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      ...(payload && "json" in payload ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID() }),
      ...(extraHeaders ?? {}),
    }
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), timeoutMs)
      let retryDelayMs: number | undefined
      try {
        const response = await fetch(url, {
          method,
          signal: controller.signal,
          headers,
          ...(payload ? { body: "json" in payload ? JSON.stringify(payload.json) : payload.form } : {}),
        })
        const waitMs = response.status === 429 ? (retryAfterMs(response) ?? RETRY_DELAYS_MS[attempt]) : undefined
        if (waitMs !== undefined && attempt < RETRY_DELAYS_MS.length && waitMs <= MAX_RETRY_AFTER_MS) {
          retryDelayMs = waitMs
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
      if (retryDelayMs !== undefined) await this.sleep(retryDelayMs)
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
    const retryAfter = response.status === 429 ? retryAfterMs(response) : undefined
    if (retryAfter !== undefined) details = { ...details, retryAfterSeconds: Math.ceil(retryAfter / 1_000) }
    const requiredScopes = code === "INSUFFICIENT_SCOPE" ? details?.requiredScopes : undefined
    if (Array.isArray(requiredScopes)) issues.push(`this operation needs scopes: ${requiredScopes.join(", ")}`)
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

function fieldIssue(issue: unknown): string[] {
  if (!issue || typeof issue !== "object") return []
  const { path, message } = issue as { path?: unknown; message?: unknown }
  if (typeof message !== "string") return []
  return [Array.isArray(path) && path.length > 0 ? `${path.join(".")}: ${message}` : message]
}
