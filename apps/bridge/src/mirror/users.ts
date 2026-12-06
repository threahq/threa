import type { Pool } from "pg"
import { enqueueQueuedJob, queueId, sql, withTransaction, type Querier } from "@threahq/backend-common"
import { toIngestText } from "@threahq/types"
import { BridgeJobQueues, type BridgeJobDataMap } from "../jobs"
import type { AuthorFields } from "../normalize/ops"
import type { SlackClient } from "../slack/client"
import type { SlackTokenSession } from "../slack/tokens"
import type { SlackUser } from "../slack/types"

export interface MirroredUserFields extends AuthorFields {
  isBot: boolean
}

export interface MirroredUser extends MirroredUserFields {
  /** The highest author version memory has acknowledged; behind `updatedVersion` means an `author.upsert` is owed. */
  deliveredVersion: number
}

function displayName(user: SlackUser): string {
  const candidates = [user.profile?.display_name, user.profile?.real_name, user.real_name, user.name, user.id]
  const name = candidates.map((candidate) => toIngestText(candidate ?? "").trim()).find((value) => value.length > 0)
  return name ?? user.id
}

/**
 * A Slack user as the mirror keeps it. Their version is Slack's `updated` (seconds); `external` means their team, or
 * under Enterprise Grid their organization, is not the bridge's tenant.
 */
export function mirroredUserFromSlack(user: SlackUser, tenantId: string): MirroredUserFields {
  return {
    slackUserId: user.id,
    teamId: user.team_id,
    name: displayName(user),
    timezone: user.tz ? toIngestText(user.tz) : null,
    locale: user.locale ? toIngestText(user.locale) : null,
    guest: user.is_restricted === true || user.is_ultra_restricted === true,
    external: user.team_id !== tenantId && user.enterprise_user?.enterprise_id !== tenantId,
    deleted: user.deleted === true,
    isBot: user.is_bot === true,
    updatedVersion: Math.max(1, Math.floor(user.updated)),
  }
}

interface SlackUserDbRow {
  slack_user_id: string
  team_id: string
  name: string
  timezone: string | null
  locale: string | null
  is_bot: boolean
  guest: boolean
  external: boolean
  deleted: boolean
  updated_version: string
  delivered_version: string
}

function mapRow(row: SlackUserDbRow): MirroredUser {
  return {
    slackUserId: row.slack_user_id,
    teamId: row.team_id,
    name: row.name,
    timezone: row.timezone,
    locale: row.locale,
    isBot: row.is_bot,
    guest: row.guest,
    external: row.external,
    deleted: row.deleted,
    updatedVersion: Number(row.updated_version),
    deliveredVersion: Number(row.delivered_version),
  }
}

export const SlackUserRepository = {
  async findMany(db: Querier, tenantId: string, slackUserIds: string[]): Promise<Map<string, MirroredUser>> {
    if (slackUserIds.length === 0) return new Map()
    const result = await db.query<SlackUserDbRow>(sql`
      SELECT slack_user_id, team_id, name, timezone, locale, is_bot, guest, external, deleted, updated_version,
             delivered_version
      FROM slack_users
      WHERE tenant_id = ${tenantId} AND slack_user_id = ANY(${slackUserIds}::text[])
    `)
    return new Map(result.rows.map((row) => [row.slack_user_id, mapRow(row)]))
  },

  /** People memory already has whose profile changed since memory last acknowledged it. */
  async listChangedSinceDelivery(db: Querier, tenantId: string): Promise<Map<string, MirroredUser>> {
    const result = await db.query<SlackUserDbRow>(sql`
      SELECT slack_user_id, team_id, name, timezone, locale, is_bot, guest, external, deleted, updated_version,
             delivered_version
      FROM slack_users
      WHERE tenant_id = ${tenantId} AND NOT is_bot AND delivered_version > 0 AND delivered_version < updated_version
    `)
    return new Map(result.rows.map((row) => [row.slack_user_id, mapRow(row)]))
  },

  /** Locks the rows in id order, so two writers over overlapping users cannot deadlock. */
  async lockMany(db: Querier, tenantId: string, slackUserIds: string[]): Promise<Map<string, MirroredUser>> {
    const result = await db.query<SlackUserDbRow>(sql`
      SELECT slack_user_id, team_id, name, timezone, locale, is_bot, guest, external, deleted, updated_version,
             delivered_version
      FROM slack_users
      WHERE tenant_id = ${tenantId} AND slack_user_id = ANY(${slackUserIds}::text[])
      ORDER BY slack_user_id
      FOR UPDATE
    `)
    return new Map(result.rows.map((row) => [row.slack_user_id, mapRow(row)]))
  },

  /** A row only moves forward: an older Slack read never overwrites a newer one. */
  async upsertMany(db: Querier, tenantId: string, users: MirroredUserFields[]): Promise<void> {
    if (users.length === 0) return
    await db.query(sql`
      INSERT INTO slack_users (
        tenant_id, slack_user_id, team_id, name, timezone, locale, is_bot, guest, external, deleted, updated_version,
        synced_at
      )
      SELECT ${tenantId}, u.slack_user_id, u.team_id, u.name, u.timezone, u.locale, u.is_bot, u.guest, u.external,
             u.deleted, u.updated_version, NOW()
      FROM unnest(
        ${users.map((user) => user.slackUserId)}::text[],
        ${users.map((user) => user.teamId)}::text[],
        ${users.map((user) => user.name)}::text[],
        ${users.map((user) => user.timezone)}::text[],
        ${users.map((user) => user.locale)}::text[],
        ${users.map((user) => user.isBot)}::boolean[],
        ${users.map((user) => user.guest)}::boolean[],
        ${users.map((user) => user.external)}::boolean[],
        ${users.map((user) => user.deleted)}::boolean[],
        ${users.map((user) => user.updatedVersion)}::bigint[]
      ) AS u(slack_user_id, team_id, name, timezone, locale, is_bot, guest, external, deleted, updated_version)
      ON CONFLICT (tenant_id, slack_user_id) DO UPDATE SET
        team_id = EXCLUDED.team_id,
        name = EXCLUDED.name,
        timezone = EXCLUDED.timezone,
        locale = EXCLUDED.locale,
        is_bot = EXCLUDED.is_bot,
        guest = EXCLUDED.guest,
        external = EXCLUDED.external,
        deleted = EXCLUDED.deleted,
        updated_version = EXCLUDED.updated_version,
        synced_at = EXCLUDED.synced_at
      WHERE slack_users.updated_version <= EXCLUDED.updated_version
    `)
  },

  async markDelivered(
    db: Querier,
    tenantId: string,
    delivered: Array<{ slackUserId: string; version: number }>
  ): Promise<void> {
    if (delivered.length === 0) return
    await db.query(sql`
      UPDATE slack_users AS u
      SET delivered_version = GREATEST(u.delivered_version, d.version)
      FROM unnest(
        ${delivered.map((entry) => entry.slackUserId)}::text[],
        ${delivered.map((entry) => entry.version)}::bigint[]
      ) AS d(slack_user_id, version)
      WHERE u.tenant_id = ${tenantId} AND u.slack_user_id = d.slack_user_id
    `)
  },
}

/**
 * The bridge's copy of the Slack users it has met, the source of every `author.upsert` and mention label. Unknown users
 * are read from `users.info`; `delivered_version` records what memory has acknowledged, so an author is sent once per
 * profile change rather than with every message.
 */
export class UserMirror {
  constructor(private readonly deps: { pool: Pool; slack: SlackClient; tenantId: string }) {}

  find(slackUserIds: string[]): Promise<Map<string, MirroredUser>> {
    return SlackUserRepository.findMany(this.deps.pool, this.deps.tenantId, [...new Set(slackUserIds)])
  }

  listChangedSinceDelivery(): Promise<Map<string, MirroredUser>> {
    return SlackUserRepository.listChangedSinceDelivery(this.deps.pool, this.deps.tenantId)
  }

  /**
   * The mirrored users among `slackUserIds`, reading from Slack those the mirror lacks, or all of them with `refresh`.
   * A user no installed token can see is absent from the result.
   */
  async resolve(
    session: SlackTokenSession,
    slackUserIds: string[],
    options: { refresh?: boolean } = {}
  ): Promise<Map<string, MirroredUser>> {
    const ids = [...new Set(slackUserIds)]
    const known = options.refresh ? new Map<string, MirroredUser>() : await this.find(ids)
    const fetched: SlackUser[] = []
    for (const slackUserId of ids.filter((id) => !known.has(id))) {
      const user = await session.withToken(({ token }) => this.deps.slack.usersInfo(token, slackUserId))
      if (user) fetched.push(user)
    }
    if (fetched.length === 0) return known
    await this.record(fetched)
    return this.find(ids)
  }

  /**
   * Stores what Slack said about these users. A user the mirror had as deactivated who comes back active gets fresh
   * member snapshots of their non-public conversations, enqueued in the same transaction: memory drops a deactivated
   * user's memberships and restores none on reactivation.
   */
  async record(users: SlackUser[]): Promise<void> {
    if (users.length === 0) return
    const { tenantId } = this.deps
    const latest = new Map<string, MirroredUserFields>()
    for (const user of users) {
      const fields = mirroredUserFromSlack(user, tenantId)
      const current = latest.get(fields.slackUserId)
      if (!current || current.updatedVersion <= fields.updatedVersion) latest.set(fields.slackUserId, fields)
    }
    const writes = [...latest.values()]
    await withTransaction(this.deps.pool, async (tx) => {
      const previous = await SlackUserRepository.lockMany(
        tx,
        tenantId,
        writes.map((write) => write.slackUserId)
      )
      await SlackUserRepository.upsertMany(tx, tenantId, writes)
      const reactivated = writes.filter((write) => {
        const before = previous.get(write.slackUserId)
        return before !== undefined && before.deleted && !write.deleted && write.updatedVersion > before.updatedVersion
      })
      for (const write of reactivated) {
        await enqueueQueuedJob<BridgeJobDataMap, typeof BridgeJobQueues.SLACK_MEMBER_SNAPSHOTS>(tx, {
          queueName: BridgeJobQueues.SLACK_MEMBER_SNAPSHOTS,
          workspaceId: tenantId,
          payload: { workspaceId: tenantId, slackUserId: write.slackUserId },
          processAfter: new Date(),
          generateId: queueId,
        })
      }
    })
  }

  markDelivered(delivered: Array<{ slackUserId: string; version: number }>): Promise<void> {
    return SlackUserRepository.markDelivered(this.deps.pool, this.deps.tenantId, delivered)
  }
}
