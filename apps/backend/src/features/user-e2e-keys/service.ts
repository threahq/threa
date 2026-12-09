import type { Pool } from "pg"
import { advisoryXactLock, withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { userEncryptionKeyId } from "../../lib/id"
import { UserE2eKeysRepository, type KdfParams, type UserE2eKey } from "./repository"

export interface SetUserKeyInput {
  workspaceId: string
  userId: string
  publicKey: Buffer
  encryptedPrivateBundle: Buffer
  kdfSalt: Buffer
  kdfParams: KdfParams
}

export interface SetUserKeyResult {
  key: UserE2eKey
  rotated: boolean
}

export class UserE2eKeysService {
  constructor(private pool: Pool) {}

  async getActive(workspaceId: string, userId: string): Promise<UserE2eKey | null> {
    return UserE2eKeysRepository.getActiveByUser(this.pool, workspaceId, userId)
  }

  async setUserKey(input: SetUserKeyInput): Promise<SetUserKeyResult> {
    return withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "user_e2e_key", input.workspaceId, input.userId)

      const existing = await UserE2eKeysRepository.getActiveByUser(client, input.workspaceId, input.userId)

      if (existing && existing.publicKey.equals(input.publicKey)) {
        const key = await UserE2eKeysRepository.updateBundle(client, {
          id: existing.id,
          workspaceId: input.workspaceId,
          encryptedPrivateBundle: input.encryptedPrivateBundle,
          kdfSalt: input.kdfSalt,
          kdfParams: input.kdfParams,
        })
        return { key, rotated: true }
      }

      if (existing) {
        await UserE2eKeysRepository.revokeActive(client, input.workspaceId, input.userId)
      }

      const id = userEncryptionKeyId()
      const keyId = id
      const key = await UserE2eKeysRepository.insert(client, {
        id,
        keyId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        publicKey: input.publicKey,
        encryptedPrivateBundle: input.encryptedPrivateBundle,
        kdfSalt: input.kdfSalt,
        kdfParams: input.kdfParams,
      })

      return { key, rotated: existing !== null }
    })
  }

  async revokeActive(workspaceId: string, userId: string): Promise<void> {
    const revoked = await UserE2eKeysRepository.revokeActive(this.pool, workspaceId, userId)
    if (revoked === 0) {
      throw new HttpError("No active E2E key to revoke", { status: 404, code: "E2E_KEY_NOT_FOUND" })
    }
  }
}
