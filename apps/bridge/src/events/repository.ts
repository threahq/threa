import { sql, type Querier } from "@threahq/backend-common"

export type SlackEventStatus = "received" | "delivered" | "skipped" | "dead"

export interface SlackEventRow {
  id: string
  tenantId: string
  eventId: string
  eventType: string
  /** The whole Events API envelope as received, NUL and lone surrogates removed. */
  payload: Record<string, unknown>
  status: SlackEventStatus
  lastError: string | null
  receivedAt: Date
  processedAt: Date | null
}

interface SlackEventDbRow {
  id: string
  tenant_id: string
  event_id: string
  event_type: string
  payload: Record<string, unknown>
  status: SlackEventStatus
  last_error: string | null
  received_at: Date
  processed_at: Date | null
}

function mapRow(row: SlackEventDbRow): SlackEventRow {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    eventId: row.event_id,
    eventType: row.event_type,
    payload: row.payload,
    status: row.status,
    lastError: row.last_error,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
  }
}

export const SlackEventRepository = {
  /** Stores a delivery once per Slack `event_id`; a redelivery returns the stored row's id with `inserted: false`. */
  async insertIfAbsent(
    db: Querier,
    params: { id: string; tenantId: string; eventId: string; eventType: string; payload: Record<string, unknown> }
  ): Promise<{ id: string; inserted: boolean }> {
    const inserted = await db.query<{ id: string }>(sql`
      INSERT INTO slack_events (id, tenant_id, event_id, event_type, payload)
      VALUES (${params.id}, ${params.tenantId}, ${params.eventId}, ${params.eventType}, ${JSON.stringify(params.payload)})
      ON CONFLICT (tenant_id, event_id) DO NOTHING
      RETURNING id
    `)
    if (inserted.rows[0]) return { id: inserted.rows[0].id, inserted: true }

    const existing = await db.query<{ id: string }>(sql`
      SELECT id FROM slack_events WHERE tenant_id = ${params.tenantId} AND event_id = ${params.eventId}
    `)
    return { id: existing.rows[0]!.id, inserted: false }
  },

  /**
   * Settles a received event: `delivered`, `skipped` (with why, in `last_error`) or `dead` (with the code and details).
   * A settled event is never settled again. Only a `dead` event keeps its payload, for whoever has to work out why:
   * the bridge holds message text no longer than it takes to hand it on or leave it out.
   */
  async settle(
    db: Querier,
    params: { tenantId: string; id: string; status: Exclude<SlackEventStatus, "received">; detail: string | null }
  ): Promise<void> {
    await db.query(sql`
      UPDATE slack_events
      SET status = ${params.status},
          last_error = ${params.detail},
          processed_at = NOW(),
          payload = CASE WHEN ${params.status} = 'dead' THEN payload ELSE '{}'::jsonb END
      WHERE tenant_id = ${params.tenantId} AND id = ${params.id} AND status = 'received'
    `)
  },

  async findById(db: Querier, tenantId: string, id: string): Promise<SlackEventRow | null> {
    const result = await db.query<SlackEventDbRow>(sql`
      SELECT id, tenant_id, event_id, event_type, payload, status, last_error, received_at, processed_at
      FROM slack_events
      WHERE tenant_id = ${tenantId} AND id = ${id}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },
}
