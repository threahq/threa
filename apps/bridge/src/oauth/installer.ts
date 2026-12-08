import type { Pool } from "pg"
import { enqueueQueuedJob, HttpError, logger, queueId, withTransaction } from "@threahq/backend-common"
import { BridgeJobQueues, type BridgeJobDataMap } from "../jobs"
import { SlackInstallationRepository } from "../mirror/installation"
import { mirroredUserFromSlack } from "../mirror/users"
import type { SlackClient } from "../slack/client"
import { sealSlackToken, SlackTokenRepository } from "../slack/tokens"

/**
 * Installs a Slack user's token once it is in hand, from the OAuth callback or `install:token`: refuses another
 * tenant's, and anyone memory would give no key (a guest, someone from another organization, a deactivated account),
 * then stores the sealed token and the team URL and enqueues that user's backfill, in one transaction.
 */
export class SlackTokenInstaller {
  constructor(private readonly deps: { pool: Pool; slack: SlackClient; tenantId: string; tokenSecret: string }) {}

  /** `installedTenantId` is the token's enterprise under Enterprise Grid, else its team. */
  assertTenant(installedTenantId: string | null | undefined): void {
    if (installedTenantId === this.deps.tenantId) return
    logger.warn({ installedTenantId }, "An install came from a Slack tenant this bridge does not serve")
    throw new HttpError("This bridge serves a different Slack workspace", { status: 403, code: "WRONG_TENANT" })
  }

  /** A reinstall replaces the user's token and queues another backfill. `teamUrl` is `auth.test`'s `url`. */
  async install(params: {
    slackUserId: string
    token: string
    scopes: string
    teamId: string
    teamUrl: string
  }): Promise<void> {
    const { pool, slack, tenantId, tokenSecret } = this.deps
    const installer = mirroredUserFromSlack(await slack.usersInfo(params.token, params.slackUserId), tenantId)
    if (installer.guest || installer.external || installer.deleted) {
      logger.warn(
        { slackUserId: params.slackUserId },
        "Refused an install from a guest, external or deactivated account"
      )
      throw new HttpError("Guests, people from other organizations and deactivated accounts cannot install", {
        status: 403,
        code: "INSTALLER_NOT_ELIGIBLE",
      })
    }
    await withTransaction(pool, async (tx) => {
      await SlackTokenRepository.upsert(tx, {
        tenantId,
        slackUserId: params.slackUserId,
        teamId: params.teamId,
        tokenSealed: sealSlackToken({ tokenSecret, tenantId, slackUserId: params.slackUserId, token: params.token }),
        scopes: params.scopes,
      })
      await SlackInstallationRepository.upsert(tx, tenantId, params.teamUrl)
      await enqueueQueuedJob<BridgeJobDataMap, typeof BridgeJobQueues.SLACK_BACKFILL>(tx, {
        queueName: BridgeJobQueues.SLACK_BACKFILL,
        workspaceId: tenantId,
        payload: { workspaceId: tenantId, slackUserId: params.slackUserId },
        processAfter: new Date(),
        generateId: queueId,
      })
    })
    logger.info({ slackUserId: params.slackUserId }, "Installed a Slack user's token; backfill enqueued")
  }
}
