import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { hashDeviceCode, sql } from "@threahq/backend-common"
import { PersonalKeyRepository } from "../../src/auth/keys-repository"
import { IngestRepository } from "../../src/ingest/repository"
import { SYNTHETIC_TEAM_ID, startMemoryTestApp, until, type MemoryTestApp } from "../app"
import { Browser, hiddenField } from "../browser"
import { at, author } from "../ingest-ops"

const SIGN_IN_URL = "https://bridge.example.test/slack/connect"
const GRANT_TTL_MS = 15 * 60 * 1000
const PAST_EXPIRY_MS = GRANT_TTL_MS + 1000
const POLL_STEP_MS = 10_000

let offsetMs = 0
const now = () => new Date(Date.now() + offsetMs)
const advance = (ms: number) => {
  offsetMs += ms
}

function continueHref(html: string): string {
  const match = html.match(/<a class="button" href="([^"]+)"/)
  if (!match?.[1]) throw new Error("No continue link on the page")
  return match[1].replaceAll("&amp;", "&")
}

interface ConnectEnv {
  app: MemoryTestApp
  workspaceId: string
  integrationKey: string
  userId: string
  externalUserId: string
  cookieNames: { csrf: string; bindingPrefix: string }
}

/** The binding cookies `browser` holds: one per sign-in it confirmed and has not finished. */
function bindingCookies(env: ConnectEnv, browser: Browser): string[] {
  return [...browser.cookies.keys()].filter((name) => name.startsWith(env.cookieNames.bindingPrefix))
}

async function setUpEnv(app: MemoryTestApp, cookiePrefix: string): Promise<ConnectEnv> {
  const { workspaceId, integrationKey } = await app.createWorkspace()
  const externalUserId = "U0SYNTHC1"
  const userId = await app.seedUser({ workspaceId, name: "Synthetic Cleo", externalUserId })
  return {
    app,
    workspaceId,
    integrationKey,
    userId,
    externalUserId,
    cookieNames: { csrf: `${cookiePrefix}mem_csrf`, bindingPrefix: `${cookiePrefix}mem_connect_` },
  }
}

async function postForm(env: ConnectEnv, path: string, form: Record<string, string>) {
  const response = await fetch(`${env.app.baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.1" },
    body: new URLSearchParams(form).toString(),
  })
  return { status: response.status, headers: response.headers, body: (await response.json()) as any }
}

async function authorize(env: ConnectEnv, host = "synthetic-laptop") {
  const { body } = await postForm(env, "/api/oauth/device_authorization", { client_id: "memory-cli", host })
  return body as { device_code: string; user_code: string; verification_uri: string; interval: number }
}

function token(env: ConnectEnv, deviceCode: string, clientId = "memory-cli") {
  return postForm(env, "/api/oauth/token", {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: deviceCode,
    client_id: clientId,
  })
}

/** Polls after the interval has passed, as a well-behaved device does. */
async function pollOnTime(env: ConnectEnv, deviceCode: string) {
  advance(POLL_STEP_MS)
  return token(env, deviceCode)
}

/** GET then POST /connect in `browser`; returns the link token the continue page sends to the sign-in page. */
async function confirm(browser: Browser, userCode: string): Promise<string> {
  const page = await browser.request("GET", `/connect?code=${encodeURIComponent(userCode)}`)
  const posted = await browser.request("POST", "/connect", { code: userCode, csrf: hiddenField(page.html, "csrf") })
  if (posted.status !== 200) throw new Error(`confirm answered ${posted.status}`)
  const link = new URL(continueHref(posted.html)).searchParams.get("link")
  if (!link) throw new Error("No link token in the continue link")
  return link
}

async function vouch(env: ConnectEnv, integrationKey: string, linkToken: string, externalUserId = env.externalUserId) {
  const response = await fetch(`${env.app.baseUrl}/api/ingest/v1/vouch`, {
    method: "POST",
    headers: { authorization: `Bearer ${integrationKey}`, "content-type": "application/json" },
    body: JSON.stringify({ linkToken, externalUserId, externalTeamId: SYNTHETIC_TEAM_ID }),
  })
  return { status: response.status, body: (await response.json()) as any }
}

function finishPath(finishUrl: string): string {
  const url = new URL(finishUrl)
  return `${url.pathname}${url.search}`
}

/** authorize → confirm → vouch → finish, leaving the grant approved. */
async function approveGrant(env: ConnectEnv, externalUserId = env.externalUserId) {
  const grant = await authorize(env)
  const browser = new Browser(env.app.baseUrl)
  const linkToken = await confirm(browser, grant.user_code)
  const vouched = await vouch(env, env.integrationKey, linkToken, externalUserId)
  const finished = await browser.request("GET", finishPath(vouched.body.finishUrl))
  if (finished.status !== 200) throw new Error(`finish answered ${finished.status}`)
  return { grant, browser }
}

async function grantRow(env: ConnectEnv, deviceCode: string) {
  const result = await env.app.db.pool.query(sql`
    SELECT status, workspace_id, user_id, vouched_by_key_id, interval_seconds,
      link_token_hash IS NOT NULL AS has_link, browser_binding_hash IS NOT NULL AS bound,
      finish_nonce_hash IS NOT NULL AS has_nonce
    FROM device_authorizations WHERE device_code_hash = ${hashDeviceCode(deviceCode)}
  `)
  return result.rows[0] ?? null
}

async function grantId(env: ConnectEnv, deviceCode: string): Promise<string | undefined> {
  const result = await env.app.db.pool.query<{ id: string }>(sql`
    SELECT id FROM device_authorizations WHERE device_code_hash = ${hashDeviceCode(deviceCode)}
  `)
  return result.rows[0]?.id
}

async function deviceKeyRows(env: ConnectEnv, deviceCode: string) {
  const result = await env.app.db.pool.query(sql`
    SELECT k.workspace_id, k.user_id, k.created_via, k.vouched_by_key_id
    FROM personal_keys k
    JOIN device_authorizations da ON da.id = k.device_authorization_id
    WHERE k.workspace_id = ${env.workspaceId} AND da.device_code_hash = ${hashDeviceCode(deviceCode)}
  `)
  return result.rows
}

async function activeIntegrationKeyId(env: ConnectEnv): Promise<string> {
  const result = await env.app.db.pool.query<{ id: string }>(sql`
    SELECT id FROM integration_keys WHERE workspace_id = ${env.workspaceId} AND revoked_at IS NULL
  `)
  const id = result.rows[0]?.id
  if (!id) throw new Error("No active integration key")
  return id
}

async function activeKeysOf(env: ConnectEnv, userId: string) {
  const result = await env.app.db.pool.query<{ id: string }>(sql`
    SELECT id FROM personal_keys WHERE workspace_id = ${env.workspaceId} AND user_id = ${userId} AND revoked_at IS NULL
  `)
  return result.rows
}

/**
 * An ingest batch that makes `userId` a guest, run through the statements a batch runs for it and left open until
 * `commit`: the source lock, the standing change, the revocation of the user's keys.
 */
async function holdDemotion(env: ConnectEnv, userId: string) {
  const client = await env.app.db.pool.connect()
  await client.query("BEGIN")
  await IngestRepository.lockSource(client, env.workspaceId, "slack")
  await IngestRepository.upsertAuthors(client, env.workspaceId, "slack", [
    {
      userId,
      name: "Synthetic Demoted",
      timezone: null,
      locale: null,
      version: 2,
      guest: true,
      external: false,
      deactivated: false,
    },
  ])
  await PersonalKeyRepository.revokeForIneligibleUsers(client, env.workspaceId, [userId])
  return {
    commit: async () => {
      await client.query("COMMIT")
      client.release()
    },
  }
}

async function advisoryLockWaiters(env: ConnectEnv): Promise<number> {
  const result = await env.app.db.pool.query<{ waiters: number }>(sql`
    SELECT count(*)::int AS waiters FROM pg_locks l
    JOIN pg_database d ON d.oid = l.database
    WHERE l.locktype = 'advisory' AND NOT l.granted AND d.datname = current_database()
  `)
  return result.rows[0]?.waiters ?? 0
}

async function me(env: ConnectEnv, key: string) {
  return env.app.query(key, "GET", env.workspaceId, "/me")
}

/** A confirmed grant: bound to its browser, holding its link, no user yet. */
const CONFIRMED_ROW = {
  status: "pending",
  workspace_id: null,
  user_id: null,
  vouched_by_key_id: null,
  interval_seconds: 3,
  has_link: true,
  bound: true,
  has_nonce: false,
}

describe("memory connect device grant", () => {
  let http: ConnectEnv
  let https: ConnectEnv
  let unconfigured: MemoryTestApp

  beforeAll(async () => {
    const [httpApp, httpsApp, plainApp] = await Promise.all([
      startMemoryTestApp("connect_http", {
        now,
        connect: { publicUrl: "http://localhost:8790", signInUrl: SIGN_IN_URL },
      }),
      startMemoryTestApp("connect_https", {
        now,
        connect: { publicUrl: "https://memory.example.test", signInUrl: SIGN_IN_URL },
      }),
      startMemoryTestApp("connect_off", { now }),
    ])
    unconfigured = plainApp
    http = await setUpEnv(httpApp, "")
    https = await setUpEnv(httpsApp, "__Host-")
  })

  afterAll(async () => {
    await Promise.all([http?.app.stop(), https?.app.stop(), unconfigured?.stop()])
  })

  for (const scheme of ["http", "https"] as const) {
    test(`happy path over ${scheme}: the device gets a working mem_pk_ key for the vouched user`, async () => {
      const env = scheme === "http" ? http : https
      const publicUrl = scheme === "http" ? "http://localhost:8790" : "https://memory.example.test"
      const secure = scheme === "https"
      const grant = await authorize(env)
      expect(grant).toMatchObject({
        verification_uri: `${publicUrl}/connect`,
        verification_uri_complete: `${publicUrl}/connect?code=${grant.user_code}`,
        expires_in: 900,
        interval: 3,
      })
      expect(await grantRow(env, grant.device_code)).toMatchObject({ status: "pending", has_link: false, bound: false })
      expect((await pollOnTime(env, grant.device_code)).body).toEqual({ error: "authorization_pending" })

      const browser = new Browser(env.app.baseUrl)
      const page = await browser.request("GET", `/connect?code=${grant.user_code}`)
      expect({
        status: page.status,
        csp: page.headers.get("content-security-policy"),
        referrer: page.headers.get("referrer-policy"),
        frame: page.headers.get("x-frame-options"),
        cache: page.headers.get("cache-control"),
        showsCode: page.html.includes(grant.user_code),
        showsHost: page.html.includes("synthetic-laptop"),
        csrfCookie: page.setCookies.map(({ name, attributes }) => ({ name, attributes })),
      }).toEqual({
        status: 200,
        csp: "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        referrer: "no-referrer",
        frame: "DENY",
        cache: "no-store",
        showsCode: true,
        showsHost: true,
        csrfCookie: [
          {
            name: env.cookieNames.csrf,
            attributes: { path: "/", httponly: true, samesite: "Strict", ...(secure ? { secure: true } : {}) },
          },
        ],
      })

      const posted = await browser.request("POST", "/connect", {
        code: grant.user_code,
        csrf: hiddenField(page.html, "csrf"),
      })
      const signIn = new URL(continueHref(posted.html))
      const linkToken = signIn.searchParams.get("link") ?? ""
      const binding = posted.setCookies.find((cookie) => cookie.name.startsWith(env.cookieNames.bindingPrefix))
      const { expires: bindingExpires, ...bindingAttributes } = binding?.attributes ?? {}
      expect({
        status: posted.status,
        signInPage: `${signIn.origin}${signIn.pathname}`,
        refresh: posted.html.includes(`<meta http-equiv="refresh" content="0;url=${SIGN_IN_URL}?link=${linkToken}">`),
        bindingName: binding?.name,
        bindingAttributes,
        bindingExpiresWithGrant:
          Math.abs(new Date(String(bindingExpires)).getTime() - (now().getTime() + GRANT_TTL_MS)) < POLL_STEP_MS + 2000,
      }).toEqual({
        status: 200,
        signInPage: SIGN_IN_URL,
        refresh: true,
        bindingName: `${env.cookieNames.bindingPrefix}${await grantId(env, grant.device_code)}`,
        bindingAttributes: { path: "/", httponly: true, samesite: "Lax", ...(secure ? { secure: true } : {}) },
        bindingExpiresWithGrant: true,
      })
      expect(await grantRow(env, grant.device_code)).toEqual(CONFIRMED_ROW)

      const vouched = await vouch(env, env.integrationKey, linkToken)
      const finishUrl = new URL(vouched.body.finishUrl)
      expect({ status: vouched.status, finishPage: `${finishUrl.origin}${finishUrl.pathname}` }).toEqual({
        status: 200,
        finishPage: `${publicUrl}/connect/finish`,
      })
      const keyId = await activeIntegrationKeyId(env)
      expect(await grantRow(env, grant.device_code)).toEqual({
        ...CONFIRMED_ROW,
        status: "vouched",
        workspace_id: env.workspaceId,
        user_id: env.userId,
        vouched_by_key_id: keyId,
        has_link: false,
        has_nonce: true,
      })

      const finished = await browser.request("GET", finishPath(vouched.body.finishUrl))
      expect({ status: finished.status, bindingsLeft: bindingCookies(env, browser) }).toEqual({
        status: 200,
        bindingsLeft: [],
      })

      const issued = await pollOnTime(env, grant.device_code)
      expect({ ...issued.body, access_token: undefined }).toEqual({
        access_token: undefined,
        token_type: "Bearer",
        base_url: publicUrl,
        workspace_id: env.workspaceId,
        user_id: env.userId,
      })
      expect(issued.headers.get("cache-control")).toBe("no-store")
      expect(issued.body.access_token).toStartWith("mem_pk_")
      expect(await me(env, issued.body.access_token)).toEqual({
        status: 200,
        body: { data: { kind: "user", workspaceId: env.workspaceId, userId: env.userId } },
      })
      expect(await deviceKeyRows(env, grant.device_code)).toEqual([
        { workspace_id: env.workspaceId, user_id: env.userId, created_via: "device", vouched_by_key_id: keyId },
      ])
      expect(await grantRow(env, grant.device_code)).toMatchObject({ status: "claimed", has_nonce: false })
    })
  }

  test("stolen device code: a guessed code and a code under another client id are invalid_grant", async () => {
    const { grant } = await approveGrant(http)
    advance(POLL_STEP_MS)
    expect([
      (await token(http, randomBytes(32).toString("base64url"))).body,
      (await token(http, grant.device_code, "someone-else")).body,
    ]).toEqual([{ error: "invalid_grant" }, { error: "invalid_grant" }])
    expect(await deviceKeyRows(http, grant.device_code)).toEqual([])
  })

  test("stolen device code: a second claim is invalid_grant and mints no second key", async () => {
    const { grant } = await approveGrant(http)
    const first = await pollOnTime(http, grant.device_code)
    const second = await pollOnTime(http, grant.device_code)
    expect({ first: first.status, second: second.body }).toEqual({ first: 200, second: { error: "invalid_grant" } })
    expect(await deviceKeyRows(http, grant.device_code)).toHaveLength(1)
  })

  test("stolen device code: only hashes are stored, never the device code or a browser secret", async () => {
    const grant = await authorize(http)
    const browser = new Browser(http.app.baseUrl)
    const linkToken = await confirm(browser, grant.user_code)
    const binding = browser.cookies.get(bindingCookies(http, browser)[0] ?? "") ?? ""
    const result = await http.app.db.pool.query(sql`
      SELECT device_code_hash, link_token_hash, browser_binding_hash
      FROM device_authorizations WHERE device_code_hash = ${hashDeviceCode(grant.device_code)}
    `)
    expect(result.rows).toEqual([
      {
        device_code_hash: hashDeviceCode(grant.device_code),
        link_token_hash: hashDeviceCode(linkToken),
        browser_binding_hash: hashDeviceCode(binding),
      },
    ])
  })

  for (const victimKind of ["no binding cookie", "another grant's binding cookie"] as const) {
    test(`forwarded sign-in link: a finish with ${victimKind} denies the grant, so the confirming browser cannot finish it after`, async () => {
      const grant = await authorize(http)
      const attacker = new Browser(http.app.baseUrl)
      const linkToken = await confirm(attacker, grant.user_code)
      const vouched = await vouch(http, http.integrationKey, linkToken)

      const victim = new Browser(http.app.baseUrl)
      if (victimKind === "another grant's binding cookie") await confirm(victim, (await authorize(http)).user_code)
      const victimFinish = (await victim.request("GET", finishPath(vouched.body.finishUrl))).status
      const rowAfterVictim = await grantRow(http, grant.device_code)
      const attackerFinish = (await attacker.request("GET", finishPath(vouched.body.finishUrl))).status

      expect({ victimFinish, attackerFinish, row: rowAfterVictim }).toEqual({
        victimFinish: 403,
        attackerFinish: 403,
        row: {
          ...CONFIRMED_ROW,
          status: "denied",
          workspace_id: http.workspaceId,
          user_id: http.userId,
          vouched_by_key_id: await activeIntegrationKeyId(http),
          has_link: false,
          has_nonce: false,
        },
      })
      expect(await grantRow(http, grant.device_code)).toEqual(rowAfterVictim)
      expect((await pollOnTime(http, grant.device_code)).body).toEqual({ error: "access_denied" })
      expect(await deviceKeyRows(http, grant.device_code)).toEqual([])
    })
  }

  for (const order of ["first", "second"] as const) {
    test(`one browser that confirmed two sign-ins finishes both, the ${order} confirmed finishing first`, async () => {
      const browser = new Browser(http.app.baseUrl)
      const first = await authorize(http)
      const second = await authorize(http)
      const firstLink = await confirm(browser, first.user_code)
      const secondLink = await confirm(browser, second.user_code)
      const firstFinish = (await vouch(http, http.integrationKey, firstLink)).body.finishUrl
      const secondFinish = (await vouch(http, http.integrationKey, secondLink)).body.finishUrl
      const finishes = order === "first" ? [firstFinish, secondFinish] : [secondFinish, firstFinish]

      const statuses = [
        (await browser.request("GET", finishPath(finishes[0]))).status,
        (await browser.request("GET", finishPath(finishes[1]))).status,
      ]
      const issued = [
        (await pollOnTime(http, first.device_code)).status,
        (await pollOnTime(http, second.device_code)).status,
      ]
      expect({ statuses, issued, bindingsLeft: bindingCookies(http, browser) }).toEqual({
        statuses: [200, 200],
        issued: [200, 200],
        bindingsLeft: [],
      })
    })
  }

  test("vouch replay: a second vouch with the same link is 404 and the grant keeps the first vouch", async () => {
    await http.app.seedUser({ workspaceId: http.workspaceId, name: "Synthetic Dov", externalUserId: "U0SYNTHC2" })
    const grant = await authorize(http)
    const linkToken = await confirm(new Browser(http.app.baseUrl), grant.user_code)
    const first = await vouch(http, http.integrationKey, linkToken)
    const replay = await vouch(http, http.integrationKey, linkToken, "U0SYNTHC2")
    expect({ first: first.status, replay }).toEqual({
      first: 200,
      replay: { status: 404, body: { error: "No sign-in is waiting for that link", code: "NOT_FOUND" } },
    })
    expect(await grantRow(http, grant.device_code)).toMatchObject({ status: "vouched", user_id: http.userId })
  })

  test("vouch for an unknown, external, guest or deactivated user is 403, denies the grant and spends the link, so the device's poll is access_denied", async () => {
    const workspaceId = http.workspaceId
    await http.app.seedUser({ workspaceId, name: "Synthetic Partner", externalUserId: "U0SYNTHX1", external: true })
    await http.app.seedUser({ workspaceId, name: "Synthetic Guest", externalUserId: "U0SYNTHX2", guest: true })
    await http.app.seedUser({ workspaceId, name: "Synthetic Gone", externalUserId: "U0SYNTHX3", deactivated: true })
    const refuse = async (externalUserId: string) => {
      const grant = await authorize(http)
      const linkToken = await confirm(new Browser(http.app.baseUrl), grant.user_code)
      return {
        vouch: await vouch(http, http.integrationKey, linkToken, externalUserId),
        row: await grantRow(http, grant.device_code),
        poll: (await pollOnTime(http, grant.device_code)).body,
        retry: (await vouch(http, http.integrationKey, linkToken)).status,
      }
    }
    const refused = {
      vouch: {
        status: 403,
        body: { error: "That user is not ingested, or is a guest, external or deactivated", code: "USER_NOT_ELIGIBLE" },
      },
      row: { ...CONFIRMED_ROW, status: "denied", has_link: false },
      poll: { error: "access_denied" },
      retry: 404,
    }
    expect([
      await refuse("U0SYNTHX1"),
      await refuse("U0SYNTHX2"),
      await refuse("U0SYNTHX3"),
      await refuse("U0SYNTHNONE"),
    ]).toEqual([refused, refused, refused, refused])
  })

  test("vouch with another workspace's integration key for the same external id is 403 and denies the grant", async () => {
    const otherWorkspace = await http.app.createWorkspace()
    const grant = await authorize(http)
    const linkToken = await confirm(new Browser(http.app.baseUrl), grant.user_code)
    expect(await vouch(http, otherWorkspace.integrationKey, linkToken)).toEqual({
      status: 403,
      body: { error: "That user is not ingested, or is a guest, external or deactivated", code: "USER_NOT_ELIGIBLE" },
    })
    expect(await grantRow(http, grant.device_code)).toEqual({ ...CONFIRMED_ROW, status: "denied", has_link: false })
    expect((await pollOnTime(http, grant.device_code)).body).toEqual({ error: "access_denied" })
  })

  test("confirm form CSRF: a POST without the cookie or with a wrong value is 403 and binds nothing", async () => {
    const grant = await authorize(http)
    const browser = new Browser(http.app.baseUrl)
    const page = await browser.request("GET", `/connect?code=${grant.user_code}`)
    const csrf = hiddenField(page.html, "csrf")
    const wrongCsrf = `${csrf.slice(0, -1)}${csrf.endsWith("A") ? "B" : "A"}`

    const cookieless = new Browser(http.app.baseUrl)
    const results = [
      (await cookieless.request("POST", "/connect", { code: grant.user_code, csrf })).status,
      (await browser.request("POST", "/connect", { code: grant.user_code, csrf: wrongCsrf })).status,
      (await browser.request("POST", "/connect", { code: grant.user_code })).status,
    ]
    expect(results).toEqual([403, 403, 403])
    expect(await grantRow(http, grant.device_code)).toMatchObject({ status: "pending", has_link: false, bound: false })
    expect(bindingCookies(http, browser)).toEqual([])
  })

  test("a confirmed code cannot be confirmed again from a second browser", async () => {
    const grant = await authorize(http)
    await confirm(new Browser(http.app.baseUrl), grant.user_code)
    const second = new Browser(http.app.baseUrl)
    expect((await second.request("GET", `/connect?code=${grant.user_code}`)).status).toBe(404)
  })

  test("a second browser with a valid CSRF pair cannot re-confirm a confirmed code: 404, row hashes unchanged", async () => {
    const grant = await authorize(http)
    await confirm(new Browser(http.app.baseUrl), grant.user_code)
    const secretHashes = async () => {
      const result = await http.app.db.pool.query(sql`
        SELECT status, link_token_hash, browser_binding_hash
        FROM device_authorizations WHERE device_code_hash = ${hashDeviceCode(grant.device_code)}
      `)
      return result.rows[0]
    }
    const before = await secretHashes()

    const second = new Browser(http.app.baseUrl)
    const csrfPage = await second.request("GET", `/connect?code=${(await authorize(http)).user_code}`)
    const posted = await second.request("POST", "/connect", {
      code: grant.user_code,
      csrf: hiddenField(csrfPage.html, "csrf"),
    })

    expect({
      status: posted.status,
      bindings: bindingCookies(http, second),
      row: await secretHashes(),
    }).toEqual({ status: 404, bindings: [], row: before })
  })

  test("expired grant at each stage: page, confirm, vouch, finish and token all refuse", async () => {
    const pageGrant = await authorize(http)
    advance(PAST_EXPIRY_MS)
    const page = (await new Browser(http.app.baseUrl).request("GET", `/connect?code=${pageGrant.user_code}`)).status

    const confirmGrant = await authorize(http)
    const confirmBrowser = new Browser(http.app.baseUrl)
    const confirmPage = await confirmBrowser.request("GET", `/connect?code=${confirmGrant.user_code}`)
    advance(PAST_EXPIRY_MS)
    const confirmed = await confirmBrowser.request("POST", "/connect", {
      code: confirmGrant.user_code,
      csrf: hiddenField(confirmPage.html, "csrf"),
    })

    const vouchGrant = await authorize(http)
    const vouchLink = await confirm(new Browser(http.app.baseUrl), vouchGrant.user_code)
    advance(PAST_EXPIRY_MS)
    const vouched = await vouch(http, http.integrationKey, vouchLink)

    const finishGrant = await authorize(http)
    const finishBrowser = new Browser(http.app.baseUrl)
    const finishVouch = await vouch(http, http.integrationKey, await confirm(finishBrowser, finishGrant.user_code))
    advance(PAST_EXPIRY_MS)
    const finished = (await finishBrowser.request("GET", finishPath(finishVouch.body.finishUrl))).status

    const tokenGrant = (await approveGrant(http)).grant
    advance(PAST_EXPIRY_MS)
    const claimed = (await token(http, tokenGrant.device_code)).body

    expect({ page, confirm: confirmed.status, vouch: vouched, finish: finished, token: claimed }).toEqual({
      page: 404,
      confirm: 404,
      vouch: { status: 404, body: { error: "No sign-in is waiting for that link", code: "NOT_FOUND" } },
      finish: 403,
      token: { error: "expired_token" },
    })
    expect(await deviceKeyRows(http, tokenGrant.device_code)).toEqual([])
  })

  test("polling early is slow_down and grows the stored interval by five seconds", async () => {
    const grant = await authorize(http)
    const first = (await pollOnTime(http, grant.device_code)).body
    const early = (await token(http, grant.device_code)).body
    const afterGrowth = await grantRow(http, grant.device_code)
    advance(3000)
    const stillEarly = (await token(http, grant.device_code)).body
    advance(13_000)
    const onTime = (await token(http, grant.device_code)).body
    expect({ first, early, interval: afterGrowth?.interval_seconds, stillEarly, onTime }).toEqual({
      first: { error: "authorization_pending" },
      early: { error: "slow_down" },
      interval: 8,
      stillEarly: { error: "slow_down" },
      onTime: { error: "authorization_pending" },
    })
  })

  test("a user made ineligible between vouch and claim gets access_denied and no key row", async () => {
    const userId = await http.app.seedUser({
      workspaceId: http.workspaceId,
      name: "Synthetic Eli",
      externalUserId: "U0SYNTHC3",
    })
    const { grant } = await approveGrant(http, "U0SYNTHC3")
    await http.app.db.pool.query(sql`
      UPDATE ingest_users SET guest = TRUE WHERE workspace_id = ${http.workspaceId} AND user_id = ${userId}
    `)
    expect([
      (await pollOnTime(http, grant.device_code)).body,
      (await pollOnTime(http, grant.device_code)).body,
    ]).toEqual([{ error: "access_denied" }, { error: "access_denied" }])
    expect(await deviceKeyRows(http, grant.device_code)).toEqual([])
    expect(await grantRow(http, grant.device_code)).toMatchObject({ status: "denied", user_id: userId })
  })

  for (const path of ["device grant", "operator script"] as const) {
    test(`a ${path} mint waits for an ingest batch that demotes the user, and leaves no active key`, async () => {
      const externalUserId = path === "device grant" ? "U0SYNTHR1" : "U0SYNTHR2"
      const userId = await http.app.seedUser({ workspaceId: http.workspaceId, name: "Synthetic Fay", externalUserId })
      const grant = path === "device grant" ? (await approveGrant(http, externalUserId)).grant : null
      const ingest = await holdDemotion(http, userId)

      let settled = false
      const minting = (
        grant
          ? pollOnTime(http, grant.device_code).then((issued) => issued.body)
          : http.app.memory.keys
              .createPersonalKey({ workspaceId: http.workspaceId, user: userId, createdVia: "setup" })
              .catch((error: { status: number; code: string }) => ({ status: error.status, code: error.code }))
      ).finally(() => {
        settled = true
      })
      const waited = await until(async () => {
        if (settled) return false
        return (await advisoryLockWaiters(http)) > 0 ? true : null
      })
      await ingest.commit()

      expect({ waited, minted: await minting, activeKeys: await activeKeysOf(http, userId) }).toEqual({
        waited: true,
        minted: grant ? { error: "access_denied" } : { status: 403, code: "USER_NOT_ELIGIBLE" },
        activeKeys: [],
      })
    })

    test(`a key a ${path} minted before an ingest batch demotes the user is revoked by that batch`, async () => {
      const externalUserId = path === "device grant" ? "U0SYNTHR3" : "U0SYNTHR4"
      const userId = await http.app.seedUser({ workspaceId: http.workspaceId, name: "Synthetic Gus", externalUserId })
      if (path === "device grant") {
        const { grant } = await approveGrant(http, externalUserId)
        expect((await pollOnTime(http, grant.device_code)).status).toBe(200)
      } else {
        await http.app.personalKeyFor(http.workspaceId, userId)
      }
      expect(await activeKeysOf(http, userId)).toHaveLength(1)

      const demoted = await http.app.ingest(http.integrationKey, [
        author(externalUserId, "Synthetic Gus", { guest: true, version: at(1) }),
      ])
      expect({ status: demoted.status, activeKeys: await activeKeysOf(http, userId) }).toEqual({
        status: 200,
        activeKeys: [],
      })
    })
  }

  test("rotating the integration key after the vouch does not un-vouch; the key row names the old key", async () => {
    const env = await setUpEnv(http.app, "")
    const oldKeyId = await activeIntegrationKeyId(env)
    const grant = await authorize(env)
    const browser = new Browser(env.app.baseUrl)
    const vouched = await vouch(env, env.integrationKey, await confirm(browser, grant.user_code))
    const { integrationKey: rotated } = await env.app.memory.keys.rotateIntegrationKey({
      workspaceId: env.workspaceId,
      source: "slack",
    })
    const finished = (await browser.request("GET", finishPath(vouched.body.finishUrl))).status
    const issued = await pollOnTime(env, grant.device_code)
    expect({ finished, issued: issued.status, newKeyId: (await activeIntegrationKeyId(env)) !== oldKeyId }).toEqual({
      finished: 200,
      issued: 200,
      newKeyId: true,
    })
    expect(await deviceKeyRows(env, grant.device_code)).toEqual([
      { workspace_id: env.workspaceId, user_id: env.userId, created_via: "device", vouched_by_key_id: oldKeyId },
    ])
    expect((await me(env, issued.body.access_token)).status).toBe(200)
    expect((await vouch(env, env.integrationKey, "a-link-token-that-was-never-issued")).status).toBe(401)
    expect((await vouch(env, rotated, "a-link-token-that-was-never-issued")).status).toBe(404)
  })

  test("the requesting host is HTML-escaped on the confirm page", async () => {
    const grant = await authorize(http, `<img src=x onerror="alert(1)">`)
    const page = await new Browser(http.app.baseUrl).request("GET", `/connect?code=${grant.user_code}`)
    expect({
      raw: page.html.includes("<img"),
      escaped: page.html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"),
    }).toEqual({ raw: false, escaped: true })
  })

  test("authorize purges grants that have expired", async () => {
    const stale = await authorize(http)
    advance(PAST_EXPIRY_MS)
    const fresh = await authorize(http)
    expect({
      stale: await grantRow(http, stale.device_code),
      fresh: (await grantRow(http, fresh.device_code))?.status,
    }).toEqual({ stale: null, fresh: "pending" })
  })

  test("the pages allow twenty requests a minute per client address", async () => {
    const browser = new Browser(http.app.baseUrl)
    const statuses: number[] = []
    for (let i = 0; i < 21; i++) statuses.push((await browser.request("GET", "/connect")).status)
    expect({
      first20: statuses.slice(0, 20).every((status) => status === 200),
      twentyFirst: statuses[20],
      otherClient: (await new Browser(http.app.baseUrl).request("GET", "/connect")).status,
    }).toEqual({ first20: true, twentyFirst: 429, otherClient: 200 })
  })

  test("with sign-in unset, every connect route is 404 CONNECT_NOT_CONFIGURED", async () => {
    const { integrationKey } = await unconfigured.createWorkspace()
    const call = async (method: "GET" | "POST", path: string, init: RequestInit = {}) => {
      const response = await fetch(`${unconfigured.baseUrl}${path}`, { method, ...init })
      return { status: response.status, body: await response.json() }
    }
    const form = { "content-type": "application/x-www-form-urlencoded" }
    const notConfigured = {
      status: 404,
      body: { error: "Sign-in is not configured on this service", code: "CONNECT_NOT_CONFIGURED" },
    }
    expect([
      await call("POST", "/api/oauth/device_authorization", { headers: form, body: "client_id=memory-cli" }),
      await call("POST", "/api/oauth/token", { headers: form, body: "client_id=memory-cli" }),
      await call("GET", "/connect"),
      await call("POST", "/connect", { headers: form, body: "code=ABCD" }),
      await call("GET", "/connect/finish?nonce=x"),
      await call("POST", "/api/ingest/v1/vouch", {
        headers: { authorization: `Bearer ${integrationKey}`, "content-type": "application/json" },
        body: JSON.stringify({ linkToken: "x", externalUserId: "U0SYNTHC1", externalTeamId: SYNTHETIC_TEAM_ID }),
      }),
    ]).toEqual(Array.from({ length: 6 }, () => notConfigured))
  })
})
