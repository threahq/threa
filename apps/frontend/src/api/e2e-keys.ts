import type { KdfParams } from "@/lib/crypto/passphrase"
import { api, ApiError } from "./client"

export interface E2eKeyResponse {
  keyId: string
  publicKey: string
  encryptedPrivateBundle: string
  kdfSalt: string
  kdfParams: KdfParams
  createdAt: string
}

export interface SetE2eKeyInput {
  publicKey: string
  encryptedPrivateBundle: string
  kdfSalt: string
  kdfParams: KdfParams
}

export interface SetE2eKeyResponse {
  key: E2eKeyResponse
  rotated: boolean
}

export const e2eKeysApi = {
  async get(workspaceId: string): Promise<E2eKeyResponse | null> {
    try {
      const res = await api.get<{ key: E2eKeyResponse }>(`/api/workspaces/${workspaceId}/users/me/e2e-key`)
      return res.key
    } catch (err) {
      if (ApiError.isApiError(err) && err.status === 404) return null
      throw err
    }
  },

  async set(workspaceId: string, input: SetE2eKeyInput): Promise<SetE2eKeyResponse> {
    return api.post<SetE2eKeyResponse>(`/api/workspaces/${workspaceId}/users/me/e2e-key`, input)
  },

  async revoke(workspaceId: string): Promise<void> {
    await api.delete(`/api/workspaces/${workspaceId}/users/me/e2e-key`)
  },
}
