import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { hashState, SLACK_USER_SCOPES } from "../../src/oauth/service"
import { oauthStateCookie } from "../../src/oauth/routes"
import { SlackTokenSession } from "../../src/slack/tokens"
import {
  startBridgeTestApp,
  SYNTHETIC_PUBLIC_URL,
  SYNTHETIC_SLACK,
  SYNTHETIC_TENANT_ID,
  type BridgeTestApp,
} from "../app"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import { routeSyntheticWorkspace, syntheticToken, SYNTHETIC_TEAM_URL } from "../support/synthetic-workspace"

const COOKIE = "bridge_oauth_state"
const INSTALLER = "U0SYNTHA2"

describe("Slack OAuth install", () => {
  let app: BridgeTestApp
  let fakeSlack: FakeSlack

  beforeAll(async () => {
    fakeSlack = startFakeSlack()
    app = await startBridgeTestApp("oauth", { slackBaseUrl: fakeSlack.baseUrl, runQueue: false })
  })

  afterAll(async () => {
    await app?.stop()
    await fakeSlack?.stop()
  })

  beforeEach(async () => {
    await app.db.pool.query(sql`TRUNCATE slack_oauth_states, slack_user_tokens, slack_installation, queue_messages`)
    routeSyntheticWorkspace(fakeSlack)
    // /reference/methods/oauth.v2.access: a user-token-only install answers with `authed_user` and the team.
    fakeSlack.route("oauth.v2.access", () => ({
      ok: true,
      app_id: "A0SYNTH01",
      authed_user: {
        id: INSTALLER,
        scope: SLACK_USER_SCOPES.join(","),
        access_token: syntheticToken(INSTALLER),
        token_type: "user",
      },
      team: { id: SYNTHETIC_TENANT_ID, name: "Synthetic Team" },
      enterprise: null,
      is_enterprise_install: false,
    }))
    fakeSlack.calls.length = 0
  })

  async function install(): Promise<{ response: Response; state: string }> {
    const response = await fetch(`${app.baseUrl}/slack/install`, { redirect: "manual" })
    const state = new URL(response.headers.get("location") ?? "").searchParams.get("state") ?? ""
    return { response, state }
  }

  const callback = (query: Record<string, string>, cookie?: string) =>
    fetch(`${app.baseUrl}/slack/oauth/callback?${new URLSearchParams(query)}`, {
      redirect: "manual",
      headers: cookie === undefined ? {} : { cookie: `${COOKIE}=${cookie}` },
    })

  async function errorCode(response: Response): Promise<{ status: number; code: string }> {
    return { status: response.status, code: ((await response.json()) as { code: string }).code }
  }

  async function storedStates(): Promise<Array<{ state_hash: string; consumed: boolean }>> {
    const result = await app.db.pool.query<{ state_hash: string; consumed: boolean }>(sql`
      SELECT state_hash, consumed_at IS NOT NULL AS consumed FROM slack_oauth_states
      WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    return result.rows
  }

  test("1. install redirects to Slack's authorize page with the five user scopes and a state bound by cookie", async () => {
    const { response, state } = await install()
    const location = new URL(response.headers.get("location") ?? "")

    expect({
      status: response.status,
      authorize: `${location.origin}${location.pathname}`,
      params: Object.fromEntries([...location.searchParams].filter(([key]) => key !== "state")),
      cookie: response.headers.get("set-cookie"),
      stored: await storedStates(),
    }).toEqual({
      status: 302,
      authorize: "https://slack.com/oauth/v2/authorize",
      params: {
        client_id: SYNTHETIC_SLACK.clientId,
        user_scope: SLACK_USER_SCOPES.join(","),
        redirect_uri: `${SYNTHETIC_PUBLIC_URL}/slack/oauth/callback`,
      },
      cookie: expect.stringMatching(
        new RegExp(`^${COOKIE}=${state}; Max-Age=600; Path=/; Expires=[^;]+; HttpOnly; SameSite=Lax$`)
      ),
      stored: [{ state_hash: hashState(state), consumed: false }],
    })
  })

  test("2. the callback stores the sealed token and the team URL, and enqueues the installer's backfill", async () => {
    const { state } = await install()
    const response = await callback({ code: "synthetic-code", state }, state)

    const session = new SlackTokenSession({
      pool: app.db.pool,
      tenantId: SYNTHETIC_TENANT_ID,
      tokenSecret: SYNTHETIC_SLACK.tokenSecret,
    })
    const token = await session.withUserToken(INSTALLER, async (credential) => credential.token)
    const tokens = await app.db.pool.query(sql`
      SELECT slack_user_id, team_id, scopes FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const installation = await app.db.pool.query(sql`
      SELECT team_url FROM slack_installation WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const jobs = await app.db.pool.query(sql`
      SELECT queue_name, workspace_id, payload FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID}
    `)
    const exchange = fakeSlack.callsOf("oauth.v2.access")

    expect({
      status: response.status,
      clearsCookie: response.headers.get("set-cookie")?.startsWith(`${COOKIE}=;`),
      token,
      tokens: tokens.rows,
      installation: installation.rows,
      jobs: jobs.rows,
      exchange: exchange.map((call) => call.params),
      states: await storedStates(),
    }).toEqual({
      status: 200,
      clearsCookie: true,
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
      exchange: [{ code: "synthetic-code", redirect_uri: `${SYNTHETIC_PUBLIC_URL}/slack/oauth/callback` }],
      states: [{ state_hash: hashState(state), consumed: true }],
    })
  })

  test("3. a callback without the install's cookie is refused and leaves the state unused", async () => {
    const { state } = await install()

    expect({
      missing: await errorCode(await callback({ code: "synthetic-code", state })),
      other: await errorCode(await callback({ code: "synthetic-code", state }, "another-browser-state")),
      states: await storedStates(),
      exchanged: fakeSlack.callsOf("oauth.v2.access").length,
    }).toEqual({
      missing: { status: 400, code: "INVALID_STATE" },
      other: { status: 400, code: "INVALID_STATE" },
      states: [{ state_hash: hashState(state), consumed: false }],
      exchanged: 0,
    })
  })

  test("4. a state works once", async () => {
    const { state } = await install()
    const first = await callback({ code: "synthetic-code", state }, state)

    expect({
      first: first.status,
      replay: await errorCode(await callback({ code: "synthetic-code", state }, state)),
      exchanged: fakeSlack.callsOf("oauth.v2.access").length,
    }).toEqual({ first: 200, replay: { status: 400, code: "INVALID_STATE" }, exchanged: 1 })
  })

  test("5. an expired state is refused", async () => {
    const { state } = await install()
    await app.db.pool.query(sql`
      UPDATE slack_oauth_states SET expires_at = NOW() - INTERVAL '1 second' WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)

    expect(await errorCode(await callback({ code: "synthetic-code", state }, state))).toEqual({
      status: 400,
      code: "INVALID_STATE",
    })
  })

  test("6. an install from another Slack tenant is refused and stores nothing", async () => {
    fakeSlack.replyOnce("oauth.v2.access", {
      ok: true,
      authed_user: { id: "U0SYNTHX1", scope: "users:read", access_token: syntheticToken("U0SYNTHX1") },
      team: { id: "T0OTHER00" },
      enterprise: null,
    })
    const { state } = await install()
    const refused = await errorCode(await callback({ code: "synthetic-code", state }, state))
    const tokens = await app.db.pool.query(sql`
      SELECT slack_user_id FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const jobs = await app.db.pool.query(sql`SELECT id FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID}`)

    expect({ refused, tokens: tokens.rows, jobs: jobs.rows }).toEqual({
      refused: { status: 403, code: "WRONG_TENANT" },
      tokens: [],
      jobs: [],
    })
  })

  test("6b. an install from a guest is refused and stores nothing", async () => {
    fakeSlack.replyOnce("oauth.v2.access", {
      ok: true,
      authed_user: { id: "U0SYNTHA3", scope: SLACK_USER_SCOPES.join(","), access_token: syntheticToken("U0SYNTHA3") },
      team: { id: SYNTHETIC_TENANT_ID },
      enterprise: null,
    })
    const { state } = await install()
    const response = await callback({ code: "synthetic-code", state }, state)
    const refused = { status: response.status, title: (await response.text()).match(/<h1>([^<]+)<\/h1>/)?.[1] }
    const tokens = await app.db.pool.query(sql`
      SELECT slack_user_id FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const jobs = await app.db.pool.query(sql`SELECT id FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID}`)

    expect({ refused, tokens: tokens.rows, jobs: jobs.rows }).toEqual({
      refused: { status: 403, title: "No memory key for this account" },
      tokens: [],
      jobs: [],
    })
  })

  test("7. Slack's refusals end the install with a 400", async () => {
    const denied = await errorCode(await callback({ error: "access_denied" }))
    fakeSlack.replyOnce("oauth.v2.access", { ok: false, error: "invalid_code" })
    const { state } = await install()
    const badCode = await errorCode(await callback({ code: "synthetic-code", state }, state))

    expect({ denied, badCode }).toEqual({
      denied: { status: 400, code: "OAUTH_DENIED" },
      badCode: { status: 400, code: "OAUTH_FAILED" },
    })
  })

  test("8. the state cookie takes the __Host- prefix and Secure on an https origin only", () => {
    expect({
      https: oauthStateCookie("https://bridge.example.com"),
      http: oauthStateCookie(SYNTHETIC_PUBLIC_URL),
    }).toEqual({
      https: {
        name: "__Host-bridge_oauth_state",
        options: { secure: true, httpOnly: true, path: "/", sameSite: "lax" },
      },
      http: { name: COOKIE, options: { secure: false, httpOnly: true, path: "/", sameSite: "lax" } },
    })
  })
})
