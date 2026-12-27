import type { Querier } from "../../db"
import { sql } from "../../db"

export interface KdfParams {
  algorithm: "argon2id"
  m: number
  t: number
  p: number
  version: number
}

export type E2eKeySlotKind = NewUserE2eKeySlot["kind"]

interface UserE2eKeyRow {
  id: string
  user_id: string
  workspace_id: string
  key_id: string
  public_key: Buffer
  created_at: Date
  revoked_at: Date | null
}

export interface UserE2eKey {
  id: string
  userId: string
  workspaceId: string
  keyId: string
  publicKey: Buffer
  createdAt: Date
  revokedAt: Date | null
}

export interface InsertUserE2eKeyParams {
  id: string
  userId: string
  workspaceId: string
  keyId: string
  publicKey: Buffer
}

interface UserE2eKeySlotRow {
  id: string
  workspace_id: string
  user_id: string
  key_id: string
  kind: E2eKeySlotKind
  wrapped_private: Buffer
  label: string | null
  credential_id: string | null
  prf_salt: Buffer | null
  kdf_salt: Buffer | null
  kdf_params: KdfParams | null
  created_at: Date
}

export interface UserE2eKeySlot {
  id: string
  workspaceId: string
  userId: string
  keyId: string
  kind: E2eKeySlotKind
  wrappedPrivate: Buffer
  label: string | null
  credentialId: string | null
  prfSalt: Buffer | null
  kdfSalt: Buffer | null
  kdfParams: KdfParams | null
  createdAt: Date
}

export type NewUserE2eKeySlot =
  | { kind: "passkey"; wrappedPrivate: Buffer; credentialId: string; prfSalt: Buffer; label: string }
  | { kind: "passphrase"; wrappedPrivate: Buffer; kdfSalt: Buffer; kdfParams: KdfParams }
  | { kind: "recovery"; wrappedPrivate: Buffer; kdfSalt: Buffer }

export interface InsertUserE2eKeySlotParams {
  id: string
  workspaceId: string
  userId: string
  keyId: string
  slot: NewUserE2eKeySlot
}

const KEY_COLUMNS = "id, user_id, workspace_id, key_id, public_key, created_at, revoked_at"

const SLOT_COLUMNS =
  "id, workspace_id, user_id, key_id, kind, wrapped_private, label, credential_id, prf_salt, kdf_salt, kdf_params, created_at"

function mapKeyRow(row: UserE2eKeyRow): UserE2eKey {
  return {
    id: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    keyId: row.key_id,
    publicKey: row.public_key,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }
}

function mapSlotRow(row: UserE2eKeySlotRow): UserE2eKeySlot {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    keyId: row.key_id,
    kind: row.kind,
    wrappedPrivate: row.wrapped_private,
    label: row.label,
    credentialId: row.credential_id,
    prfSalt: row.prf_salt,
    kdfSalt: row.kdf_salt,
    kdfParams: row.kdf_params,
    createdAt: row.created_at,
  }
}

export const UserE2eKeysRepository = {
  async getActiveByUser(db: Querier, workspaceId: string, userId: string): Promise<UserE2eKey | null> {
    const result = await db.query<UserE2eKeyRow>(sql`
      SELECT ${sql.raw(KEY_COLUMNS)}
      FROM user_e2e_keys
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND revoked_at IS NULL
      LIMIT 1
    `)
    return result.rows[0] ? mapKeyRow(result.rows[0]) : null
  },

  async getByKeyId(db: Querier, workspaceId: string, keyId: string): Promise<UserE2eKey | null> {
    const result = await db.query<UserE2eKeyRow>(sql`
      SELECT ${sql.raw(KEY_COLUMNS)}
      FROM user_e2e_keys
      WHERE workspace_id = ${workspaceId}
        AND key_id = ${keyId}
      LIMIT 1
    `)
    return result.rows[0] ? mapKeyRow(result.rows[0]) : null
  },

  async insert(db: Querier, params: InsertUserE2eKeyParams): Promise<UserE2eKey> {
    const result = await db.query<UserE2eKeyRow>(sql`
      INSERT INTO user_e2e_keys (id, user_id, workspace_id, key_id, public_key)
      VALUES (${params.id}, ${params.userId}, ${params.workspaceId}, ${params.keyId}, ${params.publicKey})
      RETURNING ${sql.raw(KEY_COLUMNS)}
    `)
    return mapKeyRow(result.rows[0]!)
  },

  async revokeActive(db: Querier, workspaceId: string, userId: string): Promise<number> {
    const result = await db.query(sql`
      UPDATE user_e2e_keys
      SET revoked_at = NOW()
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND revoked_at IS NULL
    `)
    return result.rowCount ?? 0
  },

  async listSlots(db: Querier, workspaceId: string, keyId: string): Promise<UserE2eKeySlot[]> {
    const result = await db.query<UserE2eKeySlotRow>(sql`
      SELECT ${sql.raw(SLOT_COLUMNS)}
      FROM user_e2e_key_slots
      WHERE workspace_id = ${workspaceId}
        AND key_id = ${keyId}
      ORDER BY CASE kind WHEN 'passkey' THEN 0 WHEN 'passphrase' THEN 1 ELSE 2 END, created_at, id
    `)
    return result.rows.map(mapSlotRow)
  },

  async insertSlot(db: Querier, params: InsertUserE2eKeySlotParams): Promise<UserE2eKeySlot> {
    const { slot } = params
    const label = slot.kind === "passkey" ? slot.label : null
    const credentialId = slot.kind === "passkey" ? slot.credentialId : null
    const prfSalt = slot.kind === "passkey" ? slot.prfSalt : null
    const kdfSalt = slot.kind === "passkey" ? null : slot.kdfSalt
    const kdfParams = slot.kind === "passphrase" ? JSON.stringify(slot.kdfParams) : null
    const result = await db.query<UserE2eKeySlotRow>(sql`
      INSERT INTO user_e2e_key_slots (
        id, workspace_id, user_id, key_id, kind,
        wrapped_private, label, credential_id, prf_salt, kdf_salt, kdf_params
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.userId},
        ${params.keyId},
        ${slot.kind},
        ${slot.wrappedPrivate},
        ${label},
        ${credentialId},
        ${prfSalt},
        ${kdfSalt},
        ${kdfParams}::jsonb
      )
      RETURNING ${sql.raw(SLOT_COLUMNS)}
    `)
    return mapSlotRow(result.rows[0]!)
  },

  async deleteSlot(db: Querier, workspaceId: string, keyId: string, slotId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM user_e2e_key_slots
      WHERE workspace_id = ${workspaceId}
        AND key_id = ${keyId}
        AND id = ${slotId}
    `)
  },

  async deleteSlotsOfKind(db: Querier, workspaceId: string, keyId: string, kind: E2eKeySlotKind): Promise<void> {
    await db.query(sql`
      DELETE FROM user_e2e_key_slots
      WHERE workspace_id = ${workspaceId}
        AND key_id = ${keyId}
        AND kind = ${kind}
    `)
  },
}
