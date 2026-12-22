import { randomBytes } from "crypto"
import type { Pool } from "pg"
import { hashApiKey, splitKeyPrefix, verifyApiKey } from "@threahq/backend-common"
import { withSystemScope, withTransaction, withWorkspaceScope } from "../../db"
import { UserApiKeyRepository, type UserApiKeyRow } from "./repository"
import { userApiKeyId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { HttpError } from "../../lib/errors"
import { KeyTouchThrottle } from "../../lib/key-touch-throttle"
import type { NamedSample, WorkspacePermissionSlug } from "@threahq/types"
import {
  sampleNames,
  ADMIN_API_KEY_MAX_EXPIRY_DAYS,
  adminApiKeyExpiryViolation,
  isApiKeyAdminScope,
  isApiKeyEligibleScope,
} from "@threahq/types"
import type { ApiVersion, ApprovalConsumer } from "../public-api"
import type { WorkspaceAuthzService } from "../workspace-authz"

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
  expiresAt: Date | null
}

export interface CallingKey {
  id: string
  scopes: ReadonlySet<string>
  expiresAt: Date | null
}

export interface AdminKeyApprovalRequest {
  id: string | null
  name: string
  addedScopes: WorkspacePermissionSlug[]
  alsoGrantedScopes: WorkspacePermissionSlug[]
  keptScopes: WorkspacePermissionSlug[]
  expiresAt: Date | null
}

export type ApproveAdminKey = (request: AdminKeyApprovalRequest) => Promise<ApprovalConsumer | undefined>

export function sampleLiveKeys(
  keys: readonly { name: string; revokedAt: Date | null; expiresAt: Date | null }[]
): NamedSample {
  const now = Date.now()
  const live = keys.filter((key) => !key.revokedAt && (!key.expiresAt || key.expiresAt.getTime() > now))
  return sampleNames(live.map((key) => key.name))
}

function addedAdminScopes(
  scopes: readonly WorkspacePermissionSlug[],
  existingScopes: readonly string[] = []
): WorkspacePermissionSlug[] {
  return scopes.filter((scope) => isApiKeyAdminScope(scope) && !existingScopes.includes(scope))
}

function assertAdminScopesHeldBySession(
  sessionPermissions: ReadonlySet<string>,
  scopes: readonly WorkspacePermissionSlug[]
): void {
  const missing = scopes.find((scope) => isApiKeyAdminScope(scope) && !sessionPermissions.has(scope))
  if (missing) {
    throw new HttpError(`You cannot grant ${missing}, which you do not hold`, {
      status: 403,
      code: "SCOPE_NOT_HELD",
    })
  }
}

function assertGrantableBy(callingKey: CallingKey, scopes: readonly string[]): void {
  const missing = scopes.find((scope) => !callingKey.scopes.has(scope))
  if (missing) {
    throw new HttpError(`This API key cannot grant ${missing}, which it does not hold`, {
      status: 403,
      code: "SCOPE_NOT_HELD",
    })
  }
}

function assertExpiresWithin(callingKey: CallingKey, expiresAt: Date | null): void {
  if (callingKey.expiresAt === null) return
  if (expiresAt === null || expiresAt.getTime() > callingKey.expiresAt.getTime()) {
    throw new HttpError(`A key managed by this API key must expire by ${callingKey.expiresAt.toISOString()}`, {
      status: 400,
      code: "EXPIRY_AFTER_CALLING_KEY",
    })
  }
}

export function assertRescopableBy(callingKey: CallingKey, scopes: readonly string[], expiresAt: Date | null): void {
  assertGrantableBy(callingKey, scopes)
  assertExpiresWithin(callingKey, expiresAt)
}

export function assertMintableBy(callingKey: CallingKey, scopes: readonly string[], expiresAt: Date | null): void {
  assertGrantableBy(callingKey, scopes)
  if (expiresAt === null) {
    throw new HttpError("A key created with an API key must have an expiry date", {
      status: 400,
      code: "EXPIRY_REQUIRED",
    })
  }
  assertExpiresWithin(callingKey, expiresAt)
}

async function adminKeyApproval(
  callingKey: CallingKey | null,
  key: { id: string | null; name: string; scopes: readonly WorkspacePermissionSlug[]; expiresAt: Date | null },
  existingScopes: readonly string[],
  approve: ApproveAdminKey | undefined
): Promise<ApprovalConsumer | undefined> {
  const addedScopes = addedAdminScopes(key.scopes, existingScopes)
  if (!callingKey || addedScopes.length === 0) return undefined
  if (!approve) throw new Error("An API key granting admin scopes needs a human approval")
  return approve({
    id: key.id,
    name: key.name,
    addedScopes,
    alsoGrantedScopes: key.scopes.filter((scope) => !addedScopes.includes(scope) && !existingScopes.includes(scope)),
    keptScopes: key.scopes.filter((scope) => existingScopes.includes(scope)),
    expiresAt: key.expiresAt,
  })
}

export class UserApiKeyService {
  private pool: Pool
  private workspaceAuthzService: Pick<WorkspaceAuthzService, "resolveUserMembership">
  private lastUsedTouches = new KeyTouchThrottle()

  constructor(pool: Pool, workspaceAuthzService: Pick<WorkspaceAuthzService, "resolveUserMembership">) {
    this.pool = pool
    this.workspaceAuthzService = workspaceAuthzService
  }

  isMintingKeyLive(workspaceId: string, keyId: string): Promise<boolean> {
    return withWorkspaceScope(workspaceId, async () => {
      const key = await UserApiKeyRepository.findLiveById(this.pool, workspaceId, keyId)
      if (!key) return false
      const owner = await this.workspaceAuthzService.resolveUserMembership(workspaceId, key.userId)
      return owner.status === "active"
    })
  }

  async createKey(
    params: {
      workspaceId: string
      userId: string
      name: string
      scopes: WorkspacePermissionSlug[]
      expiresAt: Date | null
      apiVersion: ApiVersion | null
      callingKey: CallingKey | null
      sessionPermissions: ReadonlySet<string> | null
    },
    approveAdminKey?: ApproveAdminKey
  ): Promise<{ row: UserApiKeyRow; value: string }> {
    validateScopes(params.scopes)
    validateAdminExpiry(params.scopes, params.expiresAt)
    if (params.callingKey) assertMintableBy(params.callingKey, params.scopes, params.expiresAt)
    if (params.sessionPermissions) assertAdminScopesHeldBySession(params.sessionPermissions, params.scopes)
    const consumeApproval = await adminKeyApproval(
      params.callingKey,
      { id: null, name: params.name, scopes: params.scopes, expiresAt: params.expiresAt },
      [],
      approveAdminKey
    )

    const value = generateKeyValue()
    const keyHash = hashApiKey(value)
    const keyPrefix = splitKeyPrefix(value, KEY_PREFIX)

    const row = await withTransaction(this.pool, async (client) => {
      await consumeApproval?.(client)
      const unrevokedIds = await UserApiKeyRepository.lockUnrevokedByUser(client, params.workspaceId, params.userId)
      if (params.callingKey && !unrevokedIds.includes(params.callingKey.id)) {
        throw new HttpError("The API key making this request was revoked", { status: 401, code: "UNAUTHORIZED" })
      }
      if (unrevokedIds.length >= MAX_ACTIVE_KEYS_PER_USER) {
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
        createdByKeyId: params.callingKey?.id ?? null,
      })
    })

    return { row, value }
  }

  async listKeys(workspaceId: string, userId: string): Promise<UserApiKeyRow[]> {
    return UserApiKeyRepository.listByUser(this.pool, workspaceId, userId)
  }

  async updateKey(
    params: {
      workspaceId: string
      userId: string
      keyId: string
      scopes?: WorkspacePermissionSlug[]
      apiVersion?: ApiVersion | null
      callingKey: CallingKey | null
      sessionPermissions: ReadonlySet<string> | null
    },
    approveAdminKey?: ApproveAdminKey
  ): Promise<UserApiKeyRow> {
    if (params.scopes) validateScopes(params.scopes)
    await this.assertReachableBy(params.workspaceId, params.userId, params.callingKey, params.keyId)
    const existing = await UserApiKeyRepository.findById(this.pool, params.workspaceId, params.keyId)
    if (!existing || existing.userId !== params.userId || existing.revokedAt !== null) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    let consumeApproval: ApprovalConsumer | undefined
    if (params.scopes) {
      validateAdminExpiry(params.scopes, existing.expiresAt)
      if (params.callingKey) assertRescopableBy(params.callingKey, params.scopes, existing.expiresAt)
      if (params.sessionPermissions) assertAdminScopesHeldBySession(params.sessionPermissions, params.scopes)
      consumeApproval = await adminKeyApproval(
        params.callingKey,
        { id: existing.id, name: existing.name, scopes: params.scopes, expiresAt: existing.expiresAt },
        existing.scopes,
        approveAdminKey
      )
    }
    return withTransaction(this.pool, async (client) => {
      await consumeApproval?.(client)
      const row = await UserApiKeyRepository.updateOwned(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        id: params.keyId,
        scopes: params.scopes,
        apiVersion: params.apiVersion,
      })
      if (!row) {
        throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
      }
      return row
    })
  }

  async revokeKey(workspaceId: string, userId: string, keyId: string, callingKey: CallingKey | null): Promise<void> {
    await this.assertReachableBy(workspaceId, userId, callingKey, keyId)
    const result = await withTransaction(this.pool, async (client) => {
      await UserApiKeyRepository.lockUnrevokedByUser(client, workspaceId, userId)
      return UserApiKeyRepository.revokeOwnedWithDescendants(client, workspaceId, userId, keyId)
    })
    if (result === "not_found") {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    if (result === "already_revoked") {
      throw new HttpError("API key already revoked", { status: 400, code: "ALREADY_REVOKED" })
    }
  }

  private async assertReachableBy(
    workspaceId: string,
    userId: string,
    callingKey: CallingKey | null,
    keyId: string
  ): Promise<void> {
    if (!callingKey) return
    if (!(await UserApiKeyRepository.isSelfOrDescendant(this.pool, workspaceId, userId, callingKey.id, keyId))) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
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

    if (this.lastUsedTouches.shouldTouch(`${match.workspaceId}:${match.id}`)) {
      withWorkspaceScope(match.workspaceId, () =>
        UserApiKeyRepository.touchLastUsed(this.pool, match.workspaceId, match.id)
      ).catch((err) => logger.warn({ err, keyId: match.id }, "API key last-used update failed"))
    }

    return {
      id: match.id,
      workspaceId: match.workspaceId,
      userId: match.userId,
      name: match.name,
      scopes: new Set(match.scopes),
      apiVersion: match.apiVersion as ApiVersion | null,
      expiresAt: match.expiresAt,
    }
  }
}
