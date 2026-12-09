import type { Pool } from "pg"
import { logger, openJson, sealJson, sql, type Querier, type SealedJson } from "@threahq/backend-common"
import { isDeadTokenError, SlackApiError } from "./client"

const SLACK_TOKEN_KEY_LABEL = "slack-user-token"

const NOT_VISIBLE_CODES = new Set([
  "channel_not_found",
  "not_in_channel",
  "access_denied",
  "no_permission",
  "missing_scope",
  "method_not_supported_for_channel_type",
  "team_access_not_granted",
  "ekm_access_denied",
  "user_not_found",
  "user_not_visible",
])

export function sealSlackToken(params: {
  tokenSecret: string
  tenantId: string
  slackUserId: string
  token: string
}): SealedJson {
  return sealJson(
    { secret: params.tokenSecret, keyLabel: SLACK_TOKEN_KEY_LABEL, aad: [params.tenantId, params.slackUserId] },
    params.token
  )
}

function openSlackToken(params: {
  tokenSecret: string
  tenantId: string
  slackUserId: string
  sealed: Record<string, unknown>
}): string {
  return openJson<string>(
    { secret: params.tokenSecret, keyLabel: SLACK_TOKEN_KEY_LABEL, aad: [params.tenantId, params.slackUserId] },
    params.sealed
  )
}

export interface TokenGeneration {
  slackUserId: string
  version: number
}

interface SealedTokenRow extends TokenGeneration {
  tokenSealed: Record<string, unknown>
}

interface SealedTokenDbRow {
  slack_user_id: string
  token_sealed: Record<string, unknown>
  version: number
}

const mapTokenRow = (row: SealedTokenDbRow): SealedTokenRow => ({
  slackUserId: row.slack_user_id,
  tokenSealed: row.token_sealed,
  version: row.version,
})

export const SlackTokenRepository = {
  async list(db: Querier, tenantId: string): Promise<SealedTokenRow[]> {
    const result = await db.query<SealedTokenDbRow>(sql`
      SELECT slack_user_id, token_sealed, version FROM slack_user_tokens
      WHERE tenant_id = ${tenantId}
      ORDER BY installed_at, slack_user_id
    `)
    return result.rows.map(mapTokenRow)
  },

  async find(db: Querier, tenantId: string, slackUserId: string): Promise<SealedTokenRow | null> {
    const result = await db.query<SealedTokenDbRow>(sql`
      SELECT slack_user_id, token_sealed, version FROM slack_user_tokens
      WHERE tenant_id = ${tenantId} AND slack_user_id = ${slackUserId}
    `)
    return result.rows[0] ? mapTokenRow(result.rows[0]) : null
  },

  async upsert(
    db: Querier,
    params: { tenantId: string; slackUserId: string; teamId: string; tokenSealed: SealedJson; scopes: string }
  ): Promise<void> {
    await db.query(sql`
      INSERT INTO slack_user_tokens (tenant_id, slack_user_id, team_id, token_sealed, scopes)
      VALUES (
        ${params.tenantId}, ${params.slackUserId}, ${params.teamId}, ${JSON.stringify(params.tokenSealed)},
        ${params.scopes}
      )
      ON CONFLICT (tenant_id, slack_user_id) DO UPDATE SET
        team_id = EXCLUDED.team_id,
        token_sealed = EXCLUDED.token_sealed,
        scopes = EXCLUDED.scopes,
        version = EXCLUDED.version,
        installed_at = NOW()
    `)
  },

  async deleteMany(db: Querier, tenantId: string, tokens: TokenGeneration[]): Promise<void> {
    if (tokens.length === 0) return
    await db.query(sql`
      DELETE FROM slack_user_tokens t
      USING unnest(
        ${tokens.map((token) => token.slackUserId)}::text[],
        ${tokens.map((token) => token.version)}::integer[]
      ) AS retired(slack_user_id, version)
      WHERE t.tenant_id = ${tenantId} AND t.slack_user_id = retired.slack_user_id AND t.version = retired.version
    `)
  },
}

export interface SlackCredential extends TokenGeneration {
  token: string
}

export class SlackTokenSession {
  private credentials: SlackCredential[] | null = null
  private readonly dead = new Map<string, number>()
  private readonly taken = new Set<string>()

  constructor(
    private readonly deps: { pool: Pool; tenantId: string; tokenSecret: string },
    private readonly preferredUserIds: string[] = []
  ) {}

  async withToken<T>(call: (credential: SlackCredential) => Promise<T>): Promise<T | null> {
    return this.attempt(await this.load(), call)
  }

  async withUserToken<T>(slackUserId: string, call: (credential: SlackCredential) => Promise<T>): Promise<T | null> {
    return this.attempt(
      (await this.load()).filter((credential) => credential.slackUserId === slackUserId),
      call
    )
  }

  async userIds(): Promise<string[]> {
    return (await this.load()).map((credential) => credential.slackUserId)
  }

  private async attempt<T>(
    credentials: SlackCredential[],
    call: (credential: SlackCredential) => Promise<T>
  ): Promise<T | null> {
    for (const listed of credentials) {
      let credential: SlackCredential | null = listed
      let renewed = false
      while (credential !== null && !this.dead.has(credential.slackUserId)) {
        try {
          return await call(credential)
        } catch (error) {
          if (isDeadTokenError(error)) {
            logger.warn({ slackUserId: credential.slackUserId, code: error.code }, "Slack reports a user token dead")
            const current = await this.renew(credential)
            credential = renewed ? null : current
            renewed = true
            continue
          }
          if (error instanceof SlackApiError && NOT_VISIBLE_CODES.has(error.code)) break
          throw error
        }
      }
    }
    return null
  }

  private async renew(failed: SlackCredential): Promise<SlackCredential | null> {
    const row = await SlackTokenRepository.find(this.deps.pool, this.deps.tenantId, failed.slackUserId)
    if (row?.version === failed.version) {
      this.dead.set(failed.slackUserId, failed.version)
      return null
    }
    const current = row && row.version > failed.version ? this.open(row) : null
    this.credentials = (this.credentials ?? []).flatMap((credential) => {
      if (credential.slackUserId !== failed.slackUserId) return [credential]
      return current ? [current] : []
    })
    return current
  }

  takeDeadTokens(): TokenGeneration[] {
    const fresh = [...this.dead.entries()].filter(([slackUserId]) => !this.taken.has(slackUserId))
    for (const [slackUserId] of fresh) this.taken.add(slackUserId)
    return fresh.map(([slackUserId, version]) => ({ slackUserId, version }))
  }

  private open(row: SealedTokenRow): SlackCredential {
    return {
      slackUserId: row.slackUserId,
      version: row.version,
      token: openSlackToken({
        tokenSecret: this.deps.tokenSecret,
        tenantId: this.deps.tenantId,
        slackUserId: row.slackUserId,
        sealed: row.tokenSealed,
      }),
    }
  }

  private async load(): Promise<SlackCredential[]> {
    if (this.credentials) return this.credentials
    const rows = await SlackTokenRepository.list(this.deps.pool, this.deps.tenantId)
    const rank = (slackUserId: string) => {
      const index = this.preferredUserIds.indexOf(slackUserId)
      return index === -1 ? this.preferredUserIds.length : index
    }
    this.credentials = rows
      .map((row, order) => ({ row, order }))
      .sort((a, b) => rank(a.row.slackUserId) - rank(b.row.slackUserId) || a.order - b.order)
      .map(({ row }) => this.open(row))
    return this.credentials
  }
}
