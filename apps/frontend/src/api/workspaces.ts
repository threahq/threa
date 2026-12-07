import { api, postAvatarUpload, postMultipartFile } from "./client"
import { BOOTSTRAP_ACCOUNT_PARAM, BOOTSTRAP_FRESH_PARAM } from "@/lib/sw-bootstrap-prefetch"
import type {
  Workspace,
  WorkspaceBootstrap,
  User,
  CreateWorkspaceInput,
  CompleteUserSetupInput,
  PendingInvitation,
  UserApiKey,
  CreateApiKeyInput,
  CreateUserApiKeyResponse,
  WorkspacePermissionSlug,
  MarkAllAsReadResponse,
  ClearInboxResponse,
} from "@threahq/types"

export type { WorkspaceBootstrap, CreateWorkspaceInput }

export interface WorkspaceListResult {
  workspaces: Workspace[]
  pendingInvitations: PendingInvitation[]
  canCreateWorkspace: boolean
}

export const userApiKeyKeys = {
  list: (workspaceId: string) => ["user-api-keys", workspaceId] as const,
}

export const workspacesApi = {
  async list(): Promise<WorkspaceListResult> {
    return api.get<WorkspaceListResult>("/api/workspaces")
  },

  async acceptInvitation(invitationId: string): Promise<{ workspaceId: string }> {
    return api.post<{ workspaceId: string }>(`/api/invitations/${invitationId}/accept`)
  },

  async listRegions(): Promise<string[]> {
    const res = await api.get<{ regions: string[] }>("/api/regions")
    return res.regions
  },

  async get(workspaceId: string): Promise<Workspace> {
    const res = await api.get<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}`)
    return res.workspace
  },

  async rename(workspaceId: string, name: string): Promise<Workspace> {
    const res = await api.patch<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}`, { name })
    return res.workspace
  },

  async uploadIcon(workspaceId: string, file: File): Promise<Workspace> {
    const res = await postMultipartFile<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}/icon`, file, "icon", {
      code: "WORKSPACE_ICON_UPLOAD_ERROR",
      message: "Couldn't upload the icon",
    })
    return res.workspace
  },

  async removeIcon(workspaceId: string): Promise<Workspace> {
    const res = await api.delete<{ workspace: Workspace }>(`/api/workspaces/${workspaceId}/icon`)
    return res.workspace
  },

  async listUsers(workspaceId: string): Promise<User[]> {
    const res = await api.get<{ users: User[] }>(`/api/workspaces/${workspaceId}/users`)
    return res.users
  },

  /**
   * `fresh` forbids the service worker's lock-time bootstrap snapshot from
   * answering this request — it drops the entry and goes to the network. Set it
   * whenever the caller is about to treat the response as the authority for
   * everything at or below a separately-read sync head: a snapshot captured
   * before the device went away would silently be older than that head, and
   * every entry between the two would be stranded.
   */
  async bootstrap(
    workspaceId: string,
    opts?: { fresh?: boolean; accountId?: string | null }
  ): Promise<WorkspaceBootstrap> {
    // Both signals: the query flag survives every engine's request handling,
    // `no-store` also keeps the HTTP cache out of it. `accountId` names the
    // viewer this snapshot is for, so the service worker can only answer from a
    // pre-fetched copy captured for the same account.
    const params = new URLSearchParams()
    if (opts?.fresh) params.set(BOOTSTRAP_FRESH_PARAM, "1")
    if (opts?.accountId) params.set(BOOTSTRAP_ACCOUNT_PARAM, opts.accountId)
    const query = params.toString()
    const path = `/api/workspaces/${workspaceId}/bootstrap${query ? `?${query}` : ""}`
    const res = await api.get<{ data: WorkspaceBootstrap }>(path, opts?.fresh ? { cache: "no-store" } : undefined)
    return res.data
  },

  async create(data: CreateWorkspaceInput): Promise<Workspace> {
    const res = await api.post<{ workspace: Workspace }>("/api/workspaces", data)
    return res.workspace
  },

  async markAllAsRead(workspaceId: string): Promise<MarkAllAsReadResponse> {
    return api.post<MarkAllAsReadResponse>(`/api/workspaces/${workspaceId}/streams/read-all`)
  },

  async clearInbox(workspaceId: string, streamIds: string[]): Promise<ClearInboxResponse> {
    return api.post<ClearInboxResponse>(`/api/workspaces/${workspaceId}/streams/inbox/clear`, { streamIds })
  },

  async completeUserSetup(workspaceId: string, data: CompleteUserSetupInput): Promise<User> {
    const res = await api.post<{ user?: User }>(`/api/workspaces/${workspaceId}/setup`, data)
    if (!res.user) {
      throw new Error("Setup response missing user payload")
    }
    return res.user
  },

  async checkSlugAvailable(workspaceId: string, slug: string, signal?: AbortSignal): Promise<boolean> {
    const res = await api.get<{ available: boolean }>(
      `/api/workspaces/${workspaceId}/slug-available?slug=${encodeURIComponent(slug)}`,
      { signal }
    )
    return res.available
  },

  async updateProfile(
    workspaceId: string,
    data: {
      name?: string
      description?: string | null
      pronouns?: string | null
      phone?: string | null
      githubUsername?: string | null
    }
  ): Promise<User> {
    const res = await api.patch<{ user?: User }>(`/api/workspaces/${workspaceId}/profile`, data)
    if (!res.user) {
      throw new Error("Profile response missing user payload")
    }
    return res.user
  },

  async setStatus(
    workspaceId: string,
    data: { emoji: string | null; text: string | null; expiresAt: string | null; pausesNotifications: boolean }
  ): Promise<User> {
    const res = await api.put<{ user?: User }>(`/api/workspaces/${workspaceId}/status`, data)
    if (!res.user) {
      throw new Error("Status response missing user payload")
    }
    return res.user
  },

  async clearStatus(workspaceId: string): Promise<User> {
    const res = await api.delete<{ user?: User }>(`/api/workspaces/${workspaceId}/status`)
    if (!res.user) {
      throw new Error("Status response missing user payload")
    }
    return res.user
  },

  /** Pause notifications: `until` is an ISO instant for a timed pause, or null for indefinite. */
  async pauseNotifications(workspaceId: string, until: string | null): Promise<User> {
    const res = await api.put<{ user?: User }>(`/api/workspaces/${workspaceId}/notifications/pause`, { until })
    if (!res.user) {
      throw new Error("Notification pause response missing user payload")
    }
    return res.user
  },

  async resumeNotifications(workspaceId: string): Promise<User> {
    const res = await api.delete<{ user?: User }>(`/api/workspaces/${workspaceId}/notifications/pause`)
    if (!res.user) {
      throw new Error("Notification pause response missing user payload")
    }
    return res.user
  },

  async uploadAvatar(workspaceId: string, file: File): Promise<User> {
    const body = await postAvatarUpload<{ user?: User }>(`/api/workspaces/${workspaceId}/profile/avatar`, file)
    if (!body.user) {
      throw new Error("Avatar response missing user payload")
    }
    return body.user
  },

  async removeAvatar(workspaceId: string): Promise<User> {
    const res = await api.delete<{ user?: User }>(`/api/workspaces/${workspaceId}/profile/avatar`)
    if (!res.user) {
      throw new Error("Avatar response missing user payload")
    }
    return res.user
  },

  async listUserApiKeys(workspaceId: string): Promise<UserApiKey[]> {
    const res = await api.get<{ keys: UserApiKey[] }>(`/api/workspaces/${workspaceId}/user-api-keys`)
    return res.keys
  },

  async createUserApiKey(workspaceId: string, params: CreateApiKeyInput): Promise<CreateUserApiKeyResponse> {
    return api.post<CreateUserApiKeyResponse>(`/api/workspaces/${workspaceId}/user-api-keys`, params)
  },

  async updateUserApiKeyScopes(
    workspaceId: string,
    keyId: string,
    scopes: WorkspacePermissionSlug[]
  ): Promise<UserApiKey> {
    const res = await api.patch<{ key: UserApiKey }>(`/api/workspaces/${workspaceId}/user-api-keys/${keyId}`, {
      scopes,
    })
    return res.key
  },

  async updateUserApiKeyVersion(workspaceId: string, keyId: string, apiVersion: string | null): Promise<UserApiKey> {
    const res = await api.patch<{ key: UserApiKey }>(`/api/workspaces/${workspaceId}/user-api-keys/${keyId}`, {
      apiVersion,
    })
    return res.key
  },

  async revokeUserApiKey(workspaceId: string, keyId: string): Promise<void> {
    await api.post(`/api/workspaces/${workspaceId}/user-api-keys/${keyId}/revoke`)
  },
}
