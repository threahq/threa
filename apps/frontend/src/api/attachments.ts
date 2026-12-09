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

  completeMultipartUpload(
    workspaceId: string,
    attachmentId: string,
    options?: { signal?: AbortSignal }
  ): Promise<XhrUploadResponse> {
    return xhrPostJson({ url: attachmentUrl(workspaceId, attachmentId, "complete"), body: {}, signal: options?.signal })
  },

  reportUploadFailure(workspaceId: string, attachmentId: string, errorMessage?: string): Promise<void> {
    return api.post(
      `/api/workspaces/${workspaceId}/attachments/${attachmentId}/upload-failure`,
      errorMessage ? { errorMessage } : {}
    )
  },

  async upload(workspaceId: string, file: File, options?: { e2e?: boolean }): Promise<Attachment> {
    const formData = new FormData()
    formData.append("file", file)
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

  delete(workspaceId: string, attachmentId: string): Promise<void> {
    return api.delete(`/api/workspaces/${workspaceId}/attachments/${attachmentId}`)
  },

  search(workspaceId: string, body: AttachmentSearchRequest): Promise<AttachmentSearchResponse> {
    return api.post<AttachmentSearchResponse>(`/api/workspaces/${workspaceId}/attachments/search`, body)
  },

  getExtraction(workspaceId: string, attachmentId: string): Promise<AttachmentExtractionContent> {
    return api.get<AttachmentExtractionContent>(`/api/workspaces/${workspaceId}/attachments/${attachmentId}/extraction`)
  },

  ensureStoryboard(workspaceId: string, attachmentId: string): Promise<VideoStoryboard> {
    return api.post<VideoStoryboard>(`/api/workspaces/${workspaceId}/attachments/${attachmentId}/storyboard`)
  },
}
