import type { Pool } from "pg"
import { sql, type Querier } from "@threahq/backend-common"
import type { SlackClient } from "../slack/client"
import type { SlackTokenSession } from "../slack/tokens"

export const SlackInstallationRepository = {
  async findTeamUrl(db: Querier, tenantId: string): Promise<string | null> {
    const result = await db.query<{ team_url: string }>(sql`
      SELECT team_url FROM slack_installation WHERE tenant_id = ${tenantId}
    `)
    return result.rows[0]?.team_url ?? null
  },

  async findUsersSyncedAt(db: Querier, tenantId: string): Promise<Date | null> {
    const result = await db.query<{ users_synced_at: Date | null }>(sql`
      SELECT users_synced_at FROM slack_installation WHERE tenant_id = ${tenantId}
    `)
    return result.rows[0]?.users_synced_at ?? null
  },

  async markUsersSynced(db: Querier, tenantId: string, syncedAt: Date): Promise<void> {
    await db.query(sql`
      UPDATE slack_installation SET users_synced_at = ${syncedAt}, updated_at = NOW() WHERE tenant_id = ${tenantId}
    `)
  },

  async upsert(db: Querier, tenantId: string, teamUrl: string): Promise<void> {
    await db.query(sql`
      INSERT INTO slack_installation (tenant_id, team_url) VALUES (${tenantId}, ${teamUrl})
      ON CONFLICT (tenant_id) DO UPDATE SET team_url = EXCLUDED.team_url, updated_at = NOW()
    `)
  },
}

/** The tenant's Slack URL (`https://<team>.slack.com/`), the base of every permalink. */
export class InstallationMirror {
  constructor(private readonly deps: { pool: Pool; slack: SlackClient; tenantId: string }) {}

  /** The stored URL, else `auth.test`'s with any installed token, stored for next time; null with no usable token. */
  async teamUrl(session: SlackTokenSession): Promise<string | null> {
    const stored = await SlackInstallationRepository.findTeamUrl(this.deps.pool, this.deps.tenantId)
    if (stored) return stored
    const answer = await session.withToken(({ token }) => this.deps.slack.authTest(token))
    if (!answer) return null
    await SlackInstallationRepository.upsert(this.deps.pool, this.deps.tenantId, answer.url)
    return answer.url
  }
}
