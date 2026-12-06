import { createHash, randomBytes } from "node:crypto"
import type { Pool } from "pg"
import {
  enqueueQueuedJob,
  HttpError,
  logger,
  queueId,
  slackOAuthStateId,
  withTransaction,
} from "@threahq/backend-common"
import type { SlackAppConfig } from "../config"
import { BridgeJobQueues, type BridgeJobDataMap } from "../jobs"
import { SlackInstallationRepository } from "../mirror/installation"
import { SlackApiError, type SlackClient } from "../slack/client"
import { sealSlackToken, SlackTokenRepository } from "../slack/tokens"
import { SlackOAuthStateRepository } from "./state-repository"

/** The user-token scopes the bridge asks for; `slack-app-manifest.yaml` lists the same nine. Read-only on Slack. */
export const SLACK_USER_SCOPES = [
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
  "users:read",
  "channels:read",
  "groups:read",
  "im:read",
  "mpim:read",
] as const

/** /authentication/installing-with-oauth: the authorize page asks the installing user for `user_scope`. */
const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize"
export const OAUTH_STATE_TTL_SECONDS = 600

export function hashState(state: string): string {
  return createHash("sha256").update(state).digest("hex")
}

const invalidState = () =>
  new HttpError("The install link expired or was already used; start the install again", {
    status: 400,
    code: "INVALID_STATE",
  })

/**
 * Installs a Slack user's token: `begin` mints a single-use state, `complete` consumes it, trades the code for the
 * user's token, refuses one from another Slack tenant, and stores the sealed token with a backfill of that user's
 * conversations, enqueued in the same transaction.
 */
export class SlackOAuthService {
  readonly redirectUri: string

  constructor(private readonly deps: { pool: Pool; slack: SlackClient; config: SlackAppConfig; publicUrl: string }) {
    this.redirectUri = `${deps.publicUrl}/slack/oauth/callback`
  }

  async begin(): Promise<{ state: string; authorizeUrl: string }> {
    const { pool, config } = this.deps
    const state = randomBytes(32).toString("base64url")
    await SlackOAuthStateRepository.deleteExpired(pool, config.tenantId)
    await SlackOAuthStateRepository.insert(pool, {
      id: slackOAuthStateId(),
      tenantId: config.tenantId,
      stateHash: hashState(state),
      ttlSeconds: OAUTH_STATE_TTL_SECONDS,
    })
    const url = new URL(SLACK_AUTHORIZE_URL)
    url.searchParams.set("client_id", config.clientId)
    url.searchParams.set("user_scope", SLACK_USER_SCOPES.join(","))
    url.searchParams.set("state", state)
    url.searchParams.set("redirect_uri", this.redirectUri)
    return { state, authorizeUrl: url.toString() }
  }

  async complete(params: { state: string; code: string }): Promise<{ slackUserId: string }> {
    const { pool, slack, config } = this.deps
    if (!(await SlackOAuthStateRepository.consume(pool, config.tenantId, hashState(params.state)))) {
      throw invalidState()
    }

    let access
    try {
      access = await slack.oauthV2Access({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        code: params.code,
        redirectUri: this.redirectUri,
      })
    } catch (error) {
      if (!(error instanceof SlackApiError)) throw error
      logger.warn({ code: error.code }, "Slack refused an install's code exchange")
      throw new HttpError("Slack refused the install; start it again", { status: 400, code: "OAUTH_FAILED" })
    }

    const installedTenantId = access.enterprise?.id ?? access.team?.id
    if (installedTenantId !== config.tenantId) {
      logger.warn({ installedTenantId }, "An install came from a Slack tenant this bridge does not serve")
      throw new HttpError("This bridge serves a different Slack workspace", { status: 403, code: "WRONG_TENANT" })
    }

    const { authed_user: user } = access
    const identity = await slack.authTest(user.access_token)
    await withTransaction(pool, async (tx) => {
      await SlackTokenRepository.upsert(tx, {
        tenantId: config.tenantId,
        slackUserId: user.id,
        teamId: access.team?.id ?? identity.team_id,
        tokenSealed: sealSlackToken({
          tokenSecret: config.tokenSecret,
          tenantId: config.tenantId,
          slackUserId: user.id,
          token: user.access_token,
        }),
        scopes: user.scope,
      })
      await SlackInstallationRepository.upsert(tx, config.tenantId, identity.url)
      await enqueueQueuedJob<BridgeJobDataMap, typeof BridgeJobQueues.SLACK_BACKFILL>(tx, {
        queueName: BridgeJobQueues.SLACK_BACKFILL,
        workspaceId: config.tenantId,
        payload: { workspaceId: config.tenantId, slackUserId: user.id },
        processAfter: new Date(),
        generateId: queueId,
      })
    })
    logger.info({ slackUserId: user.id }, "Installed a Slack user's token; backfill enqueued")
    return { slackUserId: user.id }
  }
}
