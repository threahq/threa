/**
 * Installs a Slack user token pasted from the app's settings page, as the OAuth callback would, for a bridge Slack
 * cannot redirect to. The token is read from stdin, never argv, so it stays out of shell history:
 *
 *   bun run --cwd apps/bridge install:token      (paste the xoxp- token, then Enter and Ctrl-D)
 *
 * Needs DATABASE_URL, SLACK_TENANT_ID and SLACK_TOKEN_SECRET. Runs the bridge's migrations first, so it works before
 * the bridge has ever booted. The backfill it queues runs once the bridge runs.
 */
import { createDatabasePool, runMigrations } from "@threahq/backend-common"
import { loadInstallTokenConfig } from "../src/config"
import { BRIDGE_MIGRATION_DIRS } from "../src/db/migrations"
import { installPastedToken } from "../src/oauth/install-token"
import { SlackTokenInstaller } from "../src/oauth/installer"
import { SlackClient } from "../src/slack/client"
import { MethodLimiter } from "../src/slack/limiter"

const config = loadInstallTokenConfig(process.env)
const token = (await Bun.stdin.text()).trim()
const pool = createDatabasePool(config.databaseUrl)
let exitCode = 0
try {
  await runMigrations(pool, BRIDGE_MIGRATION_DIRS)
  const slack = new SlackClient({ limiter: new MethodLimiter() })
  const installed = await installPastedToken(
    {
      slack,
      installer: new SlackTokenInstaller({ pool, slack, tenantId: config.tenantId, tokenSecret: config.tokenSecret }),
    },
    token
  )
  console.log(`Installed ${installed.slackUserId} for ${installed.teamUrl}; the backfill runs once the bridge runs.`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  exitCode = 1
} finally {
  await pool.end()
}
process.exit(exitCode)
