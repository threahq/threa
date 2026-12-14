import { sql } from "../../db"
import type { Querier } from "../../db"
import type { ApiVersion } from "../public-api"

export interface UserApiKeyRow {
  id: string
  workspaceId: string
  userId: string
  name: string
  keyHash: string
  keyPrefix: string
  scopes: string[]
  apiVersion: string | null
  lastUsedAt: Date | null
  expiresAt: Date | null
  revokedAt: Date | null
  createdAt: Date
  createdByKeyId: string | null
}

const SELECT_FIELDS = `
  id, workspace_id, user_id, name, key_hash, key_prefix, scopes,
  api_version, last_used_at, expires_at, revoked_at, created_at, created_by_key_id
`

const LIVE_KEY = "revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW())"

function mapRow(row: Record<string, unknown>): UserApiKeyRow {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    userId: row.user_id as string,
    name: row.name as string,
    keyHash: row.key_hash as string,
    keyPrefix: row.key_prefix as string,
    scopes: row.scopes as string[],
    apiVersion: row.api_version as string | null,
    lastUsedAt: row.last_used_at as Date | null,
    expiresAt: row.expires_at as Date | null,
    revokedAt: row.revoked_at as Date | null,
    createdAt: row.created_at as Date,
    createdByKeyId: row.created_by_key_id as string | null,
  }
}

export const UserApiKeyRepository = {
  async insert(
    db: Querier,
    params: {
      id: string
      workspaceId: string
      userId: string
      name: string
      keyHash: string
      keyPrefix: string
      scopes: string[]
      apiVersion: ApiVersion | null
      expiresAt: Date | null
      createdByKeyId: string | null
    }
  ): Promise<UserApiKeyRow> {
    const result = await db.query<Record<string, unknown>>(sql`
      INSERT INTO user_api_keys (
        id, workspace_id, user_id, name, key_hash, key_prefix, scopes, api_version, expires_at, created_by_key_id
      )
      VALUES (
        ${params.id}, ${params.workspaceId}, ${params.userId}, ${params.name},
        ${params.keyHash}, ${params.keyPrefix}, ${params.scopes}, ${params.apiVersion}, ${params.expiresAt},
        ${params.createdByKeyId}
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRow(result.rows[0])
  },

  async listByUser(db: Querier, workspaceId: string, userId: string): Promise<UserApiKeyRow[]> {
    const result = await db.query<Record<string, unknown>>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM user_api_keys
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId}
      ORDER BY created_at DESC
    `)
    return result.rows.map(mapRow)
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<UserApiKeyRow | null> {
    const result = await db.query<Record<string, unknown>>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM user_api_keys
      WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async isSelfOrDescendant(
    db: Querier,
    workspaceId: string,
    userId: string,
    ancestorId: string,
    id: string
  ): Promise<boolean> {
    const result = await db.query(sql`
      WITH RECURSIVE tree AS (
        SELECT id
        FROM user_api_keys
        WHERE id = ${ancestorId} AND workspace_id = ${workspaceId} AND user_id = ${userId}
        UNION
        SELECT child.id
        FROM user_api_keys child
        JOIN tree ON child.created_by_key_id = tree.id
        WHERE child.workspace_id = ${workspaceId} AND child.user_id = ${userId}
      )
      SELECT 1 FROM tree WHERE id = ${id}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async findActiveByPrefix(db: Querier, prefix: string): Promise<UserApiKeyRow[]> {
    const result = await db.query<Record<string, unknown>>(sql`
      -- threa:cross-workspace user_api_keys -- the API key prefix discovers the workspace; key rows are never copied
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM user_api_keys
      WHERE key_prefix = ${prefix} AND ${sql.raw(LIVE_KEY)}
    `)
    return result.rows.map(mapRow)
  },

  async findLiveById(db: Querier, workspaceId: string, id: string): Promise<UserApiKeyRow | null> {
    const result = await db.query<Record<string, unknown>>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM user_api_keys
      WHERE id = ${id} AND workspace_id = ${workspaceId} AND ${sql.raw(LIVE_KEY)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async lockUnrevokedByUser(db: Querier, workspaceId: string, userId: string): Promise<string[]> {
    const result = await db.query<{ id: string }>(sql`
      SELECT id
      FROM user_api_keys
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND revoked_at IS NULL
      FOR UPDATE
    `)
    return result.rows.map((row) => row.id)
  },

  async updateOwned(
    db: Querier,
    params: {
      workspaceId: string
      userId: string
      id: string
      scopes?: string[]
      apiVersion?: ApiVersion | null
    }
  ): Promise<UserApiKeyRow | null> {
    const result = await db.query<Record<string, unknown>>(sql`
      UPDATE user_api_keys
      SET scopes = COALESCE(${params.scopes ?? null}::text[], scopes),
          api_version = CASE WHEN ${params.apiVersion !== undefined} THEN ${params.apiVersion ?? null}::text
                             ELSE api_version END
      WHERE id = ${params.id} AND workspace_id = ${params.workspaceId} AND user_id = ${params.userId}
        AND revoked_at IS NULL
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async revokeOwnedWithDescendants(
    db: Querier,
    workspaceId: string,
    userId: string,
    id: string
  ): Promise<"ok" | "not_found" | "already_revoked"> {
    const result = await db.query(sql`
      WITH RECURSIVE root AS (
        SELECT id
        FROM user_api_keys
        WHERE id = ${id} AND workspace_id = ${workspaceId} AND user_id = ${userId} AND revoked_at IS NULL
      ),
      tree AS (
        SELECT id FROM root
        UNION
        SELECT child.id
        FROM user_api_keys child
        JOIN tree ON child.created_by_key_id = tree.id
        WHERE child.workspace_id = ${workspaceId} AND child.user_id = ${userId}
      ),
      revoked_bot_keys AS (
        UPDATE bot_api_keys
        SET revoked_at = NOW()
        WHERE workspace_id = ${workspaceId} AND revoked_at IS NULL AND created_by_key_id IN (SELECT id FROM tree)
      ),
      revoked_webhooks AS (
        UPDATE incoming_webhooks
        SET revoked_at = NOW()
        WHERE workspace_id = ${workspaceId} AND revoked_at IS NULL AND created_by_key_id IN (SELECT id FROM tree)
      )
      UPDATE user_api_keys
      SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId} AND revoked_at IS NULL AND id IN (SELECT id FROM tree)
    `)
    if ((result.rowCount ?? 0) > 0) return "ok"

    const exists = await db.query(sql`
      SELECT 1 FROM user_api_keys WHERE id = ${id} AND workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return exists.rowCount === 0 ? "not_found" : "already_revoked"
  },

  async revokeAllByUser(db: Querier, workspaceId: string, userId: string): Promise<number> {
    const result = await db.query(sql`
      UPDATE user_api_keys
      SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId} AND revoked_at IS NULL
    `)
    return result.rowCount ?? 0
  },

  async touchLastUsed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE user_api_keys SET last_used_at = NOW() WHERE id = ${id} AND workspace_id = ${workspaceId}
    `)
  },
}
