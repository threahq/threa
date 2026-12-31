import { api, API_BASE } from "./client"
import type { InAppLinkPreviewData } from "@threahq/types"

const inFlightResolvedInAppLinkRequests = new Map<string, Promise<InAppLinkPreviewData>>()
const inFlightResolvedInAppUrlRequests = new Map<string, Promise<InAppLinkPreviewData>>()

export const linkPreviewsApi = {
  async dismiss(workspaceId: string, messageId: string, linkPreviewId: string): Promise<void> {
    await api.post(`/api/workspaces/${workspaceId}/messages/${messageId}/link-previews/${linkPreviewId}/dismiss`)
    inFlightResolvedInAppLinkRequests.delete(`${workspaceId}:${linkPreviewId}`)
  },

  async resolveInAppLink(workspaceId: string, linkPreviewId: string): Promise<InAppLinkPreviewData> {
    const key = `${workspaceId}:${linkPreviewId}`
    const existing = inFlightResolvedInAppLinkRequests.get(key)
    if (existing) return existing

    const request = api
      .get<InAppLinkPreviewData>(`/api/workspaces/${workspaceId}/link-previews/${linkPreviewId}/resolve`)
      .finally(() => {
        inFlightResolvedInAppLinkRequests.delete(key)
      })

    inFlightResolvedInAppLinkRequests.set(key, request)
    return request
  },

  async resolveInAppLinkByUrl(workspaceId: string, url: string): Promise<InAppLinkPreviewData> {
    const key = `${workspaceId}:${url}`
    const existing = inFlightResolvedInAppUrlRequests.get(key)
    if (existing) return existing

    const request = api
      .get<InAppLinkPreviewData>(`/api/workspaces/${workspaceId}/link-previews/resolve?url=${encodeURIComponent(url)}`)
      .finally(() => {
        inFlightResolvedInAppUrlRequests.delete(key)
      })

    inFlightResolvedInAppUrlRequests.set(key, request)
    return request
  },
}

export function linkFaviconUrl(workspaceId: string, host: string): string {
  return `${API_BASE}/api/workspaces/${workspaceId}/link-favicons/${encodeURIComponent(host)}`
}
