import { open } from "node:fs/promises"

/** Files larger than this cannot use the single-request upload; send them through `uploadFileInParts`. */
export const SINGLE_REQUEST_UPLOAD_MAX_BYTES = 100 * 1024 * 1024

const REQUEST_TIMEOUT_MS = 30_000
// The server assembles every part and scans the file before answering, which takes minutes for gigabytes.
const COMPLETE_TIMEOUT_MS = 5 * 60_000
// A part's deadline grows with its size. The floor is ~1 Mbit/s across the parts in flight; at that
// rate a whole sign batch still lands inside the signed URLs' one-hour life.
const PART_MIN_BYTES_PER_MS = 32
const SIGN_BATCH = 16
const PARTS_IN_FLIGHT = 4
const PART_TRIES = 3
const PART_RETRY_DELAYS_MS = [1_000, 2_000] as const
// Together these outlast the upload routes' 60-second rate-limit window.
const JSON_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 40_000] as const
const MAX_SERVER_WAIT_MS = 60_000

export interface LargeUploadTarget {
  /** `<base>/api/v1/workspaces/<workspaceId>` */
  workspaceUrl: string
  apiKey: string
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

export interface LargeUploadFile {
  path: string
  filename: string
  mimeType: string
  sizeBytes: number
}

export interface LargeUploadedAttachment {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
  processingStatus: string
  createdAt: string
}

export class LargeUploadError extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: Record<string, unknown>

  constructor(args: { status: number; code?: string; message: string; details?: Record<string, unknown> }) {
    super(args.message)
    this.name = "LargeUploadError"
    this.status = args.status
    this.code = args.code
    this.details = args.details
  }
}

interface SignedPart {
  partNumber: number
  url: string
  sizeBytes: number
}

interface SignResponse {
  parts: SignedPart[]
  uploaded: { partNumber: number; sizeBytes: number }[]
}

export function formatSizeLimit(bytes: number): string {
  const mib = 1024 * 1024
  const value = bytes < 1024 * mib ? `${(bytes / mib).toFixed(1)} MB` : `${(bytes / (1024 * mib)).toFixed(1)} GB`
  return value.replace(".0 ", " ")
}

async function errorFrom(response: Response): Promise<LargeUploadError> {
  let body: { error?: unknown; code?: unknown; details?: unknown } = {}
  try {
    body = JSON.parse((await response.text()).slice(0, 4_000))
  } catch {
    // Not a JSON error envelope: the status line is all there is.
  }
  const details =
    body.details && typeof body.details === "object" && !Array.isArray(body.details)
      ? (body.details as Record<string, unknown>)
      : undefined
  const maxSizeBytes = details?.maxSizeBytes
  const message =
    typeof maxSizeBytes === "number"
      ? `Over the ${formatSizeLimit(maxSizeBytes)} limit`
      : typeof body.error === "string"
        ? body.error
        : `Threa API ${response.status} ${response.statusText}`
  return new LargeUploadError({
    status: response.status,
    code: typeof body.code === "string" ? body.code : undefined,
    message,
    details,
  })
}

function serverWaitMs(response: Response): number | undefined {
  const seconds = Number(response.headers.get("retry-after") ?? response.headers.get("ratelimit-reset") ?? NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1000, MAX_SERVER_WAIT_MS) : undefined
}

/** Presigned URLs are bearer credentials, and runtimes put request URLs into fetch errors. */
function networkError(step: string, error: unknown): LargeUploadError {
  const text = error instanceof Error ? error.message : ""
  const safe = text && !/[a-z][a-z0-9+.-]*:\/\//i.test(text) ? `: ${text}` : ""
  return new LargeUploadError({ status: 0, code: "NETWORK", message: `Network error while ${step}${safe}` })
}

async function withTimeout<T>(
  timeoutMs: number,
  step: string,
  run: (signal: AbortSignal) => Promise<T>,
  cancel?: AbortSignal
): Promise<T> {
  // One controller for both reasons to stop: `AbortSignal.any` needs Node 20.3, the package supports 20.0.
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const stop = () => controller.abort()
  if (cancel?.aborted) stop()
  cancel?.addEventListener("abort", stop, { once: true })
  try {
    return await run(controller.signal)
  } catch (error) {
    if (error instanceof LargeUploadError) throw error
    if (timedOut) {
      throw new LargeUploadError({ status: 0, code: "TIMEOUT", message: `Timed out ${step} after ${timeoutMs}ms` })
    }
    throw networkError(step, error)
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener("abort", stop)
  }
}

export async function uploadFileInParts(
  target: LargeUploadTarget,
  file: LargeUploadFile
): Promise<LargeUploadedAttachment> {
  const fetchImpl = target.fetch ?? fetch
  const sleep = target.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const workspaceUrl = target.workspaceUrl.replace(/\/$/, "")
  const fileChanged = (detail: string) =>
    new LargeUploadError({
      status: 0,
      code: "FILE_CHANGED",
      message: `${file.filename} changed while uploading: ${detail}`,
    })
  const handle = await open(file.path, "r")
  try {
    const { size } = await handle.stat()
    if (size !== file.sizeBytes) throw fileChanged(`it is ${size} bytes, not ${file.sizeBytes}`)

    type JsonResult<T> = { ok: true; data: T } | { ok: false; error: LargeUploadError }
    // `idempotent` calls are safe to repeat after a lost response; a repeated start could reserve twice.
    const postJson = async <T>(
      path: string,
      opts: { step: string; idempotent: boolean; timeoutMs?: number; body?: unknown }
    ): Promise<JsonResult<T>> => {
      for (let attempt = 0; ; attempt++) {
        const canRetry = attempt < JSON_RETRY_DELAYS_MS.length
        let waitMs: number | undefined
        let result: JsonResult<T>
        try {
          result = await withTimeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS, opts.step, async (signal) => {
            const response = await fetchImpl(`${workspaceUrl}${path}`, {
              method: "POST",
              signal,
              headers: {
                Authorization: `Bearer ${target.apiKey}`,
                ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
              },
              ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
            })
            if (response.ok) return { ok: true, data: ((await response.json()) as { data: T }).data }
            if (response.status === 429) waitMs = serverWaitMs(response)
            return { ok: false, error: await errorFrom(response) }
          })
        } catch (error) {
          if (!(error instanceof LargeUploadError)) throw error
          result = { ok: false, error }
        }
        if (result.ok || !canRetry) return result
        const { status } = result.error
        const retryable = status === 429 || (opts.idempotent && (status === 0 || status >= 500))
        if (!retryable) return result
        await sleep(waitMs ?? JSON_RETRY_DELAYS_MS[attempt]!)
      }
    }
    const mustPostJson = async <T>(path: string, opts: Parameters<typeof postJson>[1]): Promise<T> => {
      const result = await postJson<T>(path, opts)
      if (!result.ok) throw result.error
      return result.data
    }

    const started = await mustPostJson<{
      attachment: LargeUploadedAttachment
      partSizeBytes: number
      partCount: number
    }>("/attachments/uploads", {
      step: "starting the upload",
      idempotent: false,
      body: { filename: file.filename, mimeType: file.mimeType, sizeBytes: file.sizeBytes },
    })
    const { attachment, partSizeBytes, partCount } = started
    const uploadPath = `/attachments/${attachment.id}`
    const sign = (partNumbers: number[]) =>
      mustPostJson<SignResponse>(`${uploadPath}/parts`, {
        step: "signing parts",
        idempotent: true,
        body: { partNumbers },
      })
    const complete = () =>
      postJson<LargeUploadedAttachment>(`${uploadPath}/complete`, {
        step: "completing the upload",
        idempotent: true,
        timeoutMs: COMPLETE_TIMEOUT_MS,
      })

    const readPart = async (part: SignedPart, buffer: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
      const { bytesRead } = await handle.read(buffer, 0, part.sizeBytes, (part.partNumber - 1) * partSizeBytes)
      if (bytesRead !== part.sizeBytes) throw fileChanged(`part ${part.partNumber} is shorter than expected`)
      return buffer.subarray(0, part.sizeBytes)
    }

    const putPart = async (first: SignedPart, cancel: AbortSignal, buffer: Uint8Array<ArrayBuffer>): Promise<void> => {
      let part = first
      for (let attempt = 1; ; attempt++) {
        const step = `uploading part ${part.partNumber}`
        let failure: LargeUploadError | null
        try {
          const body = await readPart(part, buffer)
          failure = await withTimeout(
            REQUEST_TIMEOUT_MS + Math.ceil(part.sizeBytes / PART_MIN_BYTES_PER_MS),
            step,
            async (signal) => {
              const response = await fetchImpl(part.url, { method: "PUT", body, signal })
              if (response.ok) return null
              await response.body?.cancel()
              return new LargeUploadError({
                status: response.status,
                code: "STORAGE",
                message: `Storage refused part ${part.partNumber} (${response.status})`,
              })
            },
            cancel
          )
        } catch (error) {
          if (!(error instanceof LargeUploadError) || error.code === "FILE_CHANGED") throw error
          failure = error
        }
        if (!failure) return
        if (cancel.aborted) throw failure
        const { status } = failure
        if (status >= 400 && status !== 403 && status !== 429 && status < 500) throw failure
        if (attempt >= PART_TRIES) throw failure
        await sleep(PART_RETRY_DELAYS_MS[attempt - 1]!)
        if (cancel.aborted) throw failure
        const resigned = await sign([part.partNumber])
        if (resigned.uploaded.some((held) => held.partNumber === part.partNumber)) return
        part = resigned.parts[0]!
      }
    }

    // One part buffer per worker, reused for the whole upload.
    const buffers: Uint8Array<ArrayBuffer>[] = []
    const uploadParts = async (partNumbers: number[]): Promise<void> => {
      for (let i = 0; i < partNumbers.length; i += SIGN_BATCH) {
        const signed = await sign(partNumbers.slice(i, i + SIGN_BATCH))
        const held = new Set(signed.uploaded.map((part) => part.partNumber))
        const queue = signed.parts.filter((part) => !held.has(part.partNumber))
        const cancel = new AbortController()
        let failure: unknown
        const worker = async () => {
          const buffer = buffers.pop() ?? new Uint8Array(new ArrayBuffer(partSizeBytes))
          try {
            for (let part = queue.shift(); part && !cancel.signal.aborted; part = queue.shift()) {
              await putPart(part, cancel.signal, buffer)
            }
          } catch (error) {
            if (!cancel.signal.aborted) {
              failure = error
              cancel.abort()
            }
          } finally {
            buffers.push(buffer)
          }
        }
        await Promise.all(Array.from({ length: Math.min(PARTS_IN_FLIGHT, queue.length) }, worker))
        if (cancel.signal.aborted) throw failure
      }
    }

    await uploadParts(Array.from({ length: partCount }, (_, i) => i + 1))
    const completed = await complete()
    if (completed.ok) return completed.data
    const missing = completed.error.details?.missingPartNumbers
    if (completed.error.code !== "PARTS_MISSING" || !Array.isArray(missing)) throw completed.error
    await uploadParts(missing as number[])
    const retried = await complete()
    if (!retried.ok) throw retried.error
    return retried.data
  } finally {
    await handle.close()
  }
}
