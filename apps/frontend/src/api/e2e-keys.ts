import type { KdfParams } from "@/lib/crypto/passphrase"
import { api, ApiError } from "./client"

export type E2eSlotKind = "passkey" | "passphrase" | "recovery"

export interface E2eKeyInfo {
  keyId: string
  publicKey: string
  createdAt: string
}

export interface E2eKeySlot {
  id: string
  kind: E2eSlotKind
  wrappedPrivate: string
  createdAt: string
  label: string | null
  credentialId: string | null
  prfSalt: string | null
  kdfSalt: string | null
  kdfParams: KdfParams | null
}

export interface E2eKeyRing {
  key: E2eKeyInfo
  slots: E2eKeySlot[]
}

export type NewE2eSlot =
  | { kind: "passkey"; wrappedPrivate: string; credentialId: string; prfSalt: string; label: string }
  | { kind: "passphrase"; wrappedPrivate: string; kdfSalt: string; kdfParams: KdfParams }
  | { kind: "recovery"; wrappedPrivate: string; kdfSalt: string }

export const E2eKeyErrorCodes = {
  KEY_MISMATCH: "E2E_KEY_MISMATCH",
  SLOT_EXISTS: "E2E_SLOT_EXISTS",
  LAST_UNLOCK_SLOT: "E2E_LAST_UNLOCK_SLOT",
  RECOVERY_SLOT_REQUIRED: "E2E_RECOVERY_SLOT_REQUIRED",
} as const

function keyPath(workspaceId: string): string {
  return `/api/workspaces/${workspaceId}/users/me/e2e-key`
}

export const e2eKeysApi = {
  async get(workspaceId: string): Promise<E2eKeyRing | null> {
    try {
      return await api.get<E2eKeyRing>(keyPath(workspaceId))
    } catch (err) {
      if (ApiError.isApiError(err) && err.status === 404) return null
      throw err
    }
  },

  setup(workspaceId: string, input: { publicKey: string; slots: NewE2eSlot[] }): Promise<E2eKeyRing> {
    return api.post<E2eKeyRing>(keyPath(workspaceId), input)
  },

  addSlot(workspaceId: string, input: { keyId: string; slot: NewE2eSlot }): Promise<{ slot: E2eKeySlot }> {
    return api.post<{ slot: E2eKeySlot }>(`${keyPath(workspaceId)}/slots`, input)
  },

  async removeSlot(workspaceId: string, slotId: string): Promise<void> {
    await api.delete(`${keyPath(workspaceId)}/slots/${encodeURIComponent(slotId)}`)
  },

  async revoke(workspaceId: string): Promise<void> {
    await api.delete(keyPath(workspaceId))
  },
}
