import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { isDeadTokenError, SlackApiError, SlackClient, SlackHttpError } from "../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../src/slack/limiter"
import type { SlackMethod } from "../src/slack/types"
import { startFakeSlack, type FakeSlack } from "./support/fake-slack"

const TOKEN = "xoxp-synthetic-token-a1"
const SPACING_MS = 300

function uniformSpacing(ms: number): Record<SlackMethod, number> {
  return Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, ms])) as Record<
    SlackMethod,
    number
  >
}

const membersPage = { ok: true, members: ["U0SYNTHA1", "U0SYNTHA2"], response_metadata: { next_cursor: "" } }

describe("SlackClient", () => {
  let slack: FakeSlack
  let client: SlackClient

  beforeEach(() => {
    slack = startFakeSlack()
    client = new SlackClient({
      baseUrl: slack.baseUrl,
      limiter: new MethodLimiter({ spacingMs: uniformSpacing(SPACING_MS) }),
    })
  })

  afterEach(async () => {
    await slack.stop()
  })

  test("spaces calls of one method by its tier and lets other methods run alongside", async () => {
    slack.route("conversations.members", () => membersPage)
    slack.route("conversations.info", (params) => ({ ok: true, channel: { id: params.channel, is_channel: true } }))

    await Promise.all([
      client.conversationsMembers(TOKEN, "C0SYNTH01", null),
      client.conversationsMembers(TOKEN, "C0SYNTH02", null),
      client.conversationsMembers(TOKEN, "C0SYNTH03", null),
      client.conversationsInfo(TOKEN, "C0SYNTH01"),
    ])

    const members = slack.callsOf("conversations.members")
    expect(members.map((call) => call.params.channel)).toEqual(["C0SYNTH01", "C0SYNTH02", "C0SYNTH03"])
    expect(members[1]!.at - members[0]!.at).toBeGreaterThanOrEqual(SPACING_MS - 10)
    expect(members[2]!.at - members[1]!.at).toBeGreaterThanOrEqual(SPACING_MS - 10)
    expect(slack.callsOf("conversations.info")[0]!.at - members[0]!.at).toBeLessThan(SPACING_MS / 2)
  })

  test("pauses a method for Retry-After on a 429 and retries the same call, without pausing other methods", async () => {
    slack.rateLimitNext("conversations.history", 1)
    slack.route("conversations.history", () => ({
      ok: true,
      messages: [{ type: "message", ts: "1765000000.000100", user: "U0SYNTHA1", text: "hello" }],
      response_metadata: { next_cursor: "dGVhbTpDMDYx" },
    }))
    slack.route("users.info", (params) => ({
      ok: true,
      user: { id: params.user, team_id: "T0SYNTH00", name: "synthetic.a1", updated: 1765000000 },
    }))

    const history = client.conversationsHistory(TOKEN, { channel: "C0SYNTH01", cursor: null })
    await Bun.sleep(50)
    const user = await client.usersInfo(TOKEN, "U0SYNTHA1")
    const page = await history

    expect({ page, user: user.id }).toEqual({
      page: {
        items: [{ type: "message", ts: "1765000000.000100", user: "U0SYNTHA1", text: "hello" }],
        nextCursor: "dGVhbTpDMDYx",
      },
      user: "U0SYNTHA1",
    })
    const [limited, retried] = slack.callsOf("conversations.history")
    expect(retried!.params).toEqual(limited!.params)
    expect(retried!.at - limited!.at).toBeGreaterThanOrEqual(990)
    expect(slack.callsOf("users.info")[0]!.at).toBeLessThan(retried!.at)
  })

  test("surfaces ok:false as a typed SlackApiError with Slack's code", async () => {
    slack.route("conversations.history", () => ({ ok: false, error: "not_in_channel" }))

    const error = await client.conversationsHistory(TOKEN, { channel: "C0SYNTH01", cursor: null }).catch((e) => e)

    expect(error).toBeInstanceOf(SlackApiError)
    expect({ method: error.method, code: error.code, dead: isDeadTokenError(error) }).toEqual({
      method: "conversations.history",
      code: "not_in_channel",
      dead: false,
    })
    expect(error.message).not.toContain(TOKEN)
  })

  test("reports invalid_auth, token_revoked and account_inactive as a dead token", async () => {
    for (const code of ["invalid_auth", "token_revoked", "account_inactive"]) {
      slack.replyOnce("auth.test", { ok: false, error: code })
      expect(isDeadTokenError(await client.authTest(TOKEN).catch((e) => e))).toBe(true)
    }
  })

  test("sends the token as a bearer header and form parameters, and ends paging on an empty cursor", async () => {
    slack.route("users.conversations", () => ({
      ok: true,
      channels: [{ id: "C0SYNTH01", name: "synthetic-general", is_channel: true, is_private: false }],
      response_metadata: { next_cursor: "" },
    }))

    const page = await client.usersConversations(TOKEN, "Y3Vyc29yLTE=")

    expect(page.nextCursor).toBeNull()
    expect(slack.callsOf("users.conversations")[0]).toMatchObject({
      token: TOKEN,
      params: {
        types: "public_channel,private_channel,mpim,im",
        exclude_archived: "true",
        limit: "200",
        cursor: "Y3Vyc29yLTE=",
      },
    })
  })

  test("treats a non-2xx answer as a transient SlackHttpError", async () => {
    slack.replyOnce("conversations.info", { error: "bad gateway" }, 502)

    const error = await client.conversationsInfo(TOKEN, "C0SYNTH01").catch((e) => e)

    expect(error).toBeInstanceOf(SlackHttpError)
    expect(error.status).toBe(502)
  })
})
