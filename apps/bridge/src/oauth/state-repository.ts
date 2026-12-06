import { sql, type Querier } from "@threahq/backend-common"

/** Install states, stored as SHA-256 hashes so the table never holds a usable state. */
export const SlackOAuthStateRepository = {
  async insert(db: Querier, params: { id: string; tenantId: string; stateHash: string; ttlSeconds: number }) {
    await db.query(sql`
      INSERT INTO slack_oauth_states (id, tenant_id, state_hash, expires_at)
      VALUES (${params.id}, ${params.tenantId}, ${params.stateHash}, NOW() + make_interval(secs => ${params.ttlSeconds}))
    `)
  },

  async deleteExpired(db: Querier, tenantId: string): Promise<void> {
    await db.query(sql`DELETE FROM slack_oauth_states WHERE tenant_id = ${tenantId} AND expires_at < NOW()`)
  },

  /** Marks the state used; false when it is unknown, expired or already used, so a state works exactly once. */
  async consume(db: Querier, tenantId: string, stateHash: string): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE slack_oauth_states SET consumed_at = NOW()
      WHERE tenant_id = ${tenantId} AND state_hash = ${stateHash} AND consumed_at IS NULL AND expires_at > NOW()
      RETURNING id
    `)
    return result.rows.length > 0
  },
}
