import { api, API_BASE, ApiError, requestMultipart } from "./client"
import type { Attachment, AttachmentCategory, VideoStoryboard } from "@threahq/types"
import { xhrPostJson, type XhrUploadResponse } from "@/lib/uploads/xhr-upload"

export interface AttachmentSearchExtractionExcerpt {
  contentType: string
  summary: string
}

export interface AttachmentExtractionContent {
  contentType: string
  summary: string
  fullText: string | null
}

export interface AttachmentSearchItem extends Attachment {
  extraction: AttachmentSearchExtractionExcerpt | null
  streamSlug: string | null
  streamName: string | null
  streamType: string | null
  uploaderSlug: string | null
  uploaderName: string | null
  referenceCount: number
  /** The first block of the doc embedding a doc-bound file; null for a message's file. */
  docBlockId: string | null
}

export interface AttachmentSearchRequest {
  streamIds?: string[]
  categories?: AttachmentCategory[]
  uploadedBy?: string
  before?: string
  after?: string
  queryText?: string
  exact?: boolean
  nameSubstring?: string
  cursor?: string
  limit?: number
}

export interface AttachmentSearchResponse {
  items: AttachmentSearchItem[]
  nextCursor: string | null
}

const inFlightDownloadUrlRequests = new Map<string, Promise<string>>()
const resolvedDownloadUrlCache = new Map<string, { url: string; expiresAt: number }>()

export function resetAttachmentUrlCache(): void {
  inFlightDownloadUrlRequests.clear()
  resolvedDownloadUrlCache.clear()
}

/**
 * Deterministic, cookie-authenticated URL for an attachment's bytes. Stable
 * across sessions — unlike presigned URLs from `getDownloadUrl`, whose fresh
 * signature changes the cache key — so the browser HTTP cache serves warm
 * opens with zero presign round trips and zero media bytes. Synchronous: safe
 * to use directly as an `<img src>` in render. The backend serves ready
 * variants with long-lived immutable caching.
 */
export function attachmentContentUrl(
  workspaceId: string,
  attachmentId: string,
  options?: { variant?: "raw" | "processed" | "thumbnail" }
): string {
  const params = options?.variant ? `?variant=${options.variant}` : ""
  return `${API_BASE}/api/workspaces/${workspaceId}/attachments/${attachmentId}/content${params}`
}

export function attachmentStoryboardSpriteUrl(workspaceId: string, attachmentId: string): string {
  return `${API_BASE}/api/workspaces/${workspaceId}/attachments/${attachmentId}/storyboard/sprite`
}

export interface AttachmentReservationInput {
  filename: string
  mimeType: string
  sizeBytes: number
  e2e?: boolean
}

export interface AttachmentReservationResponse {
  attachment: Attachment
  upload: { method: "POST"; url: string; field: "file" }
  multipart?: AttachmentMultipartPlan | null
}

export interface AttachmentMultipartPlan {
  partSizeBytes: number
  partCount: number
}

export interface SignedUploadPartsBody {
  parts: Array<{ partNumber: number; url: string; sizeBytes: number }>
  uploaded: Array<{ partNumber: number; sizeBytes: number }>
  expiresIn: number
}

function attachmentUrl(workspaceId: string, attachmentId: string, action: string): string {
  return `${API_BASE}/api/workspaces/${workspaceId}/attachments/${attachmentId}/${action}`
}

export const attachmentsApi = {
  /**
   * Reserve an attachment id BEFORE its bytes exist. The id is immediately
   * bindable to a message (send-while-uploading); the upload manager streams
   * the bytes to the returned content URL afterwards.
   */
  reserve(
    workspaceId: string,
    input: AttachmentReservationInput,
    options?: { signal?: AbortSignal }
  ): Promise<AttachmentReservationResponse> {
    return api.post<AttachmentReservationResponse>(
      `/api/workspaces/${workspaceId}/attachments/reservations`,
      input,
      options?.signal ? { signal: options.signal } : undefined
    )
  },

  /**
   * Presign parts of a multipart reservation. `uploaded` lists every part
   * storage already holds, not only the requested ones; an empty request just
   * asks for that list. Resolves `{ status, body }` like `xhrUpload`.
   */
  signUploadParts(
    workspaceId: string,
    attachmentId: string,
    partNumbers: number[],
    options?: { signal?: AbortSignal }
  ): Promise<XhrUploadResponse> {
    return xhrPostJson({
      url: attachmentUrl(workspaceId, attachmentId, "parts"),
      body: { partNumbers },
      signal: options?.signal,
    })
  },

  /**
   * Assemble the uploaded parts; answers like the single-request content
   * upload, or 409 `parts_missing` with `missingPartNumbers`.
   */
  completeMultipartUpload(
    workspaceId: string,
    attachmentId: string,
    options?: { signal?: AbortSignal }
  ): Promise<XhrUploadResponse> {
    return xhrPostJson({ url: attachmentUrl(workspaceId, attachmentId, "complete"), body: {}, signal: options?.signal })
  },

  /**
   * Report a terminal upload failure for a reserved attachment so viewers of
   * a message that already bound it stop seeing "Uploading…". Idempotent.
   */
  reportUploadFailure(workspaceId: string, attachmentId: string, errorMessage?: string): Promise<void> {
    return api.post(
      `/api/workspaces/${workspaceId}/attachments/${attachmentId}/upload-failure`,
      errorMessage ? { errorMessage } : {}
    )
  },

  /**
   * Upload a file at workspace level; streamId is set when attached to a message.
   */
  async upload(workspaceId: string, file: File, options?: { e2e?: boolean }): Promise<Attachment> {
    const formData = new FormData()
    formData.append("file", file)
    // E2E: `file` is already client-side ciphertext. The flag tells the server
    // to store it opaquely — skip scanning/processing and keep no real
    // filename/mime (the real metadata rides in the message's attachmentRefs).
    if (options?.e2e) formData.append("e2e", "true")

    const body = await requestMultipart<{ attachment?: Attachment }>(
      `/api/workspaces/${workspaceId}/attachments`,
      formData,
      { code: "UPLOAD_ERROR", message: "Upload failed" }
    )
    if (!body.attachment) {
      throw new ApiError(500, "INVALID_RESPONSE", "Server returned invalid response")
    }
    return body.attachment
  },

  /**
   * Get a presigned download URL for an attachment.
   * URL is valid for 15 minutes. `fresh` signs a new one even when a cached URL has time left, for a
   * consumer whose cached URL already stopped working.
   */
  async getDownloadUrl(
    workspaceId: string,
    attachmentId: string,
    options?: { download?: boolean; variant?: "raw" | "processed" | "thumbnail"; fresh?: boolean }
  ): Promise<string> {
    const key = `${workspaceId}:${attachmentId}:${options?.download ? "download" : "inline"}:${options?.variant ?? "raw"}`
    const cached = resolvedDownloadUrlCache.get(key)
    if (cached) {
      if (cached.expiresAt > Date.now() && !options?.fresh) {
        return cached.url
      }
      resolvedDownloadUrlCache.delete(key)
    }

    const existing = inFlightDownloadUrlRequests.get(key)
    if (existing && !options?.fresh) return existing

    const searchParams = new URLSearchParams()
    if (options?.download) searchParams.set("download", "true")
    if (options?.variant) searchParams.set("variant", options.variant)
    const params = searchParams.toString() ? `?${searchParams.toString()}` : ""
    const request = api
      .get<{ url: string; expiresIn: number }>(
        `/api/workspaces/${workspaceId}/attachments/${attachmentId}/url${params}`
      )
      .then((res) => {
        resolvedDownloadUrlCache.set(key, {
          url: res.url,
          expiresAt: Date.now() + Math.max(0, res.expiresIn * 1000 - 5_000),
        })
        return res.url
      })
      .finally(() => {
        inFlightDownloadUrlRequests.delete(key)
      })

    inFlightDownloadUrlRequests.set(key, request)
    return request
  },

  /**
   * Delete an unattached file.
   * Attached files cannot be deleted.
   */
  delete(workspaceId: string, attachmentId: string): Promise<void> {
    return api.delete(`/api/workspaces/${workspaceId}/attachments/${attachmentId}`)
  },

  /**
   * Search attachments for the explorer modal. Server-side gates results to
   * streams the caller can read, expands threads into their root scope when
   * `streamIds` is set, and applies category/date/free-text filters with
   * keyset cursor pagination.
   */
  search(workspaceId: string, body: AttachmentSearchRequest): Promise<AttachmentSearchResponse> {
    return api.post<AttachmentSearchResponse>(`/api/workspaces/${workspaceId}/attachments/search`, body)
  },

  /**
   * Fetch the full extracted text for an attachment. Used by the explorer
   * preview pane when the user expands the truncated summary or copies the
   * full content.
   */
  getExtraction(workspaceId: string, attachmentId: string): Promise<AttachmentExtractionContent> {
    return api.get<AttachmentExtractionContent>(`/api/workspaces/${workspaceId}/attachments/${attachmentId}/extraction`)
  },

  /** Asks for the video's scrub storyboard; the first ask queues its generation. */
  ensureStoryboard(workspaceId: string, attachmentId: string): Promise<VideoStoryboard> {
    return api.post<VideoStoryboard>(`/api/workspaces/${workspaceId}/attachments/${attachmentId}/storyboard`)
  },
}
