import { sql, type Querier } from "@threahq/backend-common"

/** Install states, stored as SHA-256 hashes so the table never holds a usable state. */
export const SlackOAuthStateRepository = {
  async insert(
    db: Querier,
    params: { id: string; tenantId: string; stateHash: string; linkToken: string | null; ttlSeconds: number }
  ) {
    await db.query(sql`
      INSERT INTO slack_oauth_states (id, tenant_id, state_hash, link_token, expires_at)
      VALUES (
        ${params.id}, ${params.tenantId}, ${params.stateHash}, ${params.linkToken},
        NOW() + make_interval(secs => ${params.ttlSeconds})
      )
    `)
  },

  async deleteExpired(db: Querier, tenantId: string): Promise<void> {
    await db.query(sql`DELETE FROM slack_oauth_states WHERE tenant_id = ${tenantId} AND expires_at < NOW()`)
  },

  /**
   * Marks the state used and clears its link token, answering the token it held (null for a plain install); null when
   * the state is unknown, expired or already used, so a state, and the link it carries, works exactly once.
   */
  async consume(db: Querier, tenantId: string, stateHash: string): Promise<{ linkToken: string | null } | null> {
    const result = await db.query<{ link_token: string | null }>(sql`
      UPDATE slack_oauth_states s SET consumed_at = NOW(), link_token = NULL
      FROM (
        SELECT id, link_token FROM slack_oauth_states
        WHERE tenant_id = ${tenantId} AND state_hash = ${stateHash} AND consumed_at IS NULL AND expires_at > NOW()
        FOR UPDATE
      ) used
      WHERE s.tenant_id = ${tenantId} AND s.id = used.id
      RETURNING used.link_token
    `)
    const row = result.rows[0]
    return row ? { linkToken: row.link_token } : null
  },
}
