import type { Querier } from "../../db"
import { sql } from "../../db"

export interface EnclaveRuntime {
  id: string
  instanceId: string
  keyId: string
  publicKey: Uint8Array
  registeredAt: Date
  lastSeenAt: Date
  revokedAt: Date | null
}

interface EnclaveRuntimeRow {
  id: string
  instance_id: string
  key_id: string
  public_key: Buffer
  registered_at: Date
  last_seen_at: Date
  revoked_at: Date | null
}

const COLUMNS = "id, instance_id, key_id, public_key, registered_at, last_seen_at, revoked_at"

function mapRow(row: EnclaveRuntimeRow): EnclaveRuntime {
  return {
    id: row.id,
    instanceId: row.instance_id,
    keyId: row.key_id,
    publicKey: new Uint8Array(row.public_key),
    registeredAt: row.registered_at,
    lastSeenAt: row.last_seen_at,
    revokedAt: row.revoked_at,
  }
}

export interface RegisterEnclaveKeyParams {
  id: string
  instanceId: string
  keyId: string
  publicKey: Uint8Array
}

export const EnclaveRuntimesRepository = {
  async registerKey(db: Querier, params: RegisterEnclaveKeyParams): Promise<EnclaveRuntime> {
    const publicKey = Buffer.from(params.publicKey)
    const result = await db.query<EnclaveRuntimeRow>(sql`
      INSERT INTO enclave_runtimes (id, instance_id, key_id, public_key)
      VALUES (${params.id}, ${params.instanceId}, ${params.keyId}, ${publicKey})
      ON CONFLICT (key_id) DO UPDATE
        SET last_seen_at = NOW(),
            revoked_at = NULL
      RETURNING ${sql.raw(COLUMNS)}
    `)
    return mapRow(result.rows[0]!)
  },

  async heartbeat(db: Querier, keyId: string): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE enclave_runtimes
      SET last_seen_at = NOW()
      WHERE key_id = ${keyId} AND revoked_at IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  },

  async listLive(db: Querier, stalenessMs: number): Promise<EnclaveRuntime[]> {
    const result = await db.query<EnclaveRuntimeRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM enclave_runtimes
      WHERE revoked_at IS NULL
        AND last_seen_at > NOW() - (${stalenessMs} * INTERVAL '1 millisecond')
      ORDER BY last_seen_at DESC
    `)
    return result.rows.map(mapRow)
  },

  async findByKeyId(db: Querier, keyId: string): Promise<EnclaveRuntime | null> {
    const result = await db.query<EnclaveRuntimeRow>(sql`
      SELECT ${sql.raw(COLUMNS)}
      FROM enclave_runtimes
      WHERE key_id = ${keyId} AND revoked_at IS NULL
      LIMIT 1
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async revoke(db: Querier, keyId: string): Promise<void> {
    await db.query(sql`
      UPDATE enclave_runtimes
      SET revoked_at = NOW()
      WHERE key_id = ${keyId} AND revoked_at IS NULL
    `)
  },
}
