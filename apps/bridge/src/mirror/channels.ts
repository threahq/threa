import type { Pool } from "pg"
import { sql, type Querier } from "@threahq/backend-common"
import { toIngestText } from "@threahq/types"
import {
  bridgeClockVersion,
  conversationVisibility,
  type ContainerKind,
  type ConversationFields,
} from "../normalize/ops"
import type { SlackClient } from "../slack/client"
import type { SlackTokenSession } from "../slack/tokens"
import type { SlackConversation } from "../slack/types"

/** How long a mirrored conversation's name and visibility are trusted before an event reads them again. */
const CHANNEL_FRESH_MS = 6 * 60 * 60 * 1000

export interface MirroredChannel extends ConversationFields {
  syncedAt: Date
  /** Memory said its switch is off for this conversation: its history is not read and no message is sent. */
  memoryOff: boolean
}

/** One read of a conversation from Slack, versioned by the bridge clock when the read started. */
export interface ChannelSnapshot {
  conversation: ConversationFields
  version: number
  readAt: Date
  /** Everyone in a non-public conversation; null for a public channel, which memory lets every user read. */
  memberIds: string[] | null
}

export function conversationFromSlack(conversation: SlackConversation): ConversationFields {
  let kind: ContainerKind = "channel"
  if (conversation.is_im) kind = "dm"
  else if (conversation.is_mpim) kind = "group_dm"
  return {
    channelId: conversation.id,
    kind,
    isPrivate: kind !== "channel" || conversation.is_private === true || conversation.is_group === true,
    isExtShared: conversation.is_ext_shared === true,
    name: conversation.name ? toIngestText(conversation.name) : null,
  }
}

interface SlackChannelDbRow {
  channel_id: string
  kind: ContainerKind
  is_private: boolean
  is_ext_shared: boolean
  name: string | null
  synced_at: Date
  memory_off: boolean
}

function mapRow(row: SlackChannelDbRow): MirroredChannel {
  return {
    channelId: row.channel_id,
    kind: row.kind,
    isPrivate: row.is_private,
    isExtShared: row.is_ext_shared,
    name: row.name,
    syncedAt: row.synced_at,
    memoryOff: row.memory_off,
  }
}

export const SlackChannelRepository = {
  async findMany(db: Querier, tenantId: string, channelIds: string[]): Promise<Map<string, MirroredChannel>> {
    if (channelIds.length === 0) return new Map()
    const result = await db.query<SlackChannelDbRow>(sql`
      SELECT channel_id, kind, is_private, is_ext_shared, name, synced_at, memory_off
      FROM slack_channels
      WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
    return new Map(result.rows.map((row) => [row.channel_id, mapRow(row)]))
  },

  async listNonPublic(db: Querier, tenantId: string): Promise<MirroredChannel[]> {
    const result = await db.query<SlackChannelDbRow>(sql`
      SELECT channel_id, kind, is_private, is_ext_shared, name, synced_at, memory_off
      FROM slack_channels
      WHERE tenant_id = ${tenantId} AND (is_private OR kind <> 'channel')
      ORDER BY channel_id
    `)
    return result.rows.map(mapRow)
  },

  /** Every conversation of the tenant is off exactly when memory's list names it. */
  async applyOffList(db: Querier, tenantId: string, offChannelIds: string[]): Promise<void> {
    await db.query(sql`
      UPDATE slack_channels SET memory_off = (channel_id = ANY(${offChannelIds}::text[]))
      WHERE tenant_id = ${tenantId} AND memory_off IS DISTINCT FROM (channel_id = ANY(${offChannelIds}::text[]))
    `)
  },

  async markOff(db: Querier, tenantId: string, channelIds: string[]): Promise<void> {
    if (channelIds.length === 0) return
    await db.query(sql`
      UPDATE slack_channels SET memory_off = true
      WHERE tenant_id = ${tenantId} AND channel_id = ANY(${channelIds}::text[])
    `)
  },

  /** A row only moves forward: a snapshot read earlier than the stored one never overwrites it. */
  async upsertMany(db: Querier, tenantId: string, snapshots: ChannelSnapshot[]): Promise<void> {
    if (snapshots.length === 0) return
    const rows = snapshots.map((snapshot) => ({ ...snapshot.conversation, syncedAt: snapshot.readAt }))
    await db.query(sql`
      INSERT INTO slack_channels (tenant_id, channel_id, kind, is_private, is_ext_shared, name, synced_at)
      SELECT ${tenantId}, c.channel_id, c.kind, c.is_private, c.is_ext_shared, c.name, c.synced_at
      FROM unnest(
        ${rows.map((row) => row.channelId)}::text[],
        ${rows.map((row) => row.kind)}::text[],
        ${rows.map((row) => row.isPrivate)}::boolean[],
        ${rows.map((row) => row.isExtShared)}::boolean[],
        ${rows.map((row) => row.name)}::text[],
        ${rows.map((row) => row.syncedAt)}::timestamptz[]
      ) AS c(channel_id, kind, is_private, is_ext_shared, name, synced_at)
      ON CONFLICT (tenant_id, channel_id) DO UPDATE SET
        kind = EXCLUDED.kind,
        is_private = EXCLUDED.is_private,
        is_ext_shared = EXCLUDED.is_ext_shared,
        name = EXCLUDED.name,
        synced_at = EXCLUDED.synced_at
      WHERE slack_channels.synced_at <= EXCLUDED.synced_at
    `)
  },
}

/**
 * The bridge's copy of the conversations it has delivered to memory. A row is written only once memory has
 * acknowledged the snapshot behind it, so a fresh row means memory has the container.
 */
export class ChannelMirror {
  constructor(private readonly deps: { pool: Pool; slack: SlackClient; tenantId: string }) {}

  async find(channelId: string): Promise<MirroredChannel | null> {
    return (await this.findMany([channelId])).get(channelId) ?? null
  }

  findMany(channelIds: string[]): Promise<Map<string, MirroredChannel>> {
    return SlackChannelRepository.findMany(this.deps.pool, this.deps.tenantId, [...new Set(channelIds)])
  }

  listNonPublic(): Promise<MirroredChannel[]> {
    return SlackChannelRepository.listNonPublic(this.deps.pool, this.deps.tenantId)
  }

  isFresh(channel: MirroredChannel, now: Date = new Date()): boolean {
    return now.getTime() - channel.syncedAt.getTime() < CHANNEL_FRESH_MS
  }

  /**
   * Reads a conversation and, unless it is a public channel, everyone in it, all with the first token that can see it.
   * A dm's members are the token's own user and the other party. Null when no installed user can see it.
   */
  snapshot(session: SlackTokenSession, channelId: string): Promise<ChannelSnapshot | null> {
    const readAt = new Date()
    return session.withToken(async ({ token, slackUserId }) => {
      const info = await this.deps.slack.conversationsInfo(token, channelId)
      const conversation = conversationFromSlack(info)
      const snapshot = { conversation, version: bridgeClockVersion(readAt), readAt }
      if (conversationVisibility(conversation) === "public") return { ...snapshot, memberIds: null }
      if (conversation.kind === "dm") {
        return { ...snapshot, memberIds: [...new Set([slackUserId, info.user ?? slackUserId])] }
      }
      const memberIds: string[] = []
      let cursor: string | null = null
      do {
        const page = await this.deps.slack.conversationsMembers(token, channelId, cursor)
        memberIds.push(...page.items)
        cursor = page.nextCursor
      } while (cursor !== null)
      return { ...snapshot, memberIds: [...new Set(memberIds)] }
    })
  }

  record(snapshots: ChannelSnapshot[]): Promise<void> {
    return SlackChannelRepository.upsertMany(this.deps.pool, this.deps.tenantId, snapshots)
  }

  applyOffList(offChannelIds: string[]): Promise<void> {
    return SlackChannelRepository.applyOffList(this.deps.pool, this.deps.tenantId, offChannelIds)
  }

  markOff(channelIds: string[]): Promise<void> {
    return SlackChannelRepository.markOff(this.deps.pool, this.deps.tenantId, [...new Set(channelIds)])
  }
}
