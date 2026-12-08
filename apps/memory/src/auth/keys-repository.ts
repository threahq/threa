import { sql, type Querier } from "@threahq/backend-common"

interface IntegrationKeyRow {
  id: string
  workspaceId: string
  source: string
  keyHash: string
}

interface PersonalKeyRow {
  id: string
  workspaceId: string
  userId: string
  keyHash: string
}

/** The one rule for who may mint or use a personal key, over `ingest_users iu`: not guest, not external, not deactivated. */
export const KEY_ELIGIBLE_USER = sql.raw("NOT iu.guest AND NOT iu.external AND iu.deactivated_at IS NULL")

export type PersonalKeyCreatedVia = "setup" | "device"

interface UserKeyStanding {
  source: string
  guest: boolean
  external: boolean
  deactivated: boolean
}

interface IntegrationKeyLookupRow {
  id: string
  workspace_id: string
  source: string
  key_hash: string
}

export const IntegrationKeyRepository = {
  async insert(
    db: Querier,
    params: { id: string; workspaceId: string; source: string; keyPrefix: string; keyHash: string }
  ): Promise<void> {
    await db.query(sql`
      INSERT INTO integration_keys (id, workspace_id, source, key_prefix, key_hash)
      VALUES (${params.id}, ${params.workspaceId}, ${params.source}, ${params.keyPrefix}, ${params.keyHash})
    `)
  },

  async findActiveByPrefix(db: Querier, prefix: string): Promise<IntegrationKeyRow[]> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- the key prefix discovers the workspace; key rows are never copied
    const result = await db.query<IntegrationKeyLookupRow>(sql`
      SELECT id, workspace_id, source, key_hash
      FROM integration_keys
      WHERE key_prefix = ${prefix} AND revoked_at IS NULL
    `)
    return result.rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      source: row.source,
      keyHash: row.key_hash,
    }))
  },

  /** Revokes the active key for (workspace, source); false when none was active. */
  async revokeActive(db: Querier, workspaceId: string, source: string): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE integration_keys SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId} AND source = ${source} AND revoked_at IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  },

  async touchLastUsed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE integration_keys SET last_used_at = NOW() WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
  },
}

interface PersonalKeyLookupRow {
  id: string
  workspace_id: string
  user_id: string
  key_hash: string
}

export const PersonalKeyRepository = {
  /** False when the user is not eligible to hold a key. */
  async insertForEligibleUser(
    db: Querier,
    params: {
      id: string
      workspaceId: string
      userId: string
      keyPrefix: string
      keyHash: string
      createdVia: PersonalKeyCreatedVia
      deviceAuthorizationId: string | null
      vouchedByKeyId: string | null
    }
  ): Promise<boolean> {
    const result = await db.query(sql`
      INSERT INTO personal_keys (
        id, workspace_id, user_id, key_prefix, key_hash, created_via, device_authorization_id, vouched_by_key_id
      )
      SELECT ${params.id}, ${params.workspaceId}, ${params.userId}, ${params.keyPrefix}, ${params.keyHash},
        ${params.createdVia}, ${params.deviceAuthorizationId}, ${params.vouchedByKeyId}
      FROM ingest_users iu
      WHERE iu.workspace_id = ${params.workspaceId} AND iu.user_id = ${params.userId} AND ${KEY_ELIGIBLE_USER}
    `)
    return (result.rowCount ?? 0) > 0
  },

  /** Only keys whose user is eligible right now, so a demoted user's key fails on the next request. */
  async findActiveByPrefix(db: Querier, prefix: string): Promise<PersonalKeyRow[]> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- the key prefix discovers the workspace; key rows are never copied
    const result = await db.query<PersonalKeyLookupRow>(sql`
      SELECT k.id, k.workspace_id, k.user_id, k.key_hash
      FROM personal_keys k
      JOIN ingest_users iu ON iu.workspace_id = k.workspace_id AND iu.user_id = k.user_id
      WHERE k.key_prefix = ${prefix} AND k.revoked_at IS NULL AND ${KEY_ELIGIBLE_USER}
    `)
    return result.rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      keyHash: row.key_hash,
    }))
  },

  async touchLastUsed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE personal_keys SET last_used_at = NOW() WHERE workspace_id = ${workspaceId} AND id = ${id}
    `)
  },

  async revoke(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(sql`
      UPDATE personal_keys SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId} AND id = ${id} AND revoked_at IS NULL
    `)
  },

  /** The `createdBefore` bound spares keys minted after the event that revokes. */
  async revokeForUsers(
    db: Querier,
    workspaceId: string,
    entries: Array<{ userId: string; createdBefore: string }>
  ): Promise<void> {
    if (entries.length === 0) return
    await db.query(sql`
      UPDATE personal_keys k
      SET revoked_at = NOW()
      FROM unnest(
        ${entries.map((entry) => entry.userId)}::text[],
        ${entries.map((entry) => entry.createdBefore)}::timestamptz[]
      ) AS r(user_id, created_before)
      WHERE k.workspace_id = ${workspaceId} AND k.user_id = r.user_id AND k.revoked_at IS NULL
        AND k.created_at < r.created_before
    `)
  },

  async revokeForIneligibleUsers(db: Querier, workspaceId: string, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return
    await db.query(sql`
      UPDATE personal_keys k
      SET revoked_at = NOW()
      FROM ingest_users iu
      WHERE k.workspace_id = ${workspaceId} AND k.user_id = ANY(${userIds}) AND k.revoked_at IS NULL
        AND iu.workspace_id = k.workspace_id AND iu.user_id = k.user_id AND NOT (${KEY_ELIGIBLE_USER})
    `)
  },

  /** Revokes the keys of every user ingested from `source` that were minted before `createdBefore`. */
  async revokeForSource(db: Querier, workspaceId: string, source: string, createdBefore: string): Promise<void> {
    await db.query(sql`
      UPDATE personal_keys k
      SET revoked_at = NOW()
      FROM ingest_users iu
      WHERE k.workspace_id = ${workspaceId} AND iu.workspace_id = k.workspace_id AND iu.user_id = k.user_id
        AND iu.source = ${source} AND k.revoked_at IS NULL AND k.created_at < ${createdBefore}
    `)
  },
}

export const IngestUserRepository = {
  async findStanding(db: Querier, workspaceId: string, userId: string): Promise<UserKeyStanding | null> {
    const result = await db.query<UserKeyStanding>(sql`
      SELECT source, guest, external, deactivated_at IS NOT NULL AS deactivated
      FROM ingest_users
      WHERE workspace_id = ${workspaceId} AND user_id = ${userId}
    `)
    return result.rows[0] ?? null
  },

  async isKeyEligible(db: Querier, workspaceId: string, userId: string): Promise<boolean> {
    const result = await db.query(sql`
      SELECT 1 FROM ingest_users iu
      WHERE iu.workspace_id = ${workspaceId} AND iu.user_id = ${userId} AND ${KEY_ELIGIBLE_USER}
    `)
    return (result.rowCount ?? 0) > 0
  },
}
