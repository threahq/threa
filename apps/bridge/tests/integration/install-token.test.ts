import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { installPastedToken } from "../../src/oauth/install-token"
import { SlackTokenInstaller } from "../../src/oauth/installer"
import { NOT_ELIGIBLE_TEXT } from "../../src/oauth/pages"
import { SLACK_USER_SCOPES } from "../../src/oauth/service"
import { SlackClient } from "../../src/slack/client"
import { MethodLimiter } from "../../src/slack/limiter"
import { SlackTokenSession } from "../../src/slack/tokens"
import { createBridgeTestDatabase, SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "../app"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import { routeSyntheticWorkspace, syntheticToken, SYNTHETIC_TEAM_URL } from "../support/synthetic-workspace"

/** The user the synthetic workspace's `auth.test` names. */
const INSTALLER = "U0SYNTHA1"

describe("install:token", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let install: (token: string) => ReturnType<typeof installPastedToken>

  beforeAll(async () => {
    db = await createBridgeTestDatabase("install_token")
    fakeSlack = startFakeSlack()
    const slack = new SlackClient({ baseUrl: fakeSlack.baseUrl, limiter: new MethodLimiter() })
    const deps = {
      slack,
      installer: new SlackTokenInstaller({
        pool: db.pool,
        slack,
        tenantId: SYNTHETIC_TENANT_ID,
        tokenSecret: SYNTHETIC_SLACK.tokenSecret,
      }),
    }
    install = (token) => installPastedToken(deps, token)
  })

  afterAll(async () => {
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    await db.pool.query(sql`TRUNCATE slack_user_tokens, slack_installation, queue_messages`)
    routeSyntheticWorkspace(fakeSlack)
    fakeSlack.grantScopes(SLACK_USER_SCOPES.join(","))
    fakeSlack.calls.length = 0
  })

  async function stored() {
    const tokens = await db.pool.query(sql`
      SELECT slack_user_id, team_id, scopes FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const installation = await db.pool.query(sql`
      SELECT team_url FROM slack_installation WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const jobs = await db.pool.query(sql`
      SELECT queue_name, workspace_id, payload FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID}
    `)
    return { tokens: tokens.rows, installation: installation.rows, jobs: jobs.rows }
  }

  const nothingStored = { tokens: [], installation: [], jobs: [] }

  test("1. stores the sealed token and the team URL and enqueues the backfill, as the OAuth callback does", async () => {
    const result = await install(syntheticToken(INSTALLER))

    const session = new SlackTokenSession({
      pool: db.pool,
      tenantId: SYNTHETIC_TENANT_ID,
      tokenSecret: SYNTHETIC_SLACK.tokenSecret,
    })
    expect({
      result,
      token: await session.withUserToken(INSTALLER, async (credential) => credential.token),
      ...(await stored()),
    }).toEqual({
      result: { slackUserId: INSTALLER, teamUrl: SYNTHETIC_TEAM_URL },
      token: syntheticToken(INSTALLER),
      tokens: [{ slack_user_id: INSTALLER, team_id: SYNTHETIC_TENANT_ID, scopes: SLACK_USER_SCOPES.join(",") }],
      installation: [{ team_url: SYNTHETIC_TEAM_URL }],
      jobs: [
        {
          queue_name: "slack.backfill",
          workspace_id: SYNTHETIC_TENANT_ID,
          payload: { workspaceId: SYNTHETIC_TENANT_ID, slackUserId: INSTALLER },
        },
      ],
    })
  })

  test("2. refuses a token from another Slack team and stores nothing", async () => {
    fakeSlack.replyOnce("auth.test", {
      ok: true,
      url: "https://elsewhere.slack.com/",
      team_id: "T0OTHER00",
      user_id: "U0SYNTHX1",
    })

    const refused = await install(syntheticToken("U0SYNTHX1")).catch((error: { code?: string }) => error.code)

    expect({ refused, ...(await stored()) }).toEqual({ refused: "WRONG_TENANT", ...nothingStored })
  })

  test("2b. refuses a guest's token and stores nothing", async () => {
    fakeSlack.replyOnce("auth.test", {
      ok: true,
      url: SYNTHETIC_TEAM_URL,
      team_id: SYNTHETIC_TENANT_ID,
      user_id: "U0SYNTHA3",
    })

    const refused = await install(syntheticToken("U0SYNTHA3")).catch((error: Error) => error.message)

    expect({ refused, ...(await stored()) }).toEqual({ refused: NOT_ELIGIBLE_TEXT, ...nothingStored })
  })

  test("3. refuses a token missing a scope the install needs, naming it", async () => {
    fakeSlack.grantScopes("channels:history,channels:read,users:read")

    const refused = await install(syntheticToken(INSTALLER)).catch((error: Error) => error.message)

    expect({ refused, ...(await stored()) }).toEqual({
      refused: "The token lacks the scopes groups:history, groups:read; check the app's manifest",
      ...nothingStored,
    })
  })

  test("4. refuses anything but a user token before calling Slack", async () => {
    const refused = await install("xoxb-synthetic-bot-token").catch((error: Error) => error.message)

    expect({ refused, calls: fakeSlack.calls.length, ...(await stored()) }).toEqual({
      refused: "Expected a user token (xoxp-…) on stdin",
      calls: 0,
      ...nothingStored,
    })
  })
})
