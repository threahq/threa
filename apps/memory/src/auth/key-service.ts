import { randomBytes } from "node:crypto"
import type { Pool } from "pg"
import {
  HttpError,
  hashApiKey,
  integrationKeyId,
  logger,
  personalKeyId,
  splitKeyPrefix,
  verifyApiKey,
  withTransaction,
  workspaceId as mintWorkspaceId,
  type Querier,
} from "@threahq/backend-common"
import { UserExternalIdentityRepository } from "@threahq/record"
import { isIngestSource } from "@threahq/types"
import { IngestRepository } from "../ingest/repository"
import {
  IngestUserRepository,
  IntegrationKeyRepository,
  PersonalKeyRepository,
  type PersonalKeyCreatedVia,
} from "./keys-repository"

export const INTEGRATION_KEY_PREFIX = "mem_ik_"
const PERSONAL_KEY_PREFIX = "mem_pk_"
const KEY_BYTE_LENGTH = 32

export interface UserPrincipal {
  kind: "user"
  workspaceId: string
  userId: string
  keyId: string
}

export interface IntegrationPrincipal {
  kind: "integration"
  workspaceId: string
  source: string
  keyId: string
}

export type Principal = UserPrincipal | IntegrationPrincipal

function mintKey(typePrefix: string): { value: string; keyPrefix: string; keyHash: string } {
  const value = typePrefix + randomBytes(KEY_BYTE_LENGTH).toString("base64url")
  return { value, keyPrefix: splitKeyPrefix(value, typePrefix), keyHash: hashApiKey(value) }
}

function parseSource(source: string): string {
  if (!isIngestSource(source)) {
    throw new HttpError(
      `Invalid source "${source}": use a lowercase letter, then lowercase letters, digits, _ or -, 32 characters at most`,
      { status: 400, code: "INVALID_SOURCE" }
    )
  }
  return source
}

export class KeyService {
  private pool: Pool

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  /** Mints a workspace id and its first integration key; the key row is the workspace's existence. */
  async createWorkspace(params: { source: string }): Promise<{ workspaceId: string; integrationKey: string }> {
    const source = parseSource(params.source)
    const workspaceId = mintWorkspaceId()
    const key = mintKey(INTEGRATION_KEY_PREFIX)
    await IntegrationKeyRepository.insert(this.pool, {
      id: integrationKeyId(),
      workspaceId,
      source,
      keyPrefix: key.keyPrefix,
      keyHash: key.keyHash,
    })
    return { workspaceId, integrationKey: key.value }
  }

  async rotateIntegrationKey(params: { workspaceId: string; source: string }): Promise<{ integrationKey: string }> {
    const source = parseSource(params.source)
    const key = mintKey(INTEGRATION_KEY_PREFIX)
    await withTransaction(this.pool, async (tx) => {
      const revoked = await IntegrationKeyRepository.revokeActive(tx, params.workspaceId, source)
      if (!revoked) {
        throw new HttpError("No active integration key to rotate", { status: 404, code: "INTEGRATION_KEY_NOT_FOUND" })
      }
      await IntegrationKeyRepository.insert(tx, {
        id: integrationKeyId(),
        workspaceId: params.workspaceId,
        source,
        keyPrefix: key.keyPrefix,
        keyHash: key.keyHash,
      })
    })
    return { integrationKey: key.value }
  }

  /** `user` is a `usr_` id or `<source>:<external user id>`. Guests, external and deactivated users are refused. */
  async createPersonalKey(params: {
    workspaceId: string
    user: string
    createdVia: Extract<PersonalKeyCreatedVia, "setup">
  }): Promise<{ userId: string; personalKey: string }> {
    const userId = await this.resolveUserId(params.workspaceId, params.user)
    const personalKey = await withTransaction(this.pool, (tx) =>
      this.mintPersonalKey(tx, {
        workspaceId: params.workspaceId,
        userId,
        createdVia: params.createdVia,
        deviceAuthorizationId: null,
        vouchedByKeyId: null,
      })
    )
    if (!personalKey) {
      const standing = await IngestUserRepository.findStanding(this.pool, params.workspaceId, userId)
      if (!standing) throw new HttpError("User not found", { status: 404, code: "USER_NOT_FOUND" })
      throw new HttpError("Guests, external and deactivated users cannot hold a personal key", {
        status: 403,
        code: "USER_NOT_ELIGIBLE",
      })
    }
    return { userId, personalKey }
  }

  /** The key a device grant hands out, minted in the caller's claim transaction; null when the user is not eligible. */
  async mintDeviceKey(
    tx: Querier,
    params: { workspaceId: string; userId: string; deviceAuthorizationId: string; vouchedByKeyId: string }
  ): Promise<string | null> {
    return this.mintPersonalKey(tx, { ...params, createdVia: "device" })
  }

  /**
   * Must run in a transaction. It takes the source lock ingest holds while it changes a user's standing and revokes
   * their keys, so the eligibility check and the insert see that change committed, or the revocation sees this key.
   */
  private async mintPersonalKey(
    tx: Querier,
    params: {
      workspaceId: string
      userId: string
      createdVia: PersonalKeyCreatedVia
      deviceAuthorizationId: string | null
      vouchedByKeyId: string | null
    }
  ): Promise<string | null> {
    const standing = await IngestUserRepository.findStanding(tx, params.workspaceId, params.userId)
    if (!standing) return null
    await IngestRepository.lockSource(tx, params.workspaceId, standing.source)
    const key = mintKey(PERSONAL_KEY_PREFIX)
    const inserted = await PersonalKeyRepository.insertForEligibleUser(tx, {
      ...params,
      id: personalKeyId(),
      keyPrefix: key.keyPrefix,
      keyHash: key.keyHash,
    })
    return inserted ? key.value : null
  }

  async validateIntegrationKey(value: string): Promise<IntegrationPrincipal | null> {
    if (!value.startsWith(INTEGRATION_KEY_PREFIX)) return null
    const candidates = await IntegrationKeyRepository.findActiveByPrefix(
      this.pool,
      splitKeyPrefix(value, INTEGRATION_KEY_PREFIX)
    )
    const match = candidates.find((candidate) => verifyApiKey(value, candidate))
    if (!match) return null
    IntegrationKeyRepository.touchLastUsed(this.pool, match.workspaceId, match.id).catch((err) =>
      logger.warn({ err }, "Recording integration key use failed")
    )
    return { kind: "integration", workspaceId: match.workspaceId, source: match.source, keyId: match.id }
  }

  async validatePersonalKey(value: string): Promise<UserPrincipal | null> {
    if (!value.startsWith(PERSONAL_KEY_PREFIX)) return null
    const candidates = await PersonalKeyRepository.findActiveByPrefix(
      this.pool,
      splitKeyPrefix(value, PERSONAL_KEY_PREFIX)
    )
    const match = candidates.find((candidate) => verifyApiKey(value, candidate))
    if (!match) return null
    PersonalKeyRepository.touchLastUsed(this.pool, match.workspaceId, match.id).catch((err) =>
      logger.warn({ err }, "Recording personal key use failed")
    )
    return { kind: "user", workspaceId: match.workspaceId, userId: match.userId, keyId: match.id }
  }

  async revokePersonalKey(principal: UserPrincipal): Promise<void> {
    await PersonalKeyRepository.revoke(this.pool, principal.workspaceId, principal.keyId)
  }

  private async resolveUserId(workspaceId: string, user: string): Promise<string> {
    if (user.startsWith("usr_")) return user
    const separator = user.indexOf(":")
    if (separator <= 0) {
      throw new HttpError("User must be a usr_ id or <source>:<external user id>", {
        status: 400,
        code: "INVALID_USER_REF",
      })
    }
    const source = parseSource(user.slice(0, separator))
    const links = await UserExternalIdentityRepository.findByExternalUserIds(this.pool, workspaceId, source, [
      user.slice(separator + 1),
    ])
    const userIds = [...new Set(links.map((link) => link.userId))]
    if (userIds.length === 0) throw new HttpError("User not found", { status: 404, code: "USER_NOT_FOUND" })
    if (userIds.length > 1) {
      throw new HttpError("External user id is linked in more than one team; pass the usr_ id", {
        status: 409,
        code: "AMBIGUOUS_USER_REF",
      })
    }
    return userIds[0]!
  }
}
