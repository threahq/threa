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

export function readApiError(error: unknown): string | null {
  if (!error) return null
  if (ApiError.isApiError(error)) return error.message
  return "Something went wrong"
}

export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? ""

interface ErrorBody {
  error?: string
  code?: string
  details?: Record<string, unknown>
}

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  })

  if (response.status === 204) {
    return undefined as T
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new ApiError(response.status, "PARSE_ERROR", "Failed to parse server response")
  }

  if (!response.ok) {
    const err = body as ErrorBody
    throw new ApiError(
      response.status,
      err.code ?? "UNKNOWN_ERROR",
      err.error ?? `Request failed with status ${response.status}`,
      err.details
    )
  }

  return body as T
}

export const api = {
  get<T>(path: string, options?: RequestInit): Promise<T> {
    return apiFetch<T>(path, { ...options, method: "GET" })
  },

  post<T>(path: string, body?: unknown, options?: RequestInit): Promise<T> {
    return apiFetch<T>(path, {
      ...options,
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
    })
  },

  put<T>(path: string, body?: unknown, options?: RequestInit): Promise<T> {
    return apiFetch<T>(path, {
      ...options,
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
    })
  },

  delete<T>(path: string, options?: RequestInit): Promise<T> {
    return apiFetch<T>(path, { ...options, method: "DELETE" })
  },
}
