import { randomBytes } from "crypto"
import type { Pool } from "pg"
import { hashApiKey, splitKeyPrefix, verifyApiKey } from "@threahq/backend-common"
import { withSystemScope, withTransaction, withWorkspaceScope, sql } from "../../db"
import { UserApiKeyRepository, type UserApiKeyRow } from "./repository"
import { userApiKeyId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { HttpError } from "../../lib/errors"
import type { WorkspacePermissionSlug } from "@threahq/types"
import { ADMIN_API_KEY_MAX_EXPIRY_DAYS, adminApiKeyExpiryViolation, isApiKeyEligibleScope } from "@threahq/types"
import type { ApiVersion } from "../public-api"

const KEY_PREFIX = "threa_uk_"
const KEY_BYTE_LENGTH = 32

const MAX_ACTIVE_KEYS_PER_USER = 25

function validateScopes(scopes: WorkspacePermissionSlug[]): void {
  for (const scope of scopes) {
    if (!isApiKeyEligibleScope("user", scope)) {
      throw new HttpError(`Invalid scope: ${scope}`, { status: 400, code: "INVALID_SCOPE" })
    }
  }

  if (scopes.length === 0) {
    throw new HttpError("At least one scope is required", { status: 400, code: "INVALID_SCOPE" })
  }
}

function validateAdminExpiry(scopes: WorkspacePermissionSlug[], expiresAt: Date | null): void {
  const violation = adminApiKeyExpiryViolation(scopes, expiresAt, new Date())
  if (violation === "ADMIN_KEY_EXPIRY_REQUIRED") {
    throw new HttpError("A key with admin scopes must have an expiry date", { status: 400, code: violation })
  }
  if (violation === "ADMIN_KEY_EXPIRY_TOO_LONG") {
    throw new HttpError(`A key with admin scopes must expire within ${ADMIN_API_KEY_MAX_EXPIRY_DAYS} days`, {
      status: 400,
      code: violation,
    })
  }
}

function generateKeyValue(): string {
  return KEY_PREFIX + randomBytes(KEY_BYTE_LENGTH).toString("base64url")
}

export interface ValidatedUserApiKey {
  id: string
  workspaceId: string
  userId: string
  name: string
  scopes: Set<string>
  apiVersion: ApiVersion | null
}

export class UserApiKeyService {
  private pool: Pool

  constructor(pool: Pool) {
    this.pool = pool
  }

  async createKey(params: {
    workspaceId: string
    userId: string
    name: string
    scopes: WorkspacePermissionSlug[]
    expiresAt: Date | null
    apiVersion: ApiVersion | null
  }): Promise<{ row: UserApiKeyRow; value: string }> {
    validateScopes(params.scopes)
    validateAdminExpiry(params.scopes, params.expiresAt)

    const value = generateKeyValue()
    const keyHash = hashApiKey(value)
    const keyPrefix = splitKeyPrefix(value, KEY_PREFIX)

    const row = await withTransaction(this.pool, async (client) => {
      const { rows: lockedRows } = await client.query<{ id: string }>(sql`
        SELECT id
        FROM user_api_keys
        WHERE workspace_id = ${params.workspaceId}
          AND user_id = ${params.userId}
          AND revoked_at IS NULL
        FOR UPDATE
      `)
      if (lockedRows.length >= MAX_ACTIVE_KEYS_PER_USER) {
        throw new HttpError(`Maximum of ${MAX_ACTIVE_KEYS_PER_USER} active API keys per user`, {
          status: 400,
          code: "KEY_LIMIT_REACHED",
        })
      }

      return UserApiKeyRepository.insert(client, {
        id: userApiKeyId(),
        workspaceId: params.workspaceId,
        userId: params.userId,
        name: params.name,
        keyHash,
        keyPrefix,
        scopes: params.scopes,
        apiVersion: params.apiVersion,
        expiresAt: params.expiresAt,
      })
    })

    return { row, value }
  }

  async listKeys(workspaceId: string, userId: string): Promise<UserApiKeyRow[]> {
    return UserApiKeyRepository.listByUser(this.pool, workspaceId, userId)
  }

  async updateScopes(params: {
    workspaceId: string
    userId: string
    keyId: string
    scopes: WorkspacePermissionSlug[]
  }): Promise<UserApiKeyRow> {
    validateScopes(params.scopes)
    // Expiry is fixed at creation, so checking the stored value before the update cannot race.
    const existing = await UserApiKeyRepository.findById(this.pool, params.workspaceId, params.keyId)
    if (!existing || existing.userId !== params.userId || existing.revokedAt !== null) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    validateAdminExpiry(params.scopes, existing.expiresAt)
    const row = await UserApiKeyRepository.updateScopesOwned(
      this.pool,
      params.workspaceId,
      params.userId,
      params.keyId,
      params.scopes
    )
    if (!row) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    return row
  }

  async updateApiVersion(params: {
    workspaceId: string
    userId: string
    keyId: string
    apiVersion: ApiVersion | null
  }): Promise<UserApiKeyRow> {
    const row = await UserApiKeyRepository.updateApiVersionOwned(
      this.pool,
      params.workspaceId,
      params.userId,
      params.keyId,
      params.apiVersion
    )
    if (!row) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    return row
  }

  async revokeKey(workspaceId: string, userId: string, keyId: string): Promise<void> {
    const result = await UserApiKeyRepository.revokeOwned(this.pool, workspaceId, userId, keyId)
    if (result === "not_found") {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    if (result === "already_revoked") {
      throw new HttpError("API key already revoked", { status: 400, code: "ALREADY_REVOKED" })
    }
  }

  async validateKey(value: string): Promise<ValidatedUserApiKey | null> {
    if (!value.startsWith(KEY_PREFIX)) return null

    const candidates = await withSystemScope(() =>
      UserApiKeyRepository.findActiveByPrefix(this.pool, splitKeyPrefix(value, KEY_PREFIX))
    )
    if (candidates.length === 0) return null

    const match = candidates.find((k) => verifyApiKey(value, k))
    if (!match) return null

    withWorkspaceScope(match.workspaceId, () =>
      UserApiKeyRepository.touchLastUsed(this.pool, match.workspaceId, match.id)
    ).catch((err) => logger.warn({ err, keyId: match.id }, "API key last-used update failed"))

    return {
      id: match.id,
      workspaceId: match.workspaceId,
      userId: match.userId,
      name: match.name,
      scopes: new Set(match.scopes),
      apiVersion: match.apiVersion as ApiVersion | null,
    }
  }
}
