import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { hashState, SLACK_USER_SCOPES } from "../../src/oauth/service"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import { startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import {
  FAKE_FINISH_URL,
  FAKE_INTEGRATION_KEY,
  FAKE_MEMORY_PUBLIC_URL,
  startFakeIngest,
  type FakeIngest,
} from "../support/fake-ingest"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import { routeSyntheticWorkspace, syntheticToken } from "../support/synthetic-workspace"

const COOKIE = "bridge_oauth_state"
const INSTALLER = "U0SYNTHA1"
const LINK = "c3ludGhldGljLWxpbmstdG9rZW4tZm9yLXRoZS10ZXN0cw"

// The OAuth routes allow 20 requests a minute per client address; each request here comes from its own.
let clientCount = 0
const browserFetch = (url: string, cookie?: string) =>
  fetch(url, {
    redirect: "manual",
    headers: { "x-forwarded-for": `198.51.100.${++clientCount % 250}`, ...(cookie ? { cookie } : {}) },
  })

describe("Slack sign-in for memory connect", () => {
  let app: BridgeTestApp
  let fakeSlack: FakeSlack
  let fakeIngest: FakeIngest

  beforeAll(async () => {
    fakeSlack = startFakeSlack()
    fakeIngest = startFakeIngest()
    app = await startBridgeTestApp("connect", {
      slackBaseUrl: fakeSlack.baseUrl,
      target: new MemoryIngestClient({ baseUrl: fakeIngest.baseUrl, integrationKey: FAKE_INTEGRATION_KEY }),
      memoryPublicUrl: FAKE_MEMORY_PUBLIC_URL,
      runQueue: false,
    })
  })

  afterAll(async () => {
    await app?.stop()
    await fakeSlack?.stop()
    await fakeIngest?.stop()
  })

  beforeEach(async () => {
    await app.db.pool.query(sql`
      TRUNCATE slack_oauth_states, slack_user_tokens, slack_installation, slack_users, queue_messages
    `)
    routeSyntheticWorkspace(fakeSlack)
    fakeSlack.route("oauth.v2.access", () => ({
      ok: true,
      authed_user: {
        id: INSTALLER,
        scope: SLACK_USER_SCOPES.join(","),
        access_token: syntheticToken(INSTALLER),
        token_type: "user",
      },
      team: { id: SYNTHETIC_TENANT_ID },
      enterprise: null,
    }))
    fakeSlack.calls.length = 0
    fakeIngest.reset()
  })

  async function connect(link = LINK): Promise<{ response: Response; body: string; state: string }> {
    const response = await browserFetch(`${app.baseUrl}/slack/connect?${new URLSearchParams({ link })}`)
    const state = new URL(response.headers.get("location") ?? "").searchParams.get("state") ?? ""
    return { response, body: await response.text(), state }
  }

  const callback = (state: string, cookie: string | null = state) =>
    browserFetch(
      `${app.baseUrl}/slack/oauth/callback?${new URLSearchParams({ code: "synthetic-code", state })}`,
      cookie === null ? undefined : `${COOKIE}=${cookie}`
    )

  async function storedStates() {
    const result = await app.db.pool.query<{ state_hash: string; link_token: string | null; consumed: boolean }>(sql`
      SELECT state_hash, link_token, consumed_at IS NOT NULL AS consumed FROM slack_oauth_states
      WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    return result.rows
  }

  async function storedTokenUsers(): Promise<string[]> {
    const result = await app.db.pool.query<{ slack_user_id: string }>(sql`
      SELECT slack_user_id FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    return result.rows.map((row) => row.slack_user_id)
  }

  async function page(response: Response) {
    return {
      status: response.status,
      location: response.headers.get("location"),
      cache: response.headers.get("cache-control"),
      csp: response.headers.get("content-security-policy"),
      title: (await response.text()).match(/<h1>([^<]+)<\/h1>/)?.[1] ?? null,
    }
  }

  const pageHeaders = { cache: "no-store", csp: "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'" }

  test("1. the link rides the state row: absent from Slack's authorize URL, the cookie and the body", async () => {
    const { response, body, state } = await connect()
    const location = new URL(response.headers.get("location") ?? "")

    expect({
      status: response.status,
      authorize: `${location.origin}${location.pathname}`,
      params: [...location.searchParams.keys()].sort(),
      referrer: response.headers.get("referrer-policy"),
      linkInResponse: [response.headers.get("location"), response.headers.get("set-cookie"), body].some((text) =>
        text?.includes(LINK)
      ),
      stored: await storedStates(),
    }).toEqual({
      status: 302,
      authorize: "https://slack.com/oauth/v2/authorize",
      params: ["client_id", "redirect_uri", "state", "user_scope"],
      referrer: "no-referrer",
      linkInResponse: false,
      stored: [{ state_hash: hashState(state), link_token: LINK, consumed: false }],
    })
  })

  test("2. a connect callback delivers the installer's author, then vouches once, then redirects to the finish page", async () => {
    const { state } = await connect()
    const response = await callback(state)
    const jobs = await app.db.pool.query(sql`
      SELECT queue_name, payload FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID}
    `)

    expect({
      status: response.status,
      location: response.headers.get("location"),
      referrer: response.headers.get("referrer-policy"),
      batches: fakeIngest.batches.map((batch) => batch.map((op) => [op.op, "externalId" in op ? op.externalId : null])),
      vouches: fakeIngest.vouches,
      tokens: await storedTokenUsers(),
      jobs: jobs.rows,
      states: await storedStates(),
    }).toEqual({
      status: 302,
      location: FAKE_FINISH_URL,
      referrer: "no-referrer",
      batches: [[["author.upsert", INSTALLER]]],
      vouches: [
        {
          request: { linkToken: LINK, externalUserId: INSTALLER, externalTeamId: SYNTHETIC_TENANT_ID },
          batchesBefore: 1,
        },
      ],
      tokens: [INSTALLER],
      jobs: [{ queue_name: "slack.backfill", payload: { workspaceId: SYNTHETIC_TENANT_ID, slackUserId: INSTALLER } }],
      states: [{ state_hash: hashState(state), link_token: null, consumed: true }],
    })
  })

  test("3. a finish page off memory's public origin is refused with a 502 page and no redirect", async () => {
    fakeIngest.answerNextVouch(200, { finishUrl: "https://memory.elsewhere.example/connect/finish?nonce=synthetic" })
    const { state } = await connect()

    expect({ page: await page(await callback(state)), tokens: await storedTokenUsers() }).toEqual({
      page: { status: 502, location: null, ...pageHeaders, title: "Sign-in could not be completed" },
      tokens: [INSTALLER],
    })
  })

  test("4. memory's refusals and failures render their pages, and the installed token stays stored", async () => {
    const outcome = async (status: number, body: unknown) => {
      await app.db.pool.query(sql`TRUNCATE slack_user_tokens`)
      fakeIngest.answerNextVouch(status, body)
      const { state } = await connect()
      return { page: await page(await callback(state)), tokens: await storedTokenUsers() }
    }
    const installed = (status: number, title: string) => ({
      page: { status, location: null, ...pageHeaders, title },
      tokens: [INSTALLER],
    })

    expect({
      notEligible: await outcome(403, { error: "synthetic", code: "USER_NOT_ELIGIBLE" }),
      linkNotFound: await outcome(404, { error: "synthetic", code: "NOT_FOUND" }),
      notConfigured: await outcome(404, { error: "synthetic", code: "CONNECT_NOT_CONFIGURED" }),
      down: await outcome(503, { error: "synthetic" }),
    }).toEqual({
      notEligible: installed(403, "No memory key for this account"),
      linkNotFound: installed(404, "This sign-in expired"),
      notConfigured: installed(502, "Sign-in could not be completed"),
      down: installed(502, "Sign-in could not be completed"),
    })
  })

  test("5. memory refusing the installer's author ends the sign-in before any vouch", async () => {
    fakeIngest.answerNext(400, { error: "synthetic", code: "VALIDATION_ERROR" })
    const { state } = await connect()

    expect({ page: await page(await callback(state)), vouches: fakeIngest.vouches.length }).toEqual({
      page: { status: 502, location: null, ...pageHeaders, title: "Sign-in could not be completed" },
      vouches: 0,
    })
  })

  test("5b. a guest's sign-in ends on the no-key page, storing no token and asking memory nothing", async () => {
    fakeSlack.replyOnce("oauth.v2.access", {
      ok: true,
      authed_user: { id: "U0SYNTHA3", scope: SLACK_USER_SCOPES.join(","), access_token: syntheticToken("U0SYNTHA3") },
      team: { id: SYNTHETIC_TENANT_ID },
      enterprise: null,
    })
    const { state } = await connect()

    expect({
      page: await page(await callback(state)),
      tokens: await storedTokenUsers(),
      batches: fakeIngest.batches.length,
      vouches: fakeIngest.vouches.length,
    }).toEqual({
      page: { status: 403, location: null, ...pageHeaders, title: "No memory key for this account" },
      tokens: [],
      batches: 0,
      vouches: 0,
    })
  })

  test("6. a callback without the cookie is 400, does not vouch, and leaves the state unused", async () => {
    const { state } = await connect()
    const response = await callback(state, null)

    expect({
      status: response.status,
      code: ((await response.json()) as { code: string }).code,
      vouches: fakeIngest.vouches.length,
      states: await storedStates(),
    }).toEqual({
      status: 400,
      code: "INVALID_STATE",
      vouches: 0,
      states: [{ state_hash: hashState(state), link_token: LINK, consumed: false }],
    })
  })

  test("7. a replayed state does not vouch twice", async () => {
    const { state } = await connect()
    const first = await callback(state)
    const replay = await callback(state)

    expect({ first: first.status, replay: replay.status, vouches: fakeIngest.vouches.length }).toEqual({
      first: 302,
      replay: 400,
      vouches: 1,
    })
  })

  test("8. a plain install never vouches and shows the installed page", async () => {
    const install = await browserFetch(`${app.baseUrl}/slack/install`)
    const state = new URL(install.headers.get("location") ?? "").searchParams.get("state") ?? ""

    expect({
      page: await page(await callback(state)),
      vouches: fakeIngest.vouches.length,
      batches: fakeIngest.batches.length,
    }).toEqual({
      page: { status: 200, location: null, ...pageHeaders, title: "Slack connected" },
      vouches: 0,
      batches: 0,
    })
  })

  test("9. a missing or malformed link is 400 and starts nothing", async () => {
    const refused = async (query: string) => {
      const response = await browserFetch(`${app.baseUrl}/slack/connect${query}`)
      const body = await response.text()
      return { status: response.status, code: (JSON.parse(body) as { code: string }).code, echoed: body.includes("!") }
    }
    const invalid = { status: 400, code: "INVALID_REQUEST", echoed: false }

    expect({
      missing: await refused(""),
      empty: await refused("?link="),
      alphabet: await refused(`?link=${encodeURIComponent("not+base64url!")}`),
      long: await refused(`?link=${"a".repeat(201)}`),
      states: await storedStates(),
    }).toEqual({ missing: invalid, empty: invalid, alphabet: invalid, long: invalid, states: [] })
  })
})
