import type { Pool } from "pg"
import { logger, sql, withTransaction, type Querier } from "@threahq/backend-common"
import type { IngestOp } from "@threahq/types"
import { bridgeClockVersion } from "../normalize/ops"
import type { ChannelAllowlist } from "../slack/allowlist"
import type { PlanDelivery } from "../target/deliver"

/** How long memory keeps a conversation taken off the allowlist hidden before its data is deleted: the undo window. */
export const CHANNEL_REMOVAL_DELAY_MS = 24 * 60 * 60 * 1000

export interface ChannelRemoval {
  channelId: string
  purgeAfter: Date
}

export const ChannelRemovalRepository = {
  /** Every conversation the mirror holds, whatever its kind: memory has a container for each. */
  async listMirroredChannelIds(db: Querier, tenantId: string): Promise<string[]> {
    const result = await db.query<{ channel_id: string }>(sql`
      SELECT channel_id FROM slack_channels WHERE tenant_id = ${tenantId} ORDER BY channel_id
    `)
    return result.rows.map((row) => row.channel_id)
  },

  /** Marks each conversation for removal; one already marked keeps its due time. Answers the newly marked ones. */
  async mark(db: Querier, tenantId: string, channelIds: string[], purgeAfter: Date): Promise<string[]> {
    if (channelIds.length === 0) return []
    const result = await db.query<{ channel_id: string }>(sql`
      INSERT INTO slack_channel_removals (tenant_id, channel_id, purge_after)
      SELECT ${tenantId}, c.channel_id, ${purgeAfter}
      FROM unnest(${channelIds}::text[]) AS c(channel_id)
      ON CONFLICT (tenant_id, channel_id) DO NOTHING
      RETURNING channel_id
    `)
    return result.rows.map((row) => row.channel_id)
  },

  async list(db: Querier, tenantId: string): Promise<ChannelRemoval[]> {
    const result = await db.query<{ channel_id: string; purge_after: Date }>(sql`
      SELECT channel_id, purge_after FROM slack_channel_removals WHERE tenant_id = ${tenantId} ORDER BY channel_id
    `)
    return result.rows.map((row) => ({ channelId: row.channel_id, purgeAfter: row.purge_after }))
  },

  async clear(db: Querier, tenantId: string, channelIds: string[]): Promise<void> {
    if (channelIds.length === 0) return
    await db.query(sql`
      DELETE FROM slack_channel_removals WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
  },

  /**
   * Everything the bridge holds of each conversation: its mirror row, its cursors, its removal mark, and the stored
   * events naming it (a settled event keeps no payload, so this matches the received and dead ones, by the fields
   * `ChannelAllowlist.allowsEvent` reads).
   */
  async deleteChannels(db: Querier, tenantId: string, channelIds: string[]): Promise<void> {
    if (channelIds.length === 0) return
    await db.query(sql`
      DELETE FROM slack_channels WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
    await db.query(sql`
      DELETE FROM slack_conversation_cursors WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
    await db.query(sql`
      DELETE FROM slack_thread_cursors WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
    await db.query(sql`
      DELETE FROM slack_events
      WHERE tenant_id = ${tenantId}
        AND (
          payload->'event'->>'channel' = ANY(${channelIds}::text[])
          OR payload->'event'->'channel'->>'id' = ANY(${channelIds}::text[])
          OR payload->'event'->>'channel_id' = ANY(${channelIds}::text[])
          OR payload->'event'->'item'->>'channel' = ANY(${channelIds}::text[])
          OR payload->'event'->>'old_channel_id' = ANY(${channelIds}::text[])
          OR payload->'event'->>'new_channel_id' = ANY(${channelIds}::text[])
        )
    `)
    await ChannelRemovalRepository.clear(db, tenantId, channelIds)
  },
}

/**
 * Takes the conversations off the allowlist out of memory: hidden at once, deleted once `CHANNEL_REMOVAL_DELAY_MS`
 * has passed since the bridge first saw them off it. A conversation put back on the list before then is shown again.
 * Every pass repeats each mark's hide, so memory converges on the marks after a crash; a mark is dropped only once
 * memory acknowledged the show or the purge it stands for.
 */
export class ChannelRemovals {
  constructor(
    private readonly deps: { pool: Pool; tenantId: string; channelAllowlist: ChannelAllowlist; delivery: PlanDelivery }
  ) {}

  /** One pass; a failure is logged and leaves the marks and the bridge's rows for the next pass. */
  async run(now: Date = new Date()): Promise<void> {
    try {
      await this.pass(now)
    } catch (error) {
      logger.error({ err: error }, "Removing conversations off the allowlist failed; the next pass tries again")
    }
  }

  private async pass(now: Date): Promise<void> {
    const { pool, tenantId, channelAllowlist, delivery } = this.deps
    const offList = (await ChannelRemovalRepository.listMirroredChannelIds(pool, tenantId)).filter(
      (channelId) => !channelAllowlist.allows(channelId)
    )
    const marked = await ChannelRemovalRepository.mark(
      pool,
      tenantId,
      offList,
      new Date(now.getTime() + CHANNEL_REMOVAL_DELAY_MS)
    )
    if (marked.length > 0) logger.info({ channelIds: marked }, "Conversations off the allowlist are hidden in memory")

    const removals = await ChannelRemovalRepository.list(pool, tenantId)
    if (removals.length === 0) return
    const relisted = removals.filter(({ channelId }) => channelAllowlist.allows(channelId))
    const pending = removals.filter(({ channelId }) => !channelAllowlist.allows(channelId))
    const due = pending.filter(({ purgeAfter }) => purgeAfter.getTime() <= now.getTime())
    const version = bridgeClockVersion(now)
    const ops: IngestOp[] = [
      ...pending.map(({ channelId }) => hiddenOp(channelId, true, version)),
      ...relisted.map(({ channelId }) => hiddenOp(channelId, false, version)),
      ...due.map(({ channelId }): IngestOp => ({ op: "container.purge", externalId: channelId })),
    ]
    const { rejected, applied } = await delivery.send(ops)
    if (rejected.length > 0) {
      logger.error(
        { rejected: rejected.map(({ op, code }) => ({ op: op.op, code })) },
        "Memory refused removal ops; their marks stay for the next pass"
      )
    }

    // Memory no longer having a conversation it is asked to show means a purge landed and the bridge's delete did
    // not; deleting the bridge's rows now makes the conversation backfill fresh.
    // A refused or stale show keeps its mark, so the next pass sends it again with a newer version.
    const appliedShows = applied.flatMap(({ op, recordId }) =>
      op.op === "container.hidden.set" && !op.hidden ? [{ channelId: op.externalId, recordId }] : []
    )
    const purgedBefore = new Set(
      appliedShows.flatMap(({ channelId, recordId }) => (recordId === null ? [channelId] : []))
    )
    const shown = appliedShows.flatMap(({ channelId, recordId }) => (recordId === null ? [] : [channelId]))
    await ChannelRemovalRepository.clear(pool, tenantId, shown)
    if (shown.length > 0) logger.info({ channelIds: shown }, "Conversations back on the allowlist are shown in memory")

    const purgeRefused = new Set(rejected.flatMap(({ op }) => (op.op === "container.purge" ? [op.externalId] : [])))
    const purged = due.map(({ channelId }) => channelId).filter((channelId) => !purgeRefused.has(channelId))
    const deleted = [...purged, ...purgedBefore]
    if (deleted.length === 0) return
    await withTransaction(pool, (tx) => ChannelRemovalRepository.deleteChannels(tx, tenantId, deleted))
    if (purged.length > 0) {
      logger.info(
        { channelIds: purged },
        "Conversations off the allowlist for a day are deleted from memory and the bridge"
      )
    }
    if (purgedBefore.size > 0) {
      logger.info(
        { channelIds: [...purgedBefore] },
        "Conversations back on the allowlist were already deleted from memory; the bridge backfills them fresh"
      )
    }
  }
}

function hiddenOp(channelId: string, hidden: boolean, version: number): IngestOp {
  return { op: "container.hidden.set", externalId: channelId, hidden, version }
}
