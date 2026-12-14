import { sql } from "../../db"
import type { Querier } from "../../db"
import type { ApiVersion } from "./versions"

export interface BotApiKeyRow {
  id: string
  workspaceId: string
  botId: string
  name: string
  keyHash: string
  keyPrefix: string
  scopes: string[]
  apiVersion: string | null
  lastUsedAt: Date | null
  expiresAt: Date | null
  revokedAt: Date | null
  createdAt: Date
}

const SELECT_FIELDS = `
  id, workspace_id, bot_id, name, key_hash, key_prefix, scopes,
  api_version, last_used_at, expires_at, revoked_at, created_at
`

function mapRow(row: Record<string, unknown>): BotApiKeyRow {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    botId: row.bot_id as string,
    name: row.name as string,
    keyHash: row.key_hash as string,
    keyPrefix: row.key_prefix as string,
    scopes: row.scopes as string[],
    apiVersion: row.api_version as string | null,
    lastUsedAt: row.last_used_at as Date | null,
    expiresAt: row.expires_at as Date | null,
    revokedAt: row.revoked_at as Date | null,
    createdAt: row.created_at as Date,
  }
}

export const BotApiKeyRepository = {
  async insert(
    db: Querier,
    params: {
      id: string
      workspaceId: string
      botId: string
      name: string
      keyHash: string
      keyPrefix: string
      scopes: string[]
      apiVersion: ApiVersion | null
      expiresAt: Date | null
      createdByKeyId: string | null
    }
  ): Promise<BotApiKeyRow> {
    const result = await db.query<Record<string, unknown>>(sql`
      INSERT INTO bot_api_keys (
        id, workspace_id, bot_id, name, key_hash, key_prefix, scopes, api_version, expires_at, created_by_key_id
      )
      VALUES (
        ${params.id}, ${params.workspaceId}, ${params.botId}, ${params.name},
        ${params.keyHash}, ${params.keyPrefix}, ${params.scopes}, ${params.apiVersion}, ${params.expiresAt},
        ${params.createdByKeyId}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRow(result.rows[0])
  },

  async listByBot(db: Querier, workspaceId: string, botId: string): Promise<BotApiKeyRow[]> {
    const result = await db.query<Record<string, unknown>>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM bot_api_keys
      WHERE workspace_id = ${workspaceId} AND bot_id = ${botId}
      ORDER BY created_at DESC
    `)
    return result.rows.map(mapRow)
  },

  async findActiveByPrefix(
    db: Querier,
    prefix: string
  ): Promise<Array<BotApiKeyRow & { botOwnerUserId: string | null; createdByKeyId: string | null }>> {
    const result = await db.query<Record<string, unknown>>(sql`
      -- threa:cross-workspace bot_api_keys -- the API key prefix discovers the workspace; key rows are never copied
      SELECT ${sql.raw(SELECT_FIELDS)}, created_by_key_id,
        (
          SELECT bots.owner_user_id FROM bots
          WHERE bots.id = bot_api_keys.bot_id AND bots.workspace_id = bot_api_keys.workspace_id
        ) AS bot_owner_user_id
      FROM bot_api_keys
      WHERE key_prefix = ${prefix}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
    `)
    return result.rows.map((row) => ({
      ...mapRow(row),
      botOwnerUserId: row.bot_owner_user_id as string | null,
      createdByKeyId: row.created_by_key_id as string | null,
    }))
  },

  async updateScopesOwned(
    db: Querier,
    workspaceId: string,
    botId: string,
    id: string,
    scopes: string[]
  ): Promise<BotApiKeyRow | null> {
    const result = await db.query<Record<string, unknown>>(sql`
      UPDATE bot_api_keys
      SET scopes = ${scopes}
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND bot_id = ${botId} AND revoked_at IS NULL
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async updateApiVersionOwned(
    db: Querier,
    workspaceId: string,
    botId: string,
    id: string,
    apiVersion: ApiVersion | null
  ): Promise<BotApiKeyRow | null> {
    const result = await db.query<Record<string, unknown>>(sql`
      UPDATE bot_api_keys
      SET api_version = ${apiVersion}
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND bot_id = ${botId} AND revoked_at IS NULL
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async revokeOwned(
    db: Querier,
    workspaceId: string,
    botId: string,
    id: string
  ): Promise<"ok" | "not_found" | "already_revoked"> {
    const result = await db.query(sql`
      UPDATE bot_api_keys
      SET revoked_at = NOW()
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND bot_id = ${botId} AND revoked_at IS NULL
    `)
    if ((result.rowCount ?? 0) > 0) return "ok"

    const exists = await db.query(sql`
      SELECT 1 FROM bot_api_keys WHERE id = ${id} AND workspace_id = ${workspaceId} AND bot_id = ${botId}
    `)
    return exists.rowCount === 0 ? "not_found" : "already_revoked"
  },

  async revokeAllByBot(db: Querier, workspaceId: string, botId: string): Promise<number> {
    const result = await db.query(sql`
      UPDATE bot_api_keys
      SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId} AND bot_id = ${botId} AND revoked_at IS NULL
    `)
    return result.rowCount ?? 0
  },

  async touchLastUsed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE bot_api_keys SET last_used_at = NOW() WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },
}
