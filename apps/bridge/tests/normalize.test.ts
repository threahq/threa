import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { INGEST_MAX_MARKDOWN_CHARS, ingestOpSchema, type IngestOp } from "@threahq/types"
import { ChannelMirror } from "../src/mirror/channels"
import { InstallationMirror } from "../src/mirror/installation"
import { UserMirror } from "../src/mirror/users"
import { authorizedUserIds, SlackEventNormalizer } from "../src/normalize/events"
import { messageUpsertOp } from "../src/normalize/message"
import { slackTsToMicros, toBatches } from "../src/normalize/ops"
import { slackPermalink } from "../src/normalize/permalink"
import { IngestPlanner, type IngestPlan, type PlanResult } from "../src/normalize/plan"
import { SlackClient } from "../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../src/slack/limiter"
import { SlackTokenSession } from "../src/slack/tokens"
import type { SlackMessage, SlackMethod } from "../src/slack/types"
import { createBridgeTestDatabase, SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "./app"
import { startFakeSlack, type FakeSlack } from "./support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticToken,
  SYNTHETIC_TEAM_URL,
  type SyntheticWorkspace,
} from "./support/synthetic-workspace"

const READ_AT = new Date("2026-12-06T12:00:00.000Z")
const READ_VERSION = 1_796_558_400_000_000

const ADA = {
  op: "author.upsert",
  externalId: "U0SYNTHA1",
  externalTeamId: "T0SYNTH00",
  name: "Ada",
  timezone: "Europe/Stockholm",
  locale: "en-US",
  guest: false,
  external: false,
  deactivated: false,
  version: 1764000001,
} satisfies IngestOp
const BO = { ...ADA, externalId: "U0SYNTHA2", name: "Bo", version: 1764000002 }
const GENERAL = {
  op: "container.upsert",
  externalId: "C0SYNTH01",
  kind: "channel",
  visibility: "public",
  name: "general",
  version: READ_VERSION,
} satisfies IngestOp
const HELLO = {
  op: "message.upsert",
  externalId: "C0SYNTH01:1765000000.000100",
  containerExternalId: "C0SYNTH01",
  threadParentExternalId: null,
  authorExternalId: "U0SYNTHA1",
  createdAt: "2025-12-06T05:46:40.000Z",
  editedAt: null,
  orderKey: 1765000000000100,
  markdown: "Synthetic hello from the general channel",
  permalink: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000000000100",
  version: 1765000000000100,
} satisfies IngestOp
const REPLY = {
  op: "message.upsert",
  externalId: "C0SYNTH01:1765000100.000200",
  containerExternalId: "C0SYNTH01",
  threadParentExternalId: "C0SYNTH01:1765000000.000100",
  authorExternalId: "U0SYNTHA2",
  createdAt: "2025-12-06T05:48:20.000Z",
  editedAt: null,
  orderKey: 1765000100000200,
  markdown: "Thanks [@Ada](user:U0SYNTHA1), the notes are in [#ops](channel:C0SYNTH02) and **bold** too",
  permalink:
    "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000100000200?thread_ts=1765000000.000100&cid=C0SYNTH01",
  version: 1765000100000200,
} satisfies IngestOp

const NO_ACK_EFFECTS = { authors: [], channels: [], retiredTokens: [] }

const zeroSpacing = Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, 0])) as Record<
  SlackMethod,
  number
>

async function fixture(name: string): Promise<Record<string, unknown>> {
  return Bun.file(new URL(`./fixtures/events/${name}.json`, import.meta.url)).json()
}

function withEvent(payload: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  return { ...payload, event: { ...(payload.event as Record<string, unknown>), ...changes } }
}

/** The plan's ops, each valid for the ingest contract. */
function opsOf(result: PlanResult): IngestOp[] {
  if (result.kind !== "deliver") throw new Error(`Expected ops, got skip: ${result.reason}`)
  for (const op of result.plan.ops) ingestOpSchema.parse(op)
  return result.plan.ops
}

function planOf(result: PlanResult): IngestPlan {
  if (result.kind !== "deliver") throw new Error(`Expected ops, got skip: ${result.reason}`)
  return result.plan
}

describe("Slack event normalizer", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let workspace: SyntheticWorkspace
  let users: UserMirror
  let channels: ChannelMirror
  let planner: IngestPlanner
  let normalizer: SlackEventNormalizer

  const session = (payload: Record<string, unknown> = {}) =>
    new SlackTokenSession(
      { pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, tokenSecret: SYNTHETIC_SLACK.tokenSecret },
      authorizedUserIds(payload)
    )
  const planEvent = (payload: Record<string, unknown>) => normalizer.plan(session(payload), payload)

  beforeAll(async () => {
    db = await createBridgeTestDatabase("normalize")
    fakeSlack = startFakeSlack()
    const slack = new SlackClient({
      baseUrl: fakeSlack.baseUrl,
      limiter: new MethodLimiter({ spacingMs: zeroSpacing }),
    })
    const deps = { pool: db.pool, slack, tenantId: SYNTHETIC_TENANT_ID }
    users = new UserMirror(deps)
    channels = new ChannelMirror(deps)
    planner = new IngestPlanner({ users, channels, installation: new InstallationMirror(deps) })
    normalizer = new SlackEventNormalizer({ db: db.pool, tenantId: SYNTHETIC_TENANT_ID, planner })
    await installSyntheticTokens(db.pool, ["U0SYNTHA1", "U0SYNTHA2"])
  })

  afterAll(async () => {
    setSystemTime()
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    setSystemTime(READ_AT)
    workspace = routeSyntheticWorkspace(fakeSlack)
    fakeSlack.calls.length = 0
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)
  })

  test("1. a channel message yields its author, its container and the message", async () => {
    expect(opsOf(await planEvent(await fixture("message")))).toEqual([ADA, GENERAL, HELLO])
  })

  test("2. a thread reply names its parent, links its mentions and brings the mentioned user's author", async () => {
    expect(opsOf(await planEvent(await fixture("message_reply")))).toEqual([BO, ADA, GENERAL, REPLY])
  })

  test("3. a thread_broadcast is a reply in its thread", async () => {
    expect(opsOf(await planEvent(await fixture("thread_broadcast")))).toEqual([
      ADA,
      GENERAL,
      {
        ...HELLO,
        externalId: "C0SYNTH01:1765000200.000300",
        threadParentExternalId: "C0SYNTH01:1765000000.000100",
        createdAt: "2025-12-06T05:50:00.000Z",
        orderKey: 1765000200000300,
        markdown: "Decision: we ship on Friday",
        permalink:
          "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000200000300?thread_ts=1765000000.000100&cid=C0SYNTH01",
        version: 1765000200000300,
      },
    ])
  })

  test("4. message_changed re-upserts the message at its edit's version, keeping its order key", async () => {
    expect(opsOf(await planEvent(await fixture("message_changed")))).toEqual([
      ADA,
      GENERAL,
      {
        ...HELLO,
        editedAt: "2025-12-06T05:51:40.000Z",
        markdown: "Synthetic hello from the general channel, edited",
        version: 1765000300000000,
      },
    ])
  })

  test("5. message_deleted deletes at the deletion's version without asking Slack anything", async () => {
    const result = await planEvent(await fixture("message_deleted"))
    expect({ plan: planOf(result), calls: fakeSlack.calls }).toEqual({
      plan: {
        ops: [
          {
            op: "message.delete",
            externalId: "C0SYNTH01:1765000000.000100",
            containerExternalId: "C0SYNTH01",
            deletedAt: "2025-12-06T05:53:20.000Z",
            version: 1765000400000500,
          },
        ],
        acked: NO_ACK_EFFECTS,
      },
      calls: [],
    })
  })

  test("6. a file_share keeps its text", async () => {
    expect(opsOf(await planEvent(await fixture("file_share")))).toEqual([
      ADA,
      GENERAL,
      {
        ...HELLO,
        externalId: "C0SYNTH01:1765000700.000800",
        createdAt: "2025-12-06T05:58:20.000Z",
        orderKey: 1765000700000800,
        markdown: "Here is the plan",
        permalink: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000700000800",
        version: 1765000700000800,
      },
    ])
  })

  test("7. a dm is a private container whose members are the token's user and the other party", async () => {
    expect(opsOf(await planEvent(await fixture("message_im")))).toEqual([
      BO,
      ADA,
      {
        op: "container.upsert",
        externalId: "D0SYNTH01",
        kind: "dm",
        visibility: "private",
        name: null,
        version: READ_VERSION,
      },
      {
        op: "container.members.set",
        externalId: "D0SYNTH01",
        memberExternalIds: ["U0SYNTHA1", "U0SYNTHA2"],
        version: READ_VERSION,
      },
      {
        ...HELLO,
        externalId: "D0SYNTH01:1765000800.000900",
        containerExternalId: "D0SYNTH01",
        authorExternalId: "U0SYNTHA2",
        createdAt: "2025-12-06T06:00:00.000Z",
        orderKey: 1765000800000900,
        markdown: "Can you review my draft?",
        permalink: "https://synthetic-team.slack.com/archives/D0SYNTH01/p1765000800000900",
        version: 1765000800000900,
      },
    ])
    expect(fakeSlack.callsOf("conversations.members")).toEqual([])
  })

  test("8. a Slack Connect channel is ingested and its other-team author is external", async () => {
    expect(opsOf(await planEvent(await fixture("message_ext_shared")))).toEqual([
      {
        ...ADA,
        externalId: "U0SYNTHX1",
        externalTeamId: "T0OTHER00",
        name: "Xan",
        timezone: null,
        external: true,
        version: 1764000004,
      },
      { ...GENERAL, externalId: "C0SYNTH04", name: "partners" },
      {
        ...HELLO,
        externalId: "C0SYNTH04:1765000900.001000",
        containerExternalId: "C0SYNTH04",
        authorExternalId: "U0SYNTHX1",
        createdAt: "2025-12-06T06:01:40.001Z",
        orderKey: 1765000900001000,
        markdown: "Hello from the partner side",
        permalink: "https://synthetic-team.slack.com/archives/C0SYNTH04/p1765000900001000",
        version: 1765000900001000,
      },
    ])
  })

  test("9. member_left_channel on a private channel sends a fresh member set of its people, not its bots", async () => {
    workspace.members.set("C0SYNTH03", ["U0SYNTHA1", "U0SYNTHB1"])
    const plan = planOf(await planEvent(await fixture("member_left_channel")))
    expect(plan.ops).toEqual([
      ADA,
      {
        op: "container.upsert",
        externalId: "C0SYNTH03",
        kind: "channel",
        visibility: "private",
        name: "secret-plans",
        version: READ_VERSION,
      },
      { op: "container.members.set", externalId: "C0SYNTH03", memberExternalIds: ["U0SYNTHA1"], version: READ_VERSION },
    ])
    expect(plan.acked.authors).toEqual([{ slackUserId: "U0SYNTHA1", version: 1764000001 }])
  })

  test("10. a membership change on a public channel carries no members and is skipped", async () => {
    const payload = withEvent(await fixture("member_left_channel"), { channel: "C0SYNTH02", channel_type: "C" })
    expect(await planEvent(payload)).toEqual({ kind: "skip", reason: "public_conversation" })
  })

  test("11. user_change sends the author even when the mirror had delivered an older profile", async () => {
    expect(opsOf(await planEvent(await fixture("user_change")))).toEqual([
      { ...ADA, externalId: "U0SYNTHA3", name: "Cy Renamed", locale: "sv-SE", guest: true, version: 1765001100 },
    ])
  })

  test("12. tokens_revoked revokes each named user's keys and retires their tokens once acknowledged", async () => {
    expect(planOf(await planEvent(await fixture("tokens_revoked")))).toEqual({
      ops: [{ op: "user.revoke_keys", externalId: "U0SYNTHA2", occurredAt: "2025-12-06T06:06:40.000Z" }],
      acked: { authors: [], channels: [], retiredTokens: [{ slackUserId: "U0SYNTHA2", version: expect.any(Number) }] },
    })
  })

  test("13. app_uninstalled revokes the whole source and retires every token", async () => {
    expect(planOf(await planEvent(await fixture("app_uninstalled")))).toEqual({
      ops: [{ op: "source.revoke_keys", occurredAt: "2025-12-06T06:08:20.000Z" }],
      acked: {
        authors: [],
        channels: [],
        retiredTokens: [
          { slackUserId: "U0SYNTHA1", version: expect.any(Number) },
          { slackUserId: "U0SYNTHA2", version: expect.any(Number) },
        ],
      },
    })
  })

  test("14. events that carry no knowledge are skipped with their reason", async () => {
    const message = await fixture("message")
    const cases: Array<[string, Record<string, unknown>]> = [
      ["bot_message", await fixture("bot_message")],
      ["subtype:channel_join", await fixture("channel_join")],
      ["channel_id_changed", await fixture("channel_id_changed")],
      ["unhandled:reaction_added", await fixture("reaction_added")],
      ["no_text", withEvent(await fixture("file_share"), { text: "" })],
      ["bot_message", withEvent(message, { user: "U0SYNTHB1" })],
      ["no_author", withEvent(message, { user: undefined })],
      ["app_home", withEvent(message, { channel: "D0SYNTH09", channel_type: "app_home" })],
      ["conversation_not_visible", withEvent(message, { channel: "C0SYNTH99" })],
      ["author_unavailable", withEvent(message, { user: "U0SYNTHZ9" })],
      ["malformed:message", withEvent(message, { channel: undefined })],
    ]
    const reasons: string[] = []
    for (const [, payload] of cases) {
      const result = await planEvent(payload)
      reasons.push(result.kind === "skip" ? result.reason : "deliver")
    }
    expect(reasons).toEqual(cases.map(([reason]) => reason))
  })

  test("15. once memory acknowledged a plan, the next message carries only itself", async () => {
    const first = planOf(await planEvent(await fixture("message")))
    await channels.record(first.acked.channels)
    await users.markDelivered(first.acked.authors)
    fakeSlack.calls.length = 0

    expect(opsOf(await planEvent(await fixture("message_changed")))).toEqual([
      {
        ...HELLO,
        editedAt: "2025-12-06T05:51:40.000Z",
        markdown: "Synthetic hello from the general channel, edited",
        version: 1765000300000000,
      },
    ])
    expect(fakeSlack.calls.map((call) => call.method)).toEqual([])
  })

  test("16. a history message and its event yield the same ops and versions", async () => {
    const reply = opsOf(await planEvent(await fixture("message_reply")))
    const edited = opsOf(await planEvent(await fixture("message_changed")))
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)

    // conversations.replies items: no channel, event_ts or channel_type (/reference/methods/conversations.replies).
    const historyReply: SlackMessage = {
      type: "message",
      user: "U0SYNTHA2",
      text: "Thanks <@U0SYNTHA1>, the notes are in <#C0SYNTH02|ops> and *bold* too",
      ts: "1765000100.000200",
      thread_ts: "1765000000.000100",
      parent_user_id: "U0SYNTHA1",
    }
    const historyReplyPlan = await planner.planMessages(session(), "C0SYNTH01", [historyReply])
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation`)
    const historyEdited: SlackMessage = {
      type: "message",
      user: "U0SYNTHA1",
      text: "Synthetic hello from the general channel, edited",
      ts: "1765000000.000100",
      thread_ts: "1765000000.000100",
      reply_count: 1,
      edited: { user: "U0SYNTHA1", ts: "1765000300.000000" },
    }
    const historyEditedPlan = await planner.planMessages(session(), "C0SYNTH01", [historyEdited])

    expect({ reply: historyReplyPlan.plan?.ops, edited: historyEditedPlan.plan?.ops }).toEqual({ reply, edited })
  })

  test("17. a history page keeps people's messages, dedupes authors and says why the rest were left out", async () => {
    const page: SlackMessage[] = [
      { type: "message", user: "U0SYNTHA1", text: "Synthetic hello from the general channel", ts: "1765000000.000100" },
      {
        type: "message",
        user: "U0SYNTHA2",
        text: "Thanks <@U0SYNTHA1>, the notes are in <#C0SYNTH02|ops> and *bold* too",
        ts: "1765000100.000200",
        thread_ts: "1765000000.000100",
      },
      {
        type: "message",
        subtype: "bot_message",
        bot_id: "B0SYNTH01",
        text: "Build 42 passed",
        ts: "1765000500.000600",
      },
      { type: "message", subtype: "channel_join", user: "U0SYNTHA3", text: "joined", ts: "1765000600.000700" },
    ]
    const { plan, skipped } = await planner.planMessages(session(), "C0SYNTH01", page)
    expect({ ops: plan?.ops, skipped }).toEqual({
      ops: [ADA, BO, GENERAL, HELLO, REPLY],
      skipped: [
        { ts: "1765000500.000600", reason: "bot_message" },
        { ts: "1765000600.000700", reason: "subtype:channel_join" },
      ],
    })
  })

  test("18. a token Slack reports dead is skipped for the next one and its user's keys revoked", async () => {
    workspace.deadTokens.add(syntheticToken("U0SYNTHA1"))
    const plan = planOf(await planEvent(await fixture("message")))
    expect(plan).toEqual({
      ops: [
        ADA,
        GENERAL,
        HELLO,
        { op: "user.revoke_keys", externalId: "U0SYNTHA1", occurredAt: READ_AT.toISOString() },
      ],
      acked: {
        authors: [{ slackUserId: "U0SYNTHA1", version: 1764000001 }],
        channels: [
          {
            conversation: {
              channelId: "C0SYNTH01",
              kind: "channel",
              isPrivate: false,
              isExtShared: false,
              name: "general",
            },
            version: READ_VERSION,
            readAt: READ_AT,
            memberIds: null,
          },
        ],
        retiredTokens: [{ slackUserId: "U0SYNTHA1", version: expect.any(Number) }],
      },
    })
    expect(fakeSlack.callsOf("conversations.info").map((call) => call.token)).toEqual([
      syntheticToken("U0SYNTHA1"),
      syntheticToken("U0SYNTHA2"),
    ])
  })

  test("19. a mention without a label gets a mirrored channel's name only when that channel is public", async () => {
    for (const channelId of ["C0SYNTH02", "C0SYNTH03"]) {
      const { plan } = await planner.planMessages(session(), channelId, [
        { type: "message", user: "U0SYNTHA1", text: "Seeds the mirror", ts: "1765000000.000100" },
      ])
      await channels.record(plan!.acked.channels)
    }

    const { plan } = await planner.planMessages(session(), "C0SYNTH01", [
      {
        type: "message",
        user: "U0SYNTHA1",
        text: "Details in <#C0SYNTH03>, notes in <#C0SYNTH02>",
        ts: "1765000100.000200",
      },
    ])

    expect(plan?.ops.find((op) => op.op === "message.upsert")).toMatchObject({
      markdown: "Details in [#C0SYNTH03](channel:C0SYNTH03), notes in [#ops](channel:C0SYNTH02)",
    })
  })

  test("20. a thread parent Slack replaced with a tombstone is deleted at the event's version", async () => {
    const parent = await fixture("message_changed")
    const payload = withEvent(parent, {
      message: {
        type: "message",
        subtype: "tombstone",
        text: "This message was deleted.",
        user: "USLACKBOT",
        hidden: true,
        thread_ts: "1765000000.000100",
        reply_count: 1,
        latest_reply: "1765000100.000200",
        ts: "1765000000.000100",
      },
      ts: "1765000400.000500",
      event_ts: "1765000400.000500",
    })

    expect({ plan: planOf(await planEvent(payload)), calls: fakeSlack.calls }).toEqual({
      plan: {
        ops: [
          {
            op: "message.delete",
            externalId: "C0SYNTH01:1765000000.000100",
            containerExternalId: "C0SYNTH01",
            deletedAt: "2025-12-06T05:53:20.000Z",
            version: 1765000400000500,
          },
        ],
        acked: NO_ACK_EFFECTS,
      },
      calls: [],
    })
  })

  test("21. a tombstone on a history page is deleted at the bridge clock, and its replies are kept", async () => {
    const { plan } = await planner.planMessages(session(), "C0SYNTH01", [
      {
        type: "message",
        subtype: "tombstone",
        text: "This message was deleted.",
        user: "USLACKBOT",
        hidden: true,
        thread_ts: "1765000000.000100",
        reply_count: 1,
        latest_reply: "1765000100.000200",
        ts: "1765000000.000100",
      },
      {
        type: "message",
        user: "U0SYNTHA2",
        text: "Thanks <@U0SYNTHA1>, the notes are in <#C0SYNTH02|ops> and *bold* too",
        ts: "1765000100.000200",
        thread_ts: "1765000000.000100",
      },
    ])

    expect(plan?.ops).toEqual([
      BO,
      ADA,
      GENERAL,
      REPLY,
      {
        op: "message.delete",
        externalId: "C0SYNTH01:1765000000.000100",
        containerExternalId: "C0SYNTH01",
        deletedAt: READ_AT.toISOString(),
        version: READ_VERSION,
      },
    ])
  })

  test("22. a channel made private or public sends its container fresh, with members while private", async () => {
    const madePrivate = withEvent(await fixture("message"), {
      subtype: "channel_convert_to_private",
      text: "made this channel *private*. Now, it can only be viewed or joined by invitation.",
      channel_type: "group",
    })
    workspace.channels.set("C0SYNTH01", { ...workspace.channels.get("C0SYNTH01")!, is_private: true })
    workspace.members.set("C0SYNTH01", ["U0SYNTHA1"])
    const privateOps = opsOf(await planEvent(madePrivate))

    const madePublic = withEvent(await fixture("message"), {
      subtype: "channel_convert_to_public",
      text: "made this channel public.",
    })
    workspace.channels.set("C0SYNTH01", { ...workspace.channels.get("C0SYNTH01")!, is_private: false })
    const publicOps = opsOf(await planEvent(madePublic))

    expect({ privateOps, publicOps }).toEqual({
      privateOps: [
        ADA,
        { ...GENERAL, visibility: "private" },
        {
          op: "container.members.set",
          externalId: "C0SYNTH01",
          memberExternalIds: ["U0SYNTHA1"],
          version: READ_VERSION,
        },
      ],
      publicOps: [GENERAL],
    })
  })
})

describe("normalizer units", () => {
  test("23. Slack timestamps convert to exact integer microseconds", () => {
    expect({
      full: slackTsToMicros("1765000000.000100"),
      short: slackTsToMicros("1765000000.1"),
      whole: slackTsToMicros("1765000000"),
      bad: (() => {
        try {
          return slackTsToMicros("1765000000.0001000")
        } catch (error) {
          return (error as Error).message
        }
      })(),
    }).toEqual({
      full: 1765000000000100,
      short: 1765000000100000,
      whole: 1765000000000000,
      bad: "Not a Slack timestamp: 1765000000.0001000",
    })
  })

  test("24. a permalink names the thread only for a reply", () => {
    const base = { teamUrl: SYNTHETIC_TEAM_URL, channelId: "C0SYNTH01", ts: "1765000100.000200" }
    expect({
      topLevel: slackPermalink({ ...base, threadTs: null }),
      reply: slackPermalink({ ...base, threadTs: "1765000000.000100" }),
    }).toEqual({
      topLevel: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000100000200",
      reply:
        "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000100000200?thread_ts=1765000000.000100&cid=C0SYNTH01",
    })
  })

  test("25. markdown over the ingest limit is cut at the limit, never inside a surrogate pair", () => {
    const op = messageUpsertOp({
      channelId: "C0SYNTH01",
      message: {
        type: "message",
        user: "U0SYNTHA1",
        ts: "1765000000.000100",
        text: `${"a".repeat(39_999)}😀 and more`,
      },
      authorId: "U0SYNTHA1",
      teamUrl: SYNTHETIC_TEAM_URL,
      names: { user: () => null, channel: () => null },
    })
    expect({ length: op?.markdown.length, valid: ingestOpSchema.safeParse(op).success }).toEqual({
      length: INGEST_MAX_MARKDOWN_CHARS - 1,
      valid: true,
    })
  })

  test("26. batches follow memory's apply order, keep each op's index and respect both limits", () => {
    const author = (id: string): IngestOp => ({ ...ADA, externalId: id })
    const ops: IngestOp[] = [
      HELLO,
      author("U0SYNTHA1"),
      { op: "container.members.set", externalId: "C0SYNTH03", memberExternalIds: ["U0SYNTHA1"], version: 1 },
      author("U0SYNTHA2"),
      { op: "source.revoke_keys", occurredAt: READ_AT.toISOString() },
    ]
    const indexes = (batches: ReturnType<typeof toBatches>) => batches.map((batch) => batch.map((entry) => entry.index))
    expect({
      byCount: indexes(toBatches(ops, { maxOps: 2, maxBytes: 1_000_000 })),
      bySize: indexes(toBatches(ops, { maxOps: 500, maxBytes: 1 })),
    }).toEqual({
      byCount: [[1, 3], [2, 0], [4]],
      bySize: [[1], [3], [2], [0], [4]],
    })
  })
})
