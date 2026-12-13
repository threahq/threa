import type { Querier } from "../../db"
import { sql } from "../../db"
import { streamE2eKeyWrapId } from "../../lib/id"
import { E2eKeyWrapRecipientKinds, StreamTypes, type E2eKeyWrapRecipientKind } from "@threahq/types"

interface StreamE2eKeyWrapRow {
  key_generation: number
  recipient_key_id: string
  recipient_kind: E2eKeyWrapRecipientKind
  wrap_enc_b64: string
  wrap_ct_b64: string
}

export interface StreamE2eKeyWrap {
  keyGeneration: number
  recipientKeyId: string
  recipientKind: E2eKeyWrapRecipientKind
  wrapEnc: string
  wrapCt: string
}

export interface InsertKeyWrapParams {
  workspaceId: string
  streamId: string
  keyGeneration: number
  recipientKeyId: string
  recipientKind: E2eKeyWrapRecipientKind
  wrapEnc: string
  wrapCt: string
}

function mapRow(row: StreamE2eKeyWrapRow): StreamE2eKeyWrap {
  return {
    keyGeneration: row.key_generation,
    recipientKeyId: row.recipient_key_id,
    recipientKind: row.recipient_kind,
    wrapEnc: row.wrap_enc_b64,
    wrapCt: row.wrap_ct_b64,
  }
}

export const StreamE2eKeyWrapsRepository = {
  async insertMany(
    db: Querier,
    wraps: InsertKeyWrapParams[]
  ): Promise<{ recipientKeyId: string; recipientKind: E2eKeyWrapRecipientKind }[]> {
    if (wraps.length === 0) return []
    const ids = wraps.map(() => streamE2eKeyWrapId())
    const result = await db.query<{ recipient_key_id: string; recipient_kind: E2eKeyWrapRecipientKind }>(sql`
      INSERT INTO stream_e2e_key_wraps (
        id, workspace_id, stream_id, key_generation,
        recipient_key_id, recipient_kind, wrap_enc, wrap_ct
      )
      SELECT id, workspace_id, stream_id, key_generation,
             recipient_key_id, recipient_kind,
             decode(wrap_enc_b64, 'base64'), decode(wrap_ct_b64, 'base64')
      FROM UNNEST(
        ${ids}::text[],
        ${wraps.map((w) => w.workspaceId)}::text[],
        ${wraps.map((w) => w.streamId)}::text[],
        ${wraps.map((w) => w.keyGeneration)}::int[],
        ${wraps.map((w) => w.recipientKeyId)}::text[],
        ${wraps.map((w) => w.recipientKind)}::text[],
        ${wraps.map((w) => w.wrapEnc)}::text[],
        ${wraps.map((w) => w.wrapCt)}::text[]
      ) AS t(id, workspace_id, stream_id, key_generation,
             recipient_key_id, recipient_kind, wrap_enc_b64, wrap_ct_b64)
      ON CONFLICT (workspace_id, stream_id, key_generation, recipient_key_id) DO NOTHING
      RETURNING recipient_key_id, recipient_kind
    `)
    return result.rows.map((row) => ({ recipientKeyId: row.recipient_key_id, recipientKind: row.recipient_kind }))
  },

  async listForStream(db: Querier, workspaceId: string, streamId: string): Promise<StreamE2eKeyWrap[]> {
    const result = await db.query<StreamE2eKeyWrapRow>(sql`
      SELECT key_generation, recipient_key_id, recipient_kind,
             encode(wrap_enc, 'base64') AS wrap_enc_b64,
             encode(wrap_ct, 'base64') AS wrap_ct_b64
      FROM stream_e2e_key_wraps
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      ORDER BY key_generation, recipient_kind
    `)
    return result.rows.map(mapRow)
  },

  async listGenerationsForRecipientKind(
    db: Querier,
    workspaceId: string,
    streamId: string,
    recipientKind: E2eKeyWrapRecipientKind
  ): Promise<number[]> {
    const result = await db.query<{ key_generation: number }>(sql`
      SELECT DISTINCT key_generation
      FROM stream_e2e_key_wraps
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
        AND recipient_kind = ${recipientKind}
      ORDER BY key_generation
    `)
    return result.rows.map((r) => r.key_generation)
  },

  async listRootsMissingBotWrap(
    db: Querier,
    params: { workspaceId: string; botId: string; keyIds: string[] }
  ): Promise<{ rootStreamId: string; ownerUserId: string }[]> {
    const result = await db.query<{ stream_id: string; owner_user_id: string }>(sql`
      SELECT DISTINCT e.stream_id, e.owner_user_id
      FROM e2e_stream_actors a
      JOIN e2e_streams e ON e.workspace_id = a.workspace_id AND e.stream_id = a.stream_id
      JOIN streams s ON s.id = a.stream_id AND s.workspace_id = a.workspace_id
      JOIN runtime_e2e_keys k ON k.workspace_id = a.workspace_id AND k.key_id = ANY(${params.keyIds}::text[])
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.kind = 'bot'
        AND a.actor_id = ${params.botId}
        AND s.type = ${StreamTypes.SCRATCHPAD}
        AND s.archived_at IS NULL
        AND (k.stream_id IS NULL OR k.stream_id = a.stream_id)
        AND NOT EXISTS (
          SELECT 1 FROM stream_e2e_key_wraps w
          WHERE w.workspace_id = a.workspace_id
            AND w.stream_id = a.stream_id
            AND w.recipient_kind = ${E2eKeyWrapRecipientKinds.BOT}
            AND w.recipient_key_id = k.key_id
            AND w.key_generation = e.current_key_generation
        )
      ORDER BY e.stream_id
    `)
    return result.rows.map((row) => ({ rootStreamId: row.stream_id, ownerUserId: row.owner_user_id }))
  },

  async deleteWrapsExclusiveToBot(
    db: Querier,
    params: { workspaceId: string; streamId: string; botId: string }
  ): Promise<number> {
    const result = await db.query(sql`
      DELETE FROM stream_e2e_key_wraps w
      WHERE w.workspace_id = ${params.workspaceId}
        AND w.stream_id = ${params.streamId}
        AND w.recipient_kind = ${E2eKeyWrapRecipientKinds.BOT}
        AND EXISTS (
          SELECT 1 FROM runtime_e2e_key_holders h
          WHERE h.workspace_id = w.workspace_id AND h.bot_id = ${params.botId} AND h.key_id = w.recipient_key_id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM runtime_e2e_key_holders h
          JOIN e2e_stream_actors a
            ON a.workspace_id = h.workspace_id AND a.stream_id = ${params.streamId}
            AND a.kind = 'bot' AND a.actor_id = h.bot_id
          WHERE h.workspace_id = w.workspace_id AND h.key_id = w.recipient_key_id
        )
    `)
    return result.rowCount ?? 0
  },
}
