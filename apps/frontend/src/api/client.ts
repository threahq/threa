import {
  beginConnectivityObservation,
  categorizeRoute,
  flushConnectivityDiagnostics,
  SLOW_REQUEST_MS,
  type DiagnosticFields,
} from "@/lib/connectivity-diagnostics/facade"
import { AuthErrorCodes } from "@threahq/types"
import { accountAssertionHeaders, reportAccountMismatch } from "./account-assertion"

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "ApiError"
  }

  static isApiError(error: unknown): error is ApiError {
    return error instanceof ApiError
  }
}

export function isPermanentApiError(error: unknown): error is ApiError {
  return (
    ApiError.isApiError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429 &&
    !isAccountMismatchError(error)
  )
}

export function isAccountMismatchError(error: unknown): error is ApiError {
  return ApiError.isApiError(error) && error.status === 409 && error.code === AuthErrorCodes.ACCOUNT_MISMATCH
}

interface ErrorResponse {
  error?: string
  code?: string
  details?: Record<string, unknown>
}

export async function parseApiError(
  response: Response,
  fallback: { code?: string; message?: string } = {}
): Promise<ApiError> {
  const body = (await response.json().catch(() => ({}))) as ErrorResponse
  const code = body.code || fallback.code || "UNKNOWN_ERROR"
  const message = body.error || fallback.message || `Request failed with status ${response.status}`
  const error = new ApiError(response.status, code, message, body.details)
  if (isAccountMismatchError(error)) reportAccountMismatch()
  return error
}

export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? ""

export async function requestMultipart<T>(
  path: string,
  formData: FormData,
  fallback: { code?: string; message?: string } = {}
): Promise<T> {
  const observation = beginConnectivityObservation({ method: "POST", route: categorizeRoute(path), transport: "fetch" })
  const startedAt = performance.now()
  const isSlow = () => performance.now() - startedAt >= SLOW_REQUEST_MS
  const stopStallTimer = observation.stall()
  let responseFields: { status: number; correlationId?: string } | null = null
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      credentials: "include",
      headers: accountAssertionHeaders(),
      body: formData,
    })
    const correlationId = response.headers.get("x-railway-request-id") ?? undefined
    responseFields = { status: response.status, correlationId }
    if (isSlow()) observation.record("http_headers", responseFields)
    if (!response.ok) {
      const error = await parseApiError(response, fallback)
      if (isSlow()) observation.record("http_body_complete", responseFields)
      observation.record("http_failure", { ...responseFields, reason: "server" })
      void flushConnectivityDiagnostics()
      throw error
    }
    const body = (await response.json()) as T
    if (isSlow()) observation.record("http_body_complete", responseFields)
    return body
  } catch (error) {
    if (!ApiError.isApiError(error)) {
      observation.record(
        "http_failure",
        responseFields ? { ...responseFields, reason: "unknown" } : { reason: "network" }
      )
      void flushConnectivityDiagnostics()
    }
    throw error
  } finally {
    stopStallTimer()
  }
}

export function postMultipartFile<T>(
  path: string,
  file: File,
  fieldName: string,
  fallback: { code?: string; message?: string } = {},
  fields: Record<string, string> = {}
): Promise<T> {
  const formData = new FormData()
  formData.append(fieldName, file)
  for (const [name, value] of Object.entries(fields)) formData.append(name, value)
  return requestMultipart<T>(path, formData, fallback)
}

export function postAvatarUpload<T>(path: string, file: File): Promise<T> {
  return postMultipartFile<T>(path, file, "avatar", {
    code: "AVATAR_UPLOAD_ERROR",
    message: "Failed to upload avatar",
  })
}

const DEFAULT_TIMEOUT_MS = 20000

export type ApiRequestInit = RequestInit & { timeoutMs?: number }

type ApiFetchInit = Omit<ApiRequestInit, "method"> & { method: NonNullable<DiagnosticFields["method"]> }

async function apiFetch<T>(path: string, options: ApiFetchInit): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, ...init } = options
  const method = init.method
  const observation = beginConnectivityObservation({ method, route: categorizeRoute(path), transport: "fetch" })
  const startedAt = performance.now()
  const isSlow = () => performance.now() - startedAt >= SLOW_REQUEST_MS
  const stopStallTimer = observation.stall()

  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onCallerAbort = () => controller.abort()
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort()
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true })
  }

  let responseFields: { status: number; correlationId?: string } | null = null
  let responseOk = false
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: "include",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...accountAssertionHeaders(),
        ...init.headers,
      },
    })
    const correlationId = response.headers.get("x-railway-request-id") ?? undefined
    responseFields = { status: response.status, correlationId }
    responseOk = response.ok
    if (isSlow()) observation.record("http_headers", responseFields)
    if (response.status === 204) {
      if (isSlow()) observation.record("http_body_complete", responseFields)
      return undefined as T
    }

    if (!response.ok) {
      const error = await parseApiError(response)
      controller.signal.throwIfAborted()
      if (isSlow()) observation.record("http_body_complete", responseFields)
      throw error
    }

    let body: T
    try {
      body = (await response.json()) as T
    } catch (error) {
      if (controller.signal.aborted) throw error
      throw new ApiError(response.status, "PARSE_ERROR", "Failed to parse server response")
    }
    controller.signal.throwIfAborted()
    if (isSlow()) observation.record("http_body_complete", responseFields)
    return body
  } catch (err) {
    let diagnosticEvent: "http_timeout" | "http_abort" | "http_failure" = "http_failure"
    let diagnosticReason: "timeout" | "abort" | "network" | "unknown" | "server" = responseFields
      ? "unknown"
      : "network"
    if (timedOut) {
      diagnosticEvent = "http_timeout"
      diagnosticReason = "timeout"
    } else if (controller.signal.aborted) {
      diagnosticEvent = "http_abort"
      diagnosticReason = "abort"
    } else if (ApiError.isApiError(err) && !responseOk) {
      diagnosticReason = "server"
    }
    observation.record(diagnosticEvent, { ...responseFields, reason: diagnosticReason })
    void flushConnectivityDiagnostics()
    if (timedOut) {
      throw new Error(`Request timed out after ${timeoutMs}ms`)
    }
    throw err
  } finally {
    clearTimeout(timeout)
    if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort)
    stopStallTimer()
  }
}

export const api = {
  get<T>(path: string, options?: ApiRequestInit): Promise<T> {
    return apiFetch<T>(path, { ...options, method: "GET" })
  },

  post<T>(path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return apiFetch<T>(path, {
      ...options,
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    })
  },

  patch<T>(path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return apiFetch<T>(path, {
      ...options,
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
    })
  },

  put<T>(path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return apiFetch<T>(path, {
      ...options,
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
    })
  },

  delete<T>(path: string, options?: ApiRequestInit): Promise<T> {
    return apiFetch<T>(path, { ...options, method: "DELETE" })
  },
}
