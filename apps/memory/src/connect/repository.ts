import { sql, type Querier } from "@threahq/backend-common"
import { KEY_ELIGIBLE_USER } from "../auth/keys-repository"

export const DEVICE_AUTHORIZATION_STATUSES = ["pending", "vouched", "approved", "claimed", "denied"] as const
export type DeviceAuthorizationStatus = (typeof DEVICE_AUTHORIZATION_STATUSES)[number]

export interface ConfirmableGrant {
  userCode: string
  requestedHost: string | null
}

export interface PolledGrant {
  id: string
  status: DeviceAuthorizationStatus
  expired: boolean
  /** The poll came sooner than the interval allows; the stored interval has grown by `slowDownSeconds`. */
  early: boolean
  workspaceId: string | null
  userId: string | null
  vouchedByKeyId: string | null
}

interface PolledGrantRow {
  id: string
  status: string
  expired: boolean
  early: boolean
  workspace_id: string | null
  user_id: string | null
  vouched_by_key_id: string | null
}

function parseStatus(status: string): DeviceAuthorizationStatus {
  if (!(DEVICE_AUTHORIZATION_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Unknown device authorization status: ${status}`)
  }
  return status as DeviceAuthorizationStatus
}

/**
 * Every row is reached through the hash of a secret or the pending user code, never a workspace: the workspace is
 * unknown until the vouch. Each state change is one conditional UPDATE that pins the row and its `from` status and
 * returns the row only when it moved (INV-20). `now` is the service's clock, so every expiry compares against one time.
 */
export const DeviceAuthorizationRepository = {
  async purgeExpired(db: Querier, now: Date): Promise<void> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; rows carry no workspace until vouched
    await db.query(sql`DELETE FROM device_authorizations WHERE expires_at < ${now}`)
  },

  /** False when the user code collides with another pending grant (the caller mints a new one). */
  async insert(
    db: Querier,
    row: {
      id: string
      deviceCodeHash: string
      userCode: string
      clientId: string
      requestedHost: string | null
      intervalSeconds: number
      expiresAt: Date
      now: Date
    }
  ): Promise<boolean> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; rows carry no workspace until vouched
    const result = await db.query(sql`
      INSERT INTO device_authorizations (
        id, device_code_hash, user_code, client_id, requested_host, interval_seconds, created_at, expires_at
      )
      VALUES (
        ${row.id}, ${row.deviceCodeHash}, ${row.userCode}, ${row.clientId}, ${row.requestedHost},
        ${row.intervalSeconds}, ${row.now}, ${row.expiresAt}
      )
      ON CONFLICT DO NOTHING
    `)
    return (result.rowCount ?? 0) > 0
  },

  /** A pending grant no browser has confirmed yet. */
  async findConfirmable(db: Querier, userCode: string, now: Date): Promise<ConfirmableGrant | null> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; rows carry no workspace until vouched
    const result = await db.query<{ user_code: string; requested_host: string | null }>(sql`
      SELECT user_code, requested_host
      FROM device_authorizations
      WHERE user_code = ${userCode} AND status = 'pending' AND browser_binding_hash IS NULL AND expires_at > ${now}
    `)
    const row = result.rows[0]
    return row ? { userCode: row.user_code, requestedHost: row.requested_host } : null
  },

  /** Binds the grant to the confirming browser and stores its sign-in link; once per grant. */
  async confirm(
    db: Querier,
    params: { userCode: string; linkTokenHash: string; browserBindingHash: string; now: Date }
  ): Promise<{ id: string; expiresAt: Date } | null> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; rows carry no workspace until vouched
    const result = await db.query<{ id: string; expires_at: Date }>(sql`
      UPDATE device_authorizations
      SET link_token_hash = ${params.linkTokenHash}, browser_binding_hash = ${params.browserBindingHash}
      WHERE user_code = ${params.userCode} AND status = 'pending' AND browser_binding_hash IS NULL
        AND expires_at > ${params.now}
      RETURNING id, expires_at
    `)
    const row = result.rows[0]
    return row ? { id: row.id, expiresAt: row.expires_at } : null
  },

  /**
   * pending → vouched for a user who may hold a key. The link is spent here: its hash is cleared, so a replayed vouch
   * finds nothing.
   */
  async vouch(
    db: Querier,
    params: {
      linkTokenHash: string
      workspaceId: string
      userId: string
      vouchedByKeyId: string
      finishNonceHash: string
      now: Date
    }
  ): Promise<boolean> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- found by the link hash; the workspace is written here
    const result = await db.query(sql`
      UPDATE device_authorizations da
      SET status = 'vouched', link_token_hash = NULL, finish_nonce_hash = ${params.finishNonceHash},
          workspace_id = ${params.workspaceId}, user_id = ${params.userId},
          vouched_by_key_id = ${params.vouchedByKeyId}, vouched_at = ${params.now}
      FROM ingest_users iu
      WHERE da.link_token_hash = ${params.linkTokenHash} AND da.status = 'pending' AND da.expires_at > ${params.now}
        AND iu.workspace_id = ${params.workspaceId} AND iu.user_id = ${params.userId} AND ${KEY_ELIGIBLE_USER}
      RETURNING da.id
    `)
    return (result.rowCount ?? 0) > 0
  },

  /**
   * vouched → approved when the browser that confirmed (one of its bindings) brings the nonce the vouch minted;
   * vouched → denied when any other browser, or one with no binding, brings it. The nonce is spent either way, so a
   * link forwarded out of the confirming browser can never finish there after.
   */
  async finish(
    db: Querier,
    params: { finishNonceHash: string; browserBindingHashes: string[]; now: Date }
  ): Promise<{ id: string; status: DeviceAuthorizationStatus } | null> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; found by the finish nonce hash
    const result = await db.query<{ id: string; status: string }>(sql`
      UPDATE device_authorizations
      SET status = CASE WHEN browser_binding_hash = ANY(${params.browserBindingHashes}::text[])
            THEN 'approved' ELSE 'denied' END,
          approved_at = CASE WHEN browser_binding_hash = ANY(${params.browserBindingHashes}::text[])
            THEN ${params.now}::timestamptz END,
          finish_nonce_hash = NULL
      WHERE finish_nonce_hash = ${params.finishNonceHash} AND status = 'vouched' AND expires_at > ${params.now}
      RETURNING id, status
    `)
    const row = result.rows[0]
    return row ? { id: row.id, status: parseStatus(row.status) } : null
  },

  /**
   * Records a token poll and reports whether it came early, from the row as it stood before this poll. The sub-select
   * locks the row, so two concurrent polls are judged one after the other.
   */
  async recordPoll(
    db: Querier,
    params: { deviceCodeHash: string; clientId: string; slowDownSeconds: number; now: Date }
  ): Promise<PolledGrant | null> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; found by the device code hash
    const result = await db.query<PolledGrantRow>(sql`
      UPDATE device_authorizations da
      SET last_polled_at = ${params.now},
          interval_seconds = da.interval_seconds + CASE WHEN prev.early THEN ${params.slowDownSeconds}::int ELSE 0 END
      FROM (
        SELECT id,
          (last_polled_at IS NOT NULL AND last_polled_at + interval_seconds * INTERVAL '1 second' > ${params.now})
            AS early
        FROM device_authorizations
        WHERE device_code_hash = ${params.deviceCodeHash} AND client_id = ${params.clientId}
        FOR UPDATE
      ) prev
      WHERE da.id = prev.id
      RETURNING da.id, da.status, da.expires_at <= ${params.now} AS expired, prev.early,
        da.workspace_id, da.user_id, da.vouched_by_key_id
    `)
    const row = result.rows[0]
    if (!row) return null
    return {
      id: row.id,
      status: parseStatus(row.status),
      expired: row.expired,
      early: row.early,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      vouchedByKeyId: row.vouched_by_key_id,
    }
  },

  /** pending → denied when the integration refuses the person who signed in; the link is spent as a vouch spends it. */
  async refuse(db: Querier, params: { linkTokenHash: string; now: Date }): Promise<void> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; found by the link hash
    await db.query(sql`
      UPDATE device_authorizations
      SET status = 'denied', link_token_hash = NULL
      WHERE link_token_hash = ${params.linkTokenHash} AND status = 'pending' AND expires_at > ${params.now}
    `)
  },

  /** approved → claimed. Runs in the transaction that mints the key, so a lost race mints nothing. */
  async claim(db: Querier, id: string, now: Date): Promise<boolean> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; found by primary key
    const result = await db.query(sql`
      UPDATE device_authorizations
      SET status = 'claimed', claimed_at = ${now}
      WHERE id = ${id} AND status = 'approved' AND expires_at > ${now}
      RETURNING id
    `)
    return (result.rowCount ?? 0) > 0
  },

  /** approved → denied, for a user who stopped being eligible between the vouch and the claim. */
  async deny(db: Querier, id: string): Promise<void> {
    // eslint-disable-next-line threa/workspace-scoped-sql -- global auth-flow table; found by primary key
    await db.query(sql`UPDATE device_authorizations SET status = 'denied' WHERE id = ${id} AND status = 'approved'`)
  },
}
