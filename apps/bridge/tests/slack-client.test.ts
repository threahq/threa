import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { isDeadTokenError, SlackClient } from "../src/slack/client"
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

  test("reports invalid_auth, token_revoked and account_inactive as a dead token", async () => {
    for (const code of ["invalid_auth", "token_revoked", "account_inactive"]) {
      slack.replyOnce("auth.test", { ok: false, error: code })
      expect(isDeadTokenError(await client.authTest(TOKEN).catch((e) => e))).toBe(true)
    }
  })
})
