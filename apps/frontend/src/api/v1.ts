import { CURRENT_API_VERSION, THREA_CLIENT_HEADER, THREA_VERSION_HEADER, THREA_WEB_CLIENT } from "@threahq/types"
import { api, type ApiRequestInit } from "./client"

function v1Path(workspaceId: string, path: string): string {
  return `/api/v1/workspaces/${workspaceId}${path}`
}

function asWebClient(options?: ApiRequestInit): ApiRequestInit {
  return {
    ...options,
    headers: {
      [THREA_CLIENT_HEADER]: THREA_WEB_CLIENT,
      [THREA_VERSION_HEADER]: CURRENT_API_VERSION,
      ...options?.headers,
    },
  }
}

function unwrap<T>(body: { data: T } | undefined): T {
  return body?.data as T
}

export const v1 = {
  async get<T>(workspaceId: string, path: string, options?: ApiRequestInit): Promise<T> {
    return unwrap(await api.get<{ data: T }>(v1Path(workspaceId, path), asWebClient(options)))
  },

  async post<T = void>(workspaceId: string, path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return unwrap(await api.post<{ data: T }>(v1Path(workspaceId, path), body, asWebClient(options)))
  },

  async patch<T>(workspaceId: string, path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return unwrap(await api.patch<{ data: T }>(v1Path(workspaceId, path), body, asWebClient(options)))
  },

  async put<T = void>(workspaceId: string, path: string, body?: unknown, options?: ApiRequestInit): Promise<T> {
    return unwrap(await api.put<{ data: T }>(v1Path(workspaceId, path), body, asWebClient(options)))
  },

  async delete(workspaceId: string, path: string, options?: ApiRequestInit): Promise<void> {
    await api.delete(v1Path(workspaceId, path), asWebClient(options))
  },
}
