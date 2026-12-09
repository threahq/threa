import {
  beginConnectivityObservation,
  categorizeRoute,
  flushConnectivityDiagnostics,
  SLOW_REQUEST_MS,
} from "@/lib/connectivity-diagnostics/facade"

import { accountAssertionHeaders } from "@/api/account-assertion"

export interface XhrUploadParams {
  url: string
  blob: Blob
  filename: string
  fields?: Record<string, string>
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export interface XhrPutParams {
  url: string
  blob: Blob
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export interface XhrJsonParams {
  url: string
  body: unknown
  signal?: AbortSignal
}

export interface XhrUploadResponse {
  status: number
  body: unknown
}

export class XhrNetworkError extends Error {
  constructor() {
    super("Network error during upload")
    this.name = "XhrNetworkError"
  }
}

interface XhrRequest {
  method: "POST" | "PUT"
  url: string
  body: XMLHttpRequestBodyInit
  credentials: boolean
  headers: Record<string, string>
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

function sendXhr({
  method,
  url,
  body,
  credentials,
  headers,
  signal,
  onProgress,
}: XhrRequest): Promise<XhrUploadResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }

    const observation = beginConnectivityObservation({ method, route: categorizeRoute(url), transport: "xhr" })
    const startedAt = performance.now()
    const isSlow = () => performance.now() - startedAt >= SLOW_REQUEST_MS
    const stopStallTimer = observation.stall()
    let uploadComplete = false

    const xhr = new XMLHttpRequest()
    xhr.open(method, url)
    xhr.withCredentials = credentials
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)

    const onAbort = () => xhr.abort()
    signal?.addEventListener("abort", onAbort, { once: true })
    const cleanup = () => {
      stopStallTimer()
      signal?.removeEventListener("abort", onAbort)
    }
    const markUploadComplete = () => {
      if (uploadComplete) return
      uploadComplete = true
      observation.record("http_upload_complete")
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(event.loaded / event.total)
        if (event.loaded >= event.total) markUploadComplete()
      }
    }
    xhr.upload.onload = markUploadComplete
    let responseFields: { status: number; correlationId?: string } = { status: 0 }
    let headersRecorded = false
    xhr.onreadystatechange = () => {
      if (xhr.readyState !== XMLHttpRequest.HEADERS_RECEIVED || headersRecorded) return
      headersRecorded = true
      const correlationId = /^x-railway-request-id:\s*(.+)$/im.exec(xhr.getAllResponseHeaders())?.[1].trim()
      responseFields = { status: xhr.status, correlationId }
      if (isSlow()) observation.record("http_headers", responseFields)
    }
    xhr.onload = () => {
      cleanup()
      let body: unknown = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {}
      if (isSlow()) observation.record("http_body_complete", responseFields)
      if (xhr.status < 200 || xhr.status >= 300) {
        observation.record("http_failure", { ...responseFields, reason: "server" })
        void flushConnectivityDiagnostics()
      }
      resolve({ status: xhr.status, body })
    }
    xhr.onerror = () => {
      cleanup()
      observation.record("http_failure", { reason: "network" })
      void flushConnectivityDiagnostics()
      reject(new XhrNetworkError())
    }
    xhr.onabort = () => {
      cleanup()
      observation.record("http_abort", { reason: "abort" })
      reject(new DOMException("Aborted", "AbortError"))
    }

    xhr.send(body)
  })
}

export function xhrUpload({
  url,
  blob,
  filename,
  fields,
  signal,
  onProgress,
}: XhrUploadParams): Promise<XhrUploadResponse> {
  const formData = new FormData()
  for (const [name, value] of Object.entries(fields ?? {})) formData.append(name, value)
  formData.append("file", blob, filename)
  return sendXhr({
    method: "POST",
    url,
    body: formData,
    credentials: true,
    headers: accountAssertionHeaders(),
    signal,
    onProgress,
  })
}

export function xhrPut({ url, blob, signal, onProgress }: XhrPutParams): Promise<XhrUploadResponse> {
  return sendXhr({ method: "PUT", url, body: blob, credentials: false, headers: {}, signal, onProgress })
}

export function xhrPostJson({ url, body, signal }: XhrJsonParams): Promise<XhrUploadResponse> {
  return sendXhr({
    method: "POST",
    url,
    body: JSON.stringify(body),
    credentials: true,
    headers: { "Content-Type": "application/json", ...accountAssertionHeaders() },
    signal,
  })
}
