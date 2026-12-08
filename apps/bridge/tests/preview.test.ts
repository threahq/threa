import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { microsToSlackTs } from "../src/normalize/ops"
import { previewBackfill, renderBackfillPreview } from "../src/reconcile/preview"
import { BACKFILL_MICROS } from "../src/reconcile/reconciler"
import { ChannelAllowlist } from "../src/slack/allowlist"
import { SlackClient } from "../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../src/slack/limiter"
import type { SlackMethod } from "../src/slack/types"
import { SYNTHETIC_TENANT_ID } from "./app"
import { startFakeSlack, type FakeSlack } from "./support/fake-slack"
import { routeSyntheticWorkspace, syntheticMessage, syntheticToken, tsAgo } from "./support/synthetic-workspace"

const DAY_SECONDS = 24 * 60 * 60
const noSpacing = Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, 0])) as Record<
  SlackMethod,
  number
>

describe("preview", () => {
  let fakeSlack: FakeSlack

  beforeAll(() => {
    fakeSlack = startFakeSlack()
    const workspace = routeSyntheticWorkspace(fakeSlack)
    workspace.pageSize = 2
    const parentTs = tsAgo(200)
    workspace.history.set("C0SYNTH01", [
      syntheticMessage(tsAgo(100), "U0SYNTHA1", "plain"),
      syntheticMessage(parentTs, "U0SYNTHA2", "a thread", {
        thread_ts: parentTs,
        reply_count: 2,
        latest_reply: tsAgo(50),
      }),
      syntheticMessage(tsAgo(300), "U0SYNTHB1", "a bot", { bot_id: "B0SYNTH01" }),
      syntheticMessage(tsAgo(400), "U0SYNTHA2", "joined", { subtype: "channel_join" }),
      syntheticMessage(tsAgo(500), "U0SYNTHA1", "also in channel", {
        subtype: "thread_broadcast",
        thread_ts: parentTs,
      }),
      syntheticMessage(tsAgo(600), "U0SYNTHA1", "waves", { subtype: "me_message" }),
      syntheticMessage(tsAgo(31 * DAY_SECONDS), "U0SYNTHA1", "before the window"),
    ])
    workspace.history.set("C0SYNTH03", [syntheticMessage(tsAgo(100), "U0SYNTHA2", "a secret")])
    workspace.history.set("C0SYNTH04", [syntheticMessage(tsAgo(100), "U0SYNTHA1", "with partners")])
  })

  afterAll(async () => {
    await fakeSlack?.stop()
  })

  test("lists the token's conversations, counts the allowlisted ones over the window, and only reads Slack", async () => {
    const nowMs = Date.now()
    const preview = await previewBackfill(
      {
        slack: new SlackClient({ baseUrl: fakeSlack.baseUrl, limiter: new MethodLimiter({ spacingMs: noSpacing }) }),
        channelAllowlist: new ChannelAllowlist(new Set(["C0SYNTH01", "C0SYNTH03", "C0SYNTH04"])),
        nowMs,
      },
      syntheticToken("U0SYNTHA1")
    )

    const floorTs = microsToSlackTs(nowMs * 1000 - BACKFILL_MICROS)
    const row = (
      id: string,
      name: string,
      flags: Partial<Record<"isPrivate" | "isExtShared" | "allowed", boolean>>
    ) => ({
      id,
      name,
      isPrivate: false,
      isExtShared: false,
      allowed: false,
      counts: null,
      error: null,
      ...flags,
    })
    expect(preview).toEqual({
      teamId: SYNTHETIC_TENANT_ID,
      slackUserId: "U0SYNTHA1",
      floorTs,
      conversations: [
        { ...row("C0SYNTH01", "general", { allowed: true }), counts: { topLevel: 3, replies: 2 } },
        row("C0SYNTH02", "ops", {}),
        {
          ...row("C0SYNTH03", "secret-plans", { isPrivate: true, allowed: true }),
          counts: { topLevel: 1, replies: 0 },
        },
        row("C0SYNTH04", "partners", { isExtShared: true, allowed: true }),
        row("G0SYNTH01", "old-planning", { isPrivate: true }),
      ],
      totals: { listed: 5, allowed: 3, read: 2, topLevel: 4, replies: 2 },
      boundaryExtractionCalls: 4,
    })
    expect({
      methods: [...new Set(fakeSlack.calls.map((call) => call.method))].sort(),
      historyRead: [...new Set(fakeSlack.callsOf("conversations.history").map((call) => call.params.channel))],
      oldest: [...new Set(fakeSlack.callsOf("conversations.history").map((call) => call.params.oldest))],
    }).toEqual({
      methods: ["auth.test", "conversations.history", "users.conversations"],
      historyRead: ["C0SYNTH01", "C0SYNTH03"],
      oldest: [floorTs],
    })

    expect(renderBackfillPreview(preview).split("\n")).toEqual([
      `Team ${SYNTHETIC_TENANT_ID}, user U0SYNTHA1; backfill window of 30 days, from ts ${floorTs}`,
      "",
      "CHANNEL    NAME          KIND     ALLOWLISTED  TOP-LEVEL  REPLIES  NOTE",
      "C0SYNTH01  general       public   yes          3          2",
      "C0SYNTH02  ops           public   no           -          -        off the allowlist",
      "C0SYNTH03  secret-plans  private  yes          1          0",
      "C0SYNTH04  partners      public   yes          -          -        Slack Connect: starts off in memory, not read",
      "G0SYNTH01  old-planning  private  no           -          -        off the allowlist",
      "",
      "Conversations: 5 listed, 3 allowlisted, 2 read",
      "Messages in the window: 4 top-level, 2 thread replies",
      "Expected boundary-extraction calls in memory: 4 (one per top-level message; replies join their thread's conversation without one)",
      "",
    ])
  })
})
