import type { SlackClient } from "../slack/client"
import type { SlackTokenInstaller } from "./installer"
import { NOT_ELIGIBLE_TEXT } from "./pages"
import { SLACK_USER_SCOPES } from "./service"

/**
 * Installs a user token pasted from the Slack app's settings page, for a bridge Slack cannot redirect to: `auth.test`
 * names the user and the team, and the token must be this tenant's and hold the scopes an OAuth install asks for.
 * Then the same install as the OAuth callback's.
 */
export async function installPastedToken(
  deps: { slack: SlackClient; installer: SlackTokenInstaller },
  token: string
): Promise<{ slackUserId: string; teamUrl: string }> {
  if (!token.startsWith("xoxp-")) throw new Error("Expected a user token (xoxp-…) on stdin")
  const identity = await deps.slack.authTest(token)
  deps.installer.assertTenant(identity.enterprise_id ?? identity.team_id)

  const { scopes } = identity
  if (scopes === null) throw new Error("Slack did not report the token's scopes, so the bridge cannot check them")
  const granted = new Set(scopes.split(",").map((scope) => scope.trim()))
  const missing = SLACK_USER_SCOPES.filter((scope) => !granted.has(scope))
  if (missing.length > 0) throw new Error(`The token lacks the scopes ${missing.join(", ")}; check the app's manifest`)

  const installed = await deps.installer.install({
    slackUserId: identity.user_id,
    token,
    scopes,
    teamId: identity.team_id,
    teamUrl: identity.url,
  })
  if (installed === "not_eligible") throw new Error(NOT_ELIGIBLE_TEXT)
  return { slackUserId: identity.user_id, teamUrl: identity.url }
}
