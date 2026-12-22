import { randomBytes } from "crypto"
import type { Pool } from "pg"
import { withSystemScope, withTransaction, withWorkspaceScope, sql } from "../../db"
import { BotApiKeyRepository, type BotApiKeyRow } from "./bot-api-key-repository"
import { botApiKeyId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { HttpError, hashApiKey, splitKeyPrefix, verifyApiKey } from "@threahq/backend-common"
import type { NamedSample, WorkspacePermissionSlug } from "@threahq/types"
import { BOT_KEY_PREFIX, isApiKeyEligibleScope } from "@threahq/types"
import type { ApiVersion } from "./versions"
import {
  assertMintableBy,
  assertRescopableBy,
  sampleLiveKeys,
  type CallingKey,
  type UserApiKeyService,
} from "../user-api-keys"
import { BotChannelAccessRepository } from "../api-keys"
import { KeyTouchThrottle } from "../../lib/key-touch-throttle"

const KEY_BYTE_LENGTH = 32

const MAX_ACTIVE_KEYS_PER_BOT = 25

const NON_EXPIRING_KEY_MINTED_BOT_KEY_MAX_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

function validateScopes(scopes: WorkspacePermissionSlug[]): void {
  for (const scope of scopes) {
    if (!isApiKeyEligibleScope("bot", scope)) {
      throw new HttpError(`Invalid scope: ${scope}`, { status: 400, code: "INVALID_SCOPE" })
    }
  }

  if (scopes.length === 0) {
    throw new HttpError("At least one scope is required", { status: 400, code: "INVALID_SCOPE" })
  }
}

function assertWithinNonExpiringKeyCap(expiresAt: Date | null): void {
  const latest = Date.now() + NON_EXPIRING_KEY_MINTED_BOT_KEY_MAX_DAYS * DAY_MS
  if (expiresAt !== null && expiresAt.getTime() > latest) {
    throw new HttpError(
      `A bot key created with a non-expiring API key must expire within ${NON_EXPIRING_KEY_MINTED_BOT_KEY_MAX_DAYS} days`,
      { status: 400, code: "EXPIRY_TOO_LONG" }
    )
  }
}

function generateKeyValue(): string {
  return BOT_KEY_PREFIX + randomBytes(KEY_BYTE_LENGTH).toString("base64url")
}

export interface ValidatedBotApiKey {
  id: string
  workspaceId: string
  botId: string
  botOwnerUserId: string | null
  createdByKeyId: string | null
  name: string
  scopes: Set<string>
  apiVersion: ApiVersion | null
}

export class BotApiKeyService {
  private pool: Pool
  private mintingKeys: Pick<UserApiKeyService, "isMintingKeyLive">
  private lastUsedTouches = new KeyTouchThrottle()

  constructor(pool: Pool, mintingKeys: Pick<UserApiKeyService, "isMintingKeyLive">) {
    this.pool = pool
    this.mintingKeys = mintingKeys
  }

  async createKey(params: {
    workspaceId: string
    botId: string
    name: string
    scopes: WorkspacePermissionSlug[]
    expiresAt: Date | null
    apiVersion: ApiVersion | null
    callingKey: CallingKey | null
  }): Promise<{ row: BotApiKeyRow; value: string }> {
    validateScopes(params.scopes)
    if (params.callingKey) {
      assertMintableBy(params.callingKey, params.scopes, params.expiresAt)
      if (params.callingKey.expiresAt === null) assertWithinNonExpiringKeyCap(params.expiresAt)
    }

    const value = generateKeyValue()
    const keyHash = hashApiKey(value)
    const keyPrefix = splitKeyPrefix(value, BOT_KEY_PREFIX)

    const row = await withTransaction(this.pool, async (client) => {
      const { rows: botRows } = await client.query<{ id: string; archived_at: Date | null }>(sql`
        SELECT id, archived_at FROM bots
        WHERE id = ${params.botId} AND workspace_id = ${params.workspaceId}
        FOR UPDATE
      `)
      if (botRows.length === 0 || botRows[0].archived_at !== null) {
        throw new HttpError("Bot not found or archived", { status: 404, code: "NOT_FOUND" })
      }

      const { rows: lockedRows } = await client.query<{ id: string }>(sql`
        SELECT id
        FROM bot_api_keys
        WHERE workspace_id = ${params.workspaceId}
          AND bot_id = ${params.botId}
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())
        FOR UPDATE
      `)
      if (lockedRows.length >= MAX_ACTIVE_KEYS_PER_BOT) {
        throw new HttpError(`Maximum of ${MAX_ACTIVE_KEYS_PER_BOT} active API keys per bot`, {
          status: 400,
          code: "KEY_LIMIT_REACHED",
        })
      }

      return BotApiKeyRepository.insert(client, {
        id: botApiKeyId(),
        workspaceId: params.workspaceId,
        botId: params.botId,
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

  async archiveImpact(
    workspaceId: string,
    botId: string
  ): Promise<{ revokedKeys: NamedSample; channelStreamIds: string[] }> {
    const [keys, grants] = await Promise.all([
      BotApiKeyRepository.listByBot(this.pool, workspaceId, botId),
      BotChannelAccessRepository.listGrants(this.pool, workspaceId, botId),
    ])
    return {
      revokedKeys: sampleLiveKeys(keys),
      channelStreamIds: grants.map((grant) => grant.streamId),
    }
  }

  async listKeys(workspaceId: string, botId: string): Promise<BotApiKeyRow[]> {
    return BotApiKeyRepository.listByBot(this.pool, workspaceId, botId)
  }

  async updateScopes(params: {
    workspaceId: string
    botId: string
    keyId: string
    scopes: WorkspacePermissionSlug[]
    callingKey: CallingKey | null
  }): Promise<BotApiKeyRow> {
    validateScopes(params.scopes)
    if (params.callingKey) {
      const keys = await BotApiKeyRepository.listByBot(this.pool, params.workspaceId, params.botId)
      const existing = keys.find((key) => key.id === params.keyId && key.revokedAt === null)
      if (!existing) {
        throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
      }
      assertRescopableBy(params.callingKey, params.scopes, existing.expiresAt)
    }
    const row = await BotApiKeyRepository.updateScopesOwned(
      this.pool,
      params.workspaceId,
      params.botId,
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
    botId: string
    keyId: string
    apiVersion: ApiVersion | null
  }): Promise<BotApiKeyRow> {
    const row = await BotApiKeyRepository.updateApiVersionOwned(
      this.pool,
      params.workspaceId,
      params.botId,
      params.keyId,
      params.apiVersion
    )
    if (!row) {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    return row
  }

  async revokeKey(workspaceId: string, botId: string, keyId: string): Promise<void> {
    const result = await BotApiKeyRepository.revokeOwned(this.pool, workspaceId, botId, keyId)
    if (result === "not_found") {
      throw new HttpError("API key not found", { status: 404, code: "NOT_FOUND" })
    }
    if (result === "already_revoked") {
      throw new HttpError("API key already revoked", { status: 400, code: "ALREADY_REVOKED" })
    }
  }

  async validateKey(value: string): Promise<ValidatedBotApiKey | null> {
    if (!value.startsWith(BOT_KEY_PREFIX)) return null

    const candidates = await withSystemScope(() =>
      BotApiKeyRepository.findActiveByPrefix(this.pool, splitKeyPrefix(value, BOT_KEY_PREFIX))
    )
    if (candidates.length === 0) return null

    const match = candidates.find((k) => verifyApiKey(value, k))
    if (!match) return null
    if (
      match.createdByKeyId !== null &&
      !(await this.mintingKeys.isMintingKeyLive(match.workspaceId, match.createdByKeyId))
    ) {
      return null
    }

    if (this.lastUsedTouches.shouldTouch(`${match.workspaceId}:${match.id}`)) {
      withWorkspaceScope(match.workspaceId, () =>
        BotApiKeyRepository.touchLastUsed(this.pool, match.workspaceId, match.id)
      ).catch((err) => logger.warn({ err, keyId: match.id }, "API key last-used update failed"))
    }

    return {
      id: match.id,
      workspaceId: match.workspaceId,
      botId: match.botId,
      botOwnerUserId: match.botOwnerUserId,
      createdByKeyId: match.createdByKeyId,
      name: match.name,
      scopes: new Set(match.scopes),
      apiVersion: match.apiVersion as ApiVersion | null,
    }
  }
}
