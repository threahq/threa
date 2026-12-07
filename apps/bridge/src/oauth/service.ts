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
import type { Reconciler } from "../reconcile/reconciler"
import { SlackApiError, type SlackClient } from "../slack/client"
import { sealSlackToken, SlackTokenRepository } from "../slack/tokens"
import type { IngestTarget, VouchOutcome } from "../target/target"
import { SlackOAuthStateRepository } from "./state-repository"

/**
 * The user-token scopes the bridge asks for; `slack-app-manifest.yaml` lists the same five. Read-only on Slack, and
 * public and private channels only: no DM or group DM scope.
 */
export const SLACK_USER_SCOPES = [
  "channels:history",
  "groups:history",
  "users:read",
  "channels:read",
  "groups:read",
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
 * `installed`: a plain install. `signed_in`: a `memory connect` sign-in memory accepted; send the browser to
 * `finishUrl`. The rest end a sign-in whose install succeeded: `not_eligible` (memory gives this user no key),
 * `link_not_found` (memory's link is unknown, used or expired) and `failed` (memory unreachable, refused the author or
 * named a finish page off its own origin).
 */
export type InstallOutcome =
  | { kind: "installed" }
  | { kind: "signed_in"; finishUrl: string }
  | { kind: "not_eligible" }
  | { kind: "link_not_found" }
  | { kind: "failed" }

/**
 * Installs a Slack user's token: `begin` mints a single-use state, `complete` consumes it, trades the code for the
 * user's token, refuses one from another Slack tenant, and stores the sealed token with a backfill of that user's
 * conversations, enqueued in the same transaction. A state begun with memory's link token is a `memory connect`
 * sign-in: once installed, the user's author is delivered and memory is told they signed in.
 */
export class SlackOAuthService {
  readonly redirectUri: string

  constructor(
    private readonly deps: {
      pool: Pool
      slack: SlackClient
      config: SlackAppConfig
      publicUrl: string
      target: IngestTarget
      reconciler: Reconciler
      /** Memory's public origin: the only origin a sign-in's finish page may have. Null turns `/slack/connect` off. */
      memoryPublicUrl: string | null
    }
  ) {
    this.redirectUri = `${deps.publicUrl}/slack/oauth/callback`
  }

  async begin(linkToken: string | null): Promise<{ state: string; authorizeUrl: string }> {
    const { pool, config } = this.deps
    if (linkToken !== null && this.deps.memoryPublicUrl === null) {
      logger.error("A memory connect sign-in arrived, but MEMORY_PUBLIC_URL is not set")
      throw new HttpError("Sign-in for memory is not configured on this bridge", {
        status: 404,
        code: "CONNECT_NOT_CONFIGURED",
      })
    }
    const state = randomBytes(32).toString("base64url")
    await SlackOAuthStateRepository.deleteExpired(pool, config.tenantId)
    await SlackOAuthStateRepository.insert(pool, {
      id: slackOAuthStateId(),
      tenantId: config.tenantId,
      stateHash: hashState(state),
      linkToken,
      ttlSeconds: OAUTH_STATE_TTL_SECONDS,
    })
    const url = new URL(SLACK_AUTHORIZE_URL)
    url.searchParams.set("client_id", config.clientId)
    url.searchParams.set("user_scope", SLACK_USER_SCOPES.join(","))
    url.searchParams.set("state", state)
    url.searchParams.set("redirect_uri", this.redirectUri)
    return { state, authorizeUrl: url.toString() }
  }

  async complete(params: { state: string; code: string }): Promise<InstallOutcome> {
    const { pool, slack, config } = this.deps
    const consumed = await SlackOAuthStateRepository.consume(pool, config.tenantId, hashState(params.state))
    if (!consumed) throw invalidState()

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
    if (consumed.linkToken === null) return { kind: "installed" }
    return this.signIn(user.id, consumed.linkToken)
  }

  /**
   * Memory vouches only for a user it has ingested, and a first-time installer's author would otherwise arrive with the
   * backfill job, later; so the author is delivered first. The install stands whatever memory answers.
   */
  private async signIn(slackUserId: string, linkToken: string): Promise<InstallOutcome> {
    const { memoryPublicUrl, reconciler, target } = this.deps
    if (memoryPublicUrl === null) {
      logger.error({ slackUserId }, "A memory connect sign-in reached the callback, but MEMORY_PUBLIC_URL is not set")
      return { kind: "failed" }
    }
    let outcome: VouchOutcome
    try {
      const installer = await reconciler.deliverInstaller(slackUserId)
      if (!installer) return { kind: "failed" }
      outcome = await target.vouch({ linkToken, externalUserId: installer.id, externalTeamId: installer.team_id })
    } catch (error) {
      logger.error({ slackUserId, err: error }, "A memory connect sign-in could not reach memory")
      return { kind: "failed" }
    }
    if (outcome.kind !== "vouched") {
      logger.info({ slackUserId, outcome: outcome.kind }, "Memory refused a memory connect sign-in")
      return outcome
    }
    const finishOrigin = URL.parse(outcome.finishUrl)?.origin
    if (finishOrigin !== memoryPublicUrl) {
      logger.error({ slackUserId, finishOrigin }, "Memory named a sign-in finish page off MEMORY_PUBLIC_URL's origin")
      return { kind: "failed" }
    }
    return { kind: "signed_in", finishUrl: outcome.finishUrl }
  }
}
